import { homedir } from "node:os";
import { join } from "node:path";
import { families, laterPart } from "./adapter.ts";
import type { Adapter } from "./adapter.ts";
import { firstRecord, oldestFirst, piecesIn, recordsOf } from "./files.ts";
import type { Piece } from "./files.ts";
import { beside, History, READERS } from "./history.ts";
import { isObject, textOf, Transcript } from "./session.ts";
import type { AgentRun, Json, Session, Whole, Writer } from "./session.ts";

/** Context that Codex sends in the user's name, such as `<environment_context>…`. */
const INJECTED = /^\s*<([a-z]+(?:_[a-z]+)+)>[\s\S]*?<\/\1>/;
const INSTRUCTIONS = /^\s*# AGENTS\.md instructions/;

function readable(text: string): string {
  let rest = text;
  while (INJECTED.test(rest)) rest = rest.replace(INJECTED, "");
  return INSTRUCTIONS.test(rest) ? "" : rest;
}

/** In the terminal, somebody types. An app or `codex exec` can also pass on what a program wrote. */
function writerOf({ originator, source }: Json): Writer {
  if (isObject(source)) return "program";
  return originator === "codex-tui" && source === "cli" ? "user" : "unknown";
}

/** Context that Codex injects in a user message, named by `content_item_kinds` or `provenance`. */
const INJECTED_KIND = /^(?:agents_md|environments|skills)\./;
const INJECTED_PROVENANCE = new Set(["agents_md", "skills"]);

function blockOrigin(kind: unknown, meta: unknown): "user" | "injected" | "program" {
  const provenance =
    isObject(meta) && isObject(meta.provenance) && typeof meta.provenance.type === "string"
      ? meta.provenance.type
      : null;
  if (
    (typeof kind === "string" && INJECTED_KIND.test(kind)) ||
    INJECTED_PROVENANCE.has(provenance ?? "")
  )
    return "injected";
  if (
    (typeof kind === "string" && !kind.startsWith("user.")) ||
    (provenance !== null && provenance !== "user")
  )
    return "program";
  return "user";
}

export function parseCodex(records: Iterable<unknown>): Session {
  const transcript = new Transcript();
  let sessionWriter: Writer = "unknown";
  for (const record of records) {
    if (!isObject(record) || !isObject(record.payload)) continue;
    const { payload } = record;
    transcript.at(record.timestamp);
    if (record.type === "session_meta" || record.type === "turn_context") {
      if (typeof payload.cwd === "string") transcript.directory ??= payload.cwd;
      if (typeof payload.model === "string") transcript.model = payload.model;
      if (record.type === "session_meta") sessionWriter = writerOf(payload);
    }
    if (record.type !== "response_item") continue;
    if (payload.type === "message" && Array.isArray(payload.content)) {
      if (payload.role !== "user" && payload.role !== "assistant") continue;
      const pass = isObject(payload.internal_chat_message_metadata_passthrough)
        ? payload.internal_chat_message_metadata_passthrough
        : null;
      const kinds = Array.isArray(pass?.content_item_kinds) ? pass.content_item_kinds : [];
      const metas = Array.isArray(pass?.content_item_metadata) ? pass.content_item_metadata : [];
      for (const [i, block] of payload.content.entries()) {
        if (!isObject(block) || typeof block.text !== "string") continue;
        if (payload.role === "user") {
          const origin = blockOrigin(kinds[i], metas[i]);
          if (origin === "injected") continue;
          transcript.writer = origin === "program" ? "program" : sessionWriter;
          transcript.say("User", readable(block.text));
        } else transcript.say("Assistant", block.text);
      }
    } else if (payload.type === "function_call") {
      transcript.tool(String(payload.name), payload.arguments);
    } else if (payload.type === "custom_tool_call") {
      transcript.tool(String(payload.name), payload.input);
    } else if (payload.type === "local_shell_call" && isObject(payload.action)) {
      transcript.tool("shell", payload.action.command);
    }
  }
  return transcript.finish();
}

