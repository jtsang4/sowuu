import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { families, laterPart } from "./adapter.ts";
import type { Adapter } from "./adapter.ts";
import { firstRecord, namesIn, pieceOf, piecesIn, query, readJson, recordsOf } from "./files.ts";
import type { Piece } from "./files.ts";
import { History, READERS } from "./history.ts";
import { BACKGROUND, isObject, textOf, Transcript } from "./session.ts";
import type { Session, Whole } from "./session.ts";

/** The words of the user. Beside them, there is what Antigravity adds. */
function promptIn(text: string): string {
  const found = /<USER_REQUEST>([\s\S]*)<\/USER_REQUEST>/.exec(text)?.[1];
  return found ?? text.replace(/<([A-Z_]+)>[\s\S]*?<\/\1>/g, "");
}

/** A message from another agent, such as the task of one that was started by it. */
const MESSAGE =
  /\[Message\][^\n]*?\bsender=(\S+)[\s\S]*?\bcontent=([\s\S]*?)\s*(?:<\/SYSTEM_MESSAGE>|$)/;

/** `parent`: the agent that gives the tasks here. */
export function parseAntigravity(
  records: Iterable<unknown>,
  parent?: string,
): Session & { start: number } {
  const transcript = new Transcript();
  let first: unknown;
  let last = "";
  for (const record of records) {
    if (!isObject(record)) continue;
    const { type, step_index: step, content } = record;
    first ??= step;
    // A step can be written twice.
    const key = `${String(step)} ${String(type)} ${String(content)}`;
    if (key === last) continue;
    last = key;
    transcript.at(record.created_at);
    transcript.writer = type === "USER_INPUT" ? "unknown" : "program";
    if (type === "USER_INPUT") transcript.pieces("User", content, promptIn);
    if (type === "SYSTEM_MESSAGE" && parent && typeof content === "string") {
      const [, sender, task] = MESSAGE.exec(content) ?? [];
      if (sender === parent && task) transcript.say("User", task);
    }
    if (type !== "PLANNER_RESPONSE") continue;
    transcript.model = textOf(record.model) ?? transcript.model;
    transcript.pieces("Assistant", content);
    for (const call of Array.isArray(record.tool_calls) ? record.tool_calls : []) {
      if (isObject(call)) transcript.tool(textOf(call.name) ?? "tool", call.args);
    }
  }
  const start = Number(first ?? 0);
  return { ...transcript.finish(), start, isCut: start > 0 };
}

const LOG = ".system_generated/logs/transcript_full.jsonl";
/**
 * What is not kept: other forms of the transcript, and `scratch`, where agents work with whole
 * repositories.
 */
const REST = /^(?!scratch$|\.tempmediaStorage$|\.system_generated$)/;
const GENERATED = /^(?!logs$|steps$)/;
/** Shorter outputs are in the transcript. */
const LONG = 4000;
const SETTLED = 24 * 3_600_000;
interface About {
  title: string | null;
  directory: string | null;
}

class Antigravity implements Adapter {
  readonly directories = [join(homedir(), ".gemini/antigravity-cli")];
  /** The files of each conversation, the transcript first. */
  #files = new Map<string, Piece[]>();
  #parents = new Map<string, string>();
  #children = new Map<string, string[]>();
  #absorbed: { id: string; into: string }[] = [];
  /** Where a transcript begins. Antigravity can remove the first steps of a long one. */
  readonly #starts = new Map<string, number>();
  readonly #background = new Set<string>();
  #about = { version: "", all: new Map<string, About>() };
  absorbed = () => this.#absorbed;
  readonly #history = new History(READERS.antigravity);
  typed = (directories: string[]) =>
    this.#history.in(directories.map((home) => join(home, "history.jsonl")));

