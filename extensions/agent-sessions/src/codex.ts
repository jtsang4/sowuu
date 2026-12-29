import { firstRecord, recordsOf } from "./files.ts";
import type { Piece } from "./files.ts";
import { isObject, Transcript } from "./session.ts";
import type { AgentRun, Json, Session, Whole } from "./session.ts";

/** Context that Codex sends in the user's name, such as `<environment_context>…`. */
const INJECTED = /^\s*<([a-z]+(?:_[a-z]+)+)>[\s\S]*?<\/\1>/;
const INSTRUCTIONS = /^\s*# AGENTS\.md instructions/;

function readable(text: string): string {
  let rest = text;
  while (INJECTED.test(rest)) rest = rest.replace(INJECTED, "");
  return INSTRUCTIONS.test(rest) ? "" : rest;
}

export function parseCodex(records: Iterable<unknown>): Session {
  const transcript = new Transcript();
  for (const record of records) {
    if (!isObject(record) || !isObject(record.payload)) continue;
    const { payload } = record;
    transcript.at(record.timestamp);
    if (record.type === "session_meta" || record.type === "turn_context") {
      if (typeof payload.cwd === "string") transcript.directory ??= payload.cwd;
      if (typeof payload.model === "string") transcript.model = payload.model;
    }
    if (record.type !== "response_item") continue;
    if (payload.type === "message" && Array.isArray(payload.content)) {
      if (payload.role !== "user" && payload.role !== "assistant") continue;
      for (const block of payload.content) {
        if (!isObject(block) || typeof block.text !== "string") continue;
        if (payload.role === "user") transcript.say("User", readable(block.text));
        else transcript.say("Assistant", block.text);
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
const ROLLOUT = new RegExp(`(${UUID})(_${UUID})?\\.jsonl(\\.zst)?$`);
const fileOf = ({ name }: Piece) => name.slice(name.lastIndexOf("/") + 1).replace(/\.zst$/, "");

export class Codex {
  /** The first record of a file never changes. */
  readonly #heads = new Map<string, Json>();
  #rollouts = new Map<string, Rollout[]>();
  #children = new Map<string, string[]>();
  /** Threads that belong to the conversation of another one. */
  absorbed: string[] = [];

  /** The files of each conversation: its own, the newest first, and then those of its agents. */
  async group(pieces: Piece[]): Promise<Map<string, Piece[]>> {
    const rollouts = new Map<string, Rollout[]>();
    const seen = new Set<string>();
    // The name begins with the time, and the directories can hold copies.
    const sorted = pieces.toSorted((a, b) => (fileOf(a) < fileOf(b) ? 1 : -1));
    for (const piece of sorted) {
      const thread = ROLLOUT.exec(piece.name)?.[1];
      if (!thread || seen.has(fileOf(piece))) continue;
      seen.add(fileOf(piece));
      const meta = await this.#headOf(piece.file);
      const rollout = { piece, thread, parent: parentOf(meta), meta };
      rollouts.set(thread, [...(rollouts.get(thread) ?? []), rollout]);
    }
    this.#rollouts = rollouts;
    this.#children = new Map();
    this.absorbed = [];
    const conversations = new Map<string, Piece[]>();
    for (const thread of this.#rollouts.keys()) {
      const root = this.#rootOf(thread);
      if (root === thread) continue;
      this.absorbed.push(thread);
      this.#children.set(root, [...(this.#children.get(root) ?? []), thread]);
    }
    for (const [thread, own] of this.#rollouts) {
      if (this.#rootOf(thread) !== thread) continue;
      const theirs = (this.#children.get(thread) ?? []).flatMap((c) => this.#rollouts.get(c)!);
      conversations.set(
        thread,
        [...own, ...theirs].map(({ piece }) => piece),
      );
    }
    return conversations;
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

  /** The conversation that an agent worked for, through all agents in between. */
  #rootOf(thread: string): string {
    const passed = new Set<string>();
    let at = thread;
    for (;;) {
      const parent = this.#rollouts.get(at)?.[0]?.parent;
      if (!parent || !this.#rollouts.has(parent) || passed.has(at)) return at;
      passed.add(at);
      at = parent;
    }
  }

  async read(thread: string): Promise<Whole> {
    const session = parseCodex(await this.#recordsOf(thread));
    const agents: AgentRun[] = [];
    for (const id of this.#children.get(thread) ?? []) {
      const { meta, parent } = this.#rollouts.get(id)![0]!;
      const records = [...(await this.#recordsOf(id))];
      const before = await this.#recordsOf(parent!);
      const { agent_nickname: name, agent_role: role, agent_path: path } = spawned(meta);
      agents.push({
        id,
        title: path?.split("/").at(-1) ?? null,
        role: role ?? name ?? guardian(meta),
        workflow: null,
        session: parseCodex(withoutCopy(records, before)),
      });
    }
    return { session, agents };
  }

  /** What was said in a thread, together with the part of an earlier file that it goes on from. */
  async #recordsOf(thread: string, at = 0): Promise<Iterable<unknown>> {
    const rollouts = this.#rollouts.get(thread)!;
    const { piece, meta } = rollouts[at]!;
    const records = await recordsOf(piece.file);
    const { history_base: base } = meta;
    if (!isObject(base) || base.thread_id !== thread || !rollouts[at + 1]) return records;
    const end = Number(base.end_ordinal_exclusive);
    const earlier = await this.#recordsOf(thread, at + 1);
    return (function* () {
      for (const record of earlier) {
        if (isObject(record) && Number(record.ordinal) < end) yield record;
      }
      yield* records;
    })();
  }
}

/** Where the original of a piece goes, below `original/`. */
export function nameCodex(piece: Piece, thread: string, isNewest: boolean): string {
  if (isNewest) return "session.jsonl";
  const isOwn = ROLLOUT.exec(piece.name)?.[1] === thread;
  return `${isOwn ? "earlier" : "agents"}/${fileOf(piece)}`;
}

const text = (value: unknown) => (typeof value === "string" && value ? value : null);

function spawned(meta: Json) {
  const source =
    isObject(meta.source) && isObject(meta.source.subagent) ? meta.source.subagent : {};
  const about = { ...(isObject(source.thread_spawn) ? source.thread_spawn : {}) };
  const field = (name: string) => text(meta[name]) ?? text(about[name]);
  return {
    parent_thread_id: field("parent_thread_id"),
    agent_nickname: field("agent_nickname"),
    agent_role: field("agent_role"),
    agent_path: field("agent_path"),
  };
}

/** Codex runs some agents by itself, such as `guardian`, which checks what others want to do. */
const guardian = ({ source }: Json) =>
  isObject(source) && isObject(source.subagent) ? text(source.subagent.other) : null;

const parentOf = (meta: Json) => spawned(meta).parent_thread_id;

/** An agent can begin with a copy of the conversation it came from. That is not its own work. */
function* withoutCopy(records: unknown[], parent: Iterable<unknown>): Generator<unknown> {
  const said = new Set<string>();
  for (const record of parent) said.add(messageIn(record) ?? "");
  const messages = records.map(messageIn);
  const first = messages.findIndex((message) => message !== null && !said.has(message));
  const own = first < 0 ? messages.findLastIndex((message) => message !== null) + 1 : first;
  for (const [i, record] of records.entries()) {
    if (i >= own || (isObject(record) && record.type !== "response_item")) yield record;
  }
}

function messageIn(record: unknown): string | null {
  if (!isObject(record) || record.type !== "response_item" || !isObject(record.payload))
    return null;
  const { type, role, content } = record.payload;
  if (type !== "message" || (role !== "user" && role !== "assistant")) return null;
  return JSON.stringify([role, content]);
}