/** One file of a thread. After the user went back in a thread, Codex goes on in another file. */
interface Rollout {
  piece: Piece;
  thread: string;
  parent: string | null;
  meta: Json;
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const ROLLOUT = new RegExp(`(${UUID})(?:_(${UUID}))?\\.jsonl(?:\\.zst)?$`);
const fileOf = ({ name }: Piece) => name.slice(name.lastIndexOf("/") + 1).replace(/\.zst$/, "");

class Codex implements Adapter {
  readonly directories = ["sessions", "archived_sessions"].map((name) =>
    join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), name),
  );
  /** The first record of a file never changes. */
  readonly #heads = new Map<string, Json>();
  #rollouts = new Map<string, Rollout[]>();
  /** By their own ID. The first file of a thread has the ID of the thread. */
  #byId = new Map<string, Rollout>();
  #children = new Map<string, string[]>();
  /** Threads that belong to the conversation of another one. */
  #absorbed: { id: string; into: string }[] = [];
  absorbed = () => this.#absorbed;
  name = nameOf;
  readonly #history = new History(READERS.codex);
  typed = (directories: string[]) =>
    this.#history.in(beside(directories, ["sessions", "archived_sessions"]));

  /** The files of each conversation: its own, the newest first, and then those of its agents. */
  async find(directories: string[]): Promise<Map<string, Piece[]>> {
    const pieces = await piecesIn(directories);
    const rollouts = new Map<string, Rollout[]>();
    const byId = new Map<string, Rollout>();
    const seen = new Set<string>();
    // The name begins with the time, and the directories can hold copies.
    const sorted = oldestFirst(pieces)
      .toReversed()
      .toSorted((a, b) => fileOf(b).localeCompare(fileOf(a), "en"));
    for (const piece of sorted) {
      const [, thread, id = thread] = ROLLOUT.exec(piece.name) ?? [];
      if (!thread || seen.has(fileOf(piece))) continue;
      seen.add(fileOf(piece));
      const meta = await this.#headOf(piece.file);
      const rollout = { piece, thread, parent: parentOf(meta), meta };
      rollouts.set(thread, [...(rollouts.get(thread) ?? []), rollout]);
      byId.set(id!, rollout);
    }
    this.#rollouts = rollouts;
    this.#byId = byId;
    const { children, absorbed } = families(
      rollouts.keys(),
      (thread) => rollouts.get(thread)?.[0]?.parent,
    );
    this.#children = children;
    // The resource of a thread can have its beginning, which is gone here.
    this.#absorbed = absorbed.filter(({ id }) => this.#isWhole(rollouts.get(id)![0]!));
    const isPart = new Set(absorbed.map(({ id }) => id));
    const conversations = new Map<string, Piece[]>();
    for (const [thread, own] of rollouts) {
      if (isPart.has(thread)) continue;
      const theirs = (children.get(thread) ?? []).flatMap((child) => rollouts.get(child)!);
      conversations.set(
        thread,
        [...own, ...theirs].map(({ piece }) => piece),
      );
    }
    return conversations;
  }

  /** Whether all files are there that this one goes on from. */
  #isWhole(rollout: Rollout): boolean {
    const passed = new Set<Rollout>();
    for (let at: Rollout | undefined = rollout; at;) {
      const { history_base: base } = at.meta;
      if (!isObject(base)) return true;
      if (passed.has(at)) return false;
      passed.add(at);
      at = this.#byId.get(String(base.thread_id));
    }
    return false;
  }

  async #headOf(file: string): Promise<Json> {
    const known = this.#heads.get(file);
    if (known) return known;
    const record = await firstRecord(file);
    if (!isObject(record) || !isObject(record.payload)) return {};
    const { base_instructions: _, dynamic_tools: __, ...meta } = record.payload;
    this.#heads.set(file, meta);
    return meta;
  }

  async read(thread: string): Promise<Whole> {
    const own = this.#rollouts.get(thread)![0]!;
    const { records, isCut } = await this.#recordsOf(own);
    const { git } = own.meta;
    const repository = isObject(git) ? textOf(git.repository_url) : null;
    const session = { ...parseCodex(records), isCut, repository };
    const agents: AgentRun[] = [];
    for (const id of this.#children.get(thread) ?? []) {
      const newest = this.#rollouts.get(id)![0]!;
      const { meta, parent } = newest;
      const { records: all, isCut: isLater } = await this.#recordsOf(newest);
      const theirs = [...all];
      const base = isObject(meta.history_base) ? meta.history_base : {};
      const { agent_nickname: name, agent_role: role, agent_path: path } = spawned(meta);
      agents.push({
        id: isLater ? laterPart(id, base.end_ordinal_exclusive) : id,
        title: path?.split("/").at(-1) ?? null,
        role: role ?? name ?? guardian(meta),
        workflow: null,
        session: parseCodex(await this.#ownOf(theirs, meta, this.#rollouts.get(parent!)![0]!)),
      });
    }
    return { session, agents };
  }

  /** An agent can begin with a copy of the conversation it came from. That is not its own work. */
  async #ownOf(records: unknown[], meta: Json, parent: Rollout): Promise<unknown[]> {
    if (!meta.forked_from_id) return records;
    const start = startOfOwn(records, (await this.#recordsOf(parent)).records);
    // Codex says where the copy ends. But in files that it converted from an earlier version, that is the
    // end of the whole file. Its first own message can come much later than the start of its work.
    const said = Number(meta.subagent_history_start_ordinal ?? Infinity);
    return records.filter((r, i) => !isReply(r) || i >= start || Number(r.ordinal) >= said);
  }

  /**
   * What was said, together with the part of an earlier file that this one goes on from. That can belong
   * to another thread. `isCut`: that file is gone.
   */
  async #recordsOf(
    { piece, meta }: Rollout,
    passed = new Set<Rollout>(),
  ): Promise<{ records: Iterable<unknown>; isCut: boolean }> {
    const records = await recordsOf(piece.file);
    const { history_base: base } = meta;
    if (!isObject(base)) return { records, isCut: false };
    const before = this.#byId.get(String(base.thread_id));
    if (!before || passed.has(before)) return { records, isCut: true };
    const end = Number(base.end_ordinal_exclusive);
    const earlier = await this.#recordsOf(before, new Set([...passed, before]));
    const all = (function* () {
      for (const record of earlier.records) {
        if (isObject(record) && Number(record.ordinal) < end) yield record;
      }
      yield* records;
    })();
    return { records: all, isCut: earlier.isCut };
  }
}