  async find(directories: string[]): Promise<Map<string, Piece[]>> {
    const files = new Map<string, Piece[]>();
    const parents = new Map<string, string>();
    for (const home of directories) {
      await this.#readAbout(join(home, "conversation_summaries.db"));
      for (const id of await namesIn(join(home, "brain"))) {
        const directory = join(home, "brain", id);
        const transcript = await pieceOf(join(directory, LOG), LOG);
        if (!transcript) continue;
        const known = this.#files.get(id);
        const isSame = known?.[0]?.size === transcript.size && known[0].time === transcript.time;
        // Documents change around the same time. Listing the files of all conversations each time is slow.
        const isSettled = isSame && Date.now() - transcript.time > SETTLED;
        const about = this.#about.all.get(id);
        const main = { ...transcript, ...(about && { about: JSON.stringify(about) }) };
        files.set(id, [main, ...(isSettled ? known.slice(1) : await othersIn(directory))]);
        if (!isSame) {
          const first = await firstRecord(transcript.file);
          this.#starts.set(id, startOf(first));
          if (isBackground(first)) this.#background.add(id);
        }
        for (const name of await namesIn(join(directory, ".system_generated/subagents"))) {
          if (name.endsWith(".json")) parents.set(name.slice(0, -5), id);
        }
      }
    }
    const { children, absorbed } = families(files.keys(), (id) => parents.get(id));
    for (const { id, into } of absorbed) if (this.#background.has(into)) files.delete(id);
    for (const id of this.#background) files.delete(id);
    this.#files = files;
    this.#parents = parents;
    this.#children = children;
    // The resource of an agent can have its beginning, which is gone here.
    this.#absorbed = absorbed.filter(
      ({ id }) => files.has(id) && (this.#starts.get(id) ?? 0) === 0,
    );
    const isPart = new Set(absorbed.map(({ id }) => id));
    return new Map(
      [...files]
        .filter(([id]) => !isPart.has(id))
        .map(([id, own]) => [
          id,
          [
            ...own,
            ...(children.get(id) ?? []).flatMap((child) =>
              files.get(child)!.map((piece) => ({ ...piece, name: `${child}/${piece.name}` })),
            ),
          ],
        ]),
    );
  }

  /** Titles and directories are only in a database about all conversations. */
  async #readAbout(file: string): Promise<void> {
    const pieces = await Promise.all([file, `${file}-wal`].map((path) => pieceOf(path, path)));
    const version = pieces.map((piece) => `${piece?.size} ${piece?.time}`).join();
    if (version === this.#about.version) return;
    const rows = query(file, (database) =>
      database
        .prepare(
          "SELECT conversation_id AS id, title, workspace_uris AS places FROM conversation_summaries",
        )
        .all(),
    );
    if (!rows) return;
    const all = new Map<string, About>();
    for (const { id, title, places } of rows) {
      all.set(String(id), { title: textOf(title), directory: directoryIn(places) });
    }
    this.#about = { version, all };
  }

  async read(id: string, [transcript]: Piece[]): Promise<Whole> {
    const { start, ...session } = parseAntigravity(await recordsOf(transcript!.file));
    // It can have been shortened since it was listed.
    this.#starts.set(id, start);
    const agents = [];
    for (const child of this.#children.get(id) ?? []) {
      const parent = this.#parents.get(child)!;
      const { file } = this.#files.get(child)![0]!;
      const records = await recordsOf(file);
      const about = await readJson(
        join(
          file.slice(0, -LOG.length),
          "..",
          parent,
          ".system_generated/subagents",
          `${child}.json`,
        ),
      );
      const { start: from, ...session } = parseAntigravity(records, parent);
      this.#starts.set(child, from);
      const { role, typeName } =
        isObject(about) && isObject(about.subagentDescriptor) ? about.subagentDescriptor : {};
      agents.push({
        id: from > 0 ? laterPart(child, from) : child,
        title: textOf(role),
        role: textOf(typeName),
        workflow: null,
        session,
      });
    }
    const about = this.#about.all.get(id);
    return {
      session: {
        ...session,
        title: about?.title ?? session.title,
        directory: about?.directory ?? null,
      },
      agents,
    };
  }

  name({ name }: Piece, id: string): string {
    const child = [...(this.#children.get(id) ?? [])].find((c) => name.startsWith(`${c}/`));
    const own = child ? name.slice(child.length + 1) : name;
    const start = this.#starts.get(child ?? id) ?? 0;
    // What was kept when the first steps were still there stays beside it.
    const transcript = start > 0 ? `session-from-${start}.jsonl` : "session.jsonl";
    const short = own === LOG ? transcript : own.replace(".system_generated/", "");
    return child ? `agents/${child}/${short}` : short;
  }
}

/** The first of the directories, which are written as a list of `file:` addresses. */
function directoryIn(places: unknown): string | null {
  try {
    const [first] = JSON.parse(String(places)) as unknown[];
    return typeof first === "string" ? fileURLToPath(first) : null;
  } catch {
    return null;
  }
}

const startOf = (first: unknown) => (isObject(first) ? Number(first.step_index ?? 0) : 0);

const isBackground = (first: unknown) =>
  isObject(first) &&
  typeof first.content === "string" &&
  promptIn(first.content).trimStart().startsWith(BACKGROUND);

/** What belongs to a conversation beside its transcript: documents, images, messages, and long outputs. */
async function othersIn(directory: string): Promise<Piece[]> {
  const pieces: Piece[] = [];
  const take = async (below: string, wanted: RegExp) => {
    for (const name of await namesIn(join(directory, below))) {
      if (!wanted.test(name)) continue;
      const path = below ? `${below}/${name}` : name;
      const piece = await pieceOf(join(directory, path), path);
      if (piece) pieces.push(piece);
      else {
        const inside = await piecesIn([join(directory, path)]);
        pieces.push(...inside.map((p) => ({ ...p, name: `${path}/${p.name}` })));
      }
    }
  };
  await take("", REST);
  await take(".system_generated", GENERATED);
  await take(".system_generated/logs", /^media$/);
  const steps = await piecesIn([join(directory, ".system_generated/steps")]);
  for (const step of steps) {
    if (step.size >= LONG) pieces.push({ ...step, name: `.system_generated/steps/${step.name}` });
  }
  return pieces;
}

export const antigravity: Adapter = new Antigravity();