/** Where the original of a piece goes, below `original/`. */
function nameOf(piece: Piece, thread: string): string {
  const [, own, later] = ROLLOUT.exec(piece.name) ?? [];
  if (own !== thread) return `agents/${fileOf(piece)}`;
  // Each keeps its name, so that no file takes the place of one that is gone at the source.
  return later ? `later/${fileOf(piece)}` : "session.jsonl";
}

function spawned(meta: Json) {
  const source =
    isObject(meta.source) && isObject(meta.source.subagent) ? meta.source.subagent : {};
  const about = { ...(isObject(source.thread_spawn) ? source.thread_spawn : {}) };
  const field = (name: string) => textOf(meta[name]) ?? textOf(about[name]);
  return {
    parent_thread_id: field("parent_thread_id"),
    agent_nickname: field("agent_nickname"),
    agent_role: field("agent_role"),
    agent_path: field("agent_path"),
  };
}

/** Codex runs some agents by itself, such as `guardian`, which checks what others want to do. */
const guardian = ({ source }: Json) =>
  isObject(source) && isObject(source.subagent) ? textOf(source.subagent.other) : null;

const parentOf = (meta: Json) => spawned(meta).parent_thread_id;

const isReply = (record: unknown): record is Json =>
  isObject(record) && record.type === "response_item";

/** Where the first message is that the parent does not have, or else the end of the last one. */
function startOfOwn(records: unknown[], parent: Iterable<unknown>): number {
  const said = new Set<string | null>([null]);
  for (const record of parent) said.add(messageIn(record));
  const first = records.findIndex((record) => !said.has(messageIn(record)));
  return first < 0 ? records.findLastIndex((record) => messageIn(record) !== null) + 1 : first;
}

function messageIn(record: unknown): string | null {
  if (!isReply(record) || !isObject(record.payload)) return null;
  const { type, role, content } = record.payload;
  if (type !== "message" || (role !== "user" && role !== "assistant")) return null;
  return JSON.stringify([role, content]);
}

export const codex: Adapter = new Codex();
