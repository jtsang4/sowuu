import { homedir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Adapter } from "./adapter.ts";
import { namesIn, pieceOf, piecesIn, query, readJson, recordsOf } from "./files.ts";
import type { Piece } from "./files.ts";
import { History, READERS } from "./history.ts";
import { isObject, textOf, Transcript } from "./session.ts";
import type { Json, Session, Whole } from "./session.ts";

/** What the user wrote. All other messages in the user's name are context that Grok adds. */
function promptIn(text: string): string {
  const from = text.indexOf("<user_query>");
  const to = text.lastIndexOf("</user_query>");
  return from < 0 || to < from ? "" : text.slice(from + "<user_query>".length, to);
}

/** What Grok sent to the model, from the command line program (`type`) or from the app (`role`). */
export function parseGrok(messages: Iterable<unknown>): Session {
  const transcript = new Transcript();
  for (const message of messages) {
    if (!isObject(message)) continue;
    const { content, tool_calls: calls } = message;
    const speaker = message.role ?? message.type;
    if (speaker === "user" && !message.synthetic_reason)
      transcript.pieces("User", content, promptIn);
    if (speaker !== "assistant") continue;
    transcript.model = textOf(message.model_id) ?? transcript.model;
    transcript.pieces("Assistant", content);
    for (const call of Array.isArray(calls) ? calls : []) {
      if (isObject(call)) transcript.tool(textOf(call.name) ?? "tool", call.arguments);
    }
  }
  return transcript.finish();
}

const HISTORY = "chat_history.jsonl";
const isCheckpoint = ({ name }: Piece) => name.startsWith("compaction_checkpoints/");
const DATABASE = "session.sqlite";

/** The directories of sessions of the command line program are in one for each work directory. */
async function fromProgram(home: string, found: Map<string, Piece[]>): Promise<void> {
  const root = join(home, "sessions");
  for (const project of await namesIn(root)) {
    for (const id of await namesIn(join(root, project))) {
      const history = await pieceOf(join(root, project, id, HISTORY), HISTORY);
      if (!history || history.time < (found.get(id)?.[0]!.time ?? 0)) continue;
      const all = await piecesIn([join(root, project, id)]);
      const others = all.filter(({ name }) => name !== HISTORY);
      // What it had before Grok summed it up stays beside it.
      const cuts = others.filter(isCheckpoint).length;
      const name = cuts > 0 ? `session-after-${cuts}.jsonl` : HISTORY;
      found.set(id, [{ ...history, name }, ...others]);
    }
  }
}

/** The app has a database for each session, in one of two places. */
async function fromApp(home: string, found: Map<string, Piece[]>): Promise<void> {
  for (const host of ["agent-host", "agent-host-daemon"]) {
    const root = join(home, host, "sessions");
    for (const id of await namesIn(root)) {
      const database = await pieceOf(join(root, id, DATABASE), DATABASE);
      const about = await pieceOf(join(root, id, "meta.json"), "meta.json");
      if (!database || !about || found.has(id)) continue;
      const log = await pieceOf(join(root, id, `${DATABASE}-wal`), DATABASE);
      // The latest changes are in the log until SQLite moves them.
      const size = database.size + (log?.size ?? 0);
      const time = Math.max(database.time, log?.size ? log.time : 0);
      found.set(id, [{ ...database, size, time, content: () => linesOf(database.file) }, about]);
    }
  }
}

/** The fields of a message in the format of Protocol Buffers, as far as they consist of bytes. */
function* fieldsOf(message: Uint8Array): Generator<[field: number, value: Uint8Array]> {
  let at = 0;
  const number = () => {
    let value = 0;
    for (let shift = 1; at < message.length; shift *= 128) {
      const byte = message[at++]!;
      value += (byte & 127) * shift;
      if (byte < 128) return value;
    }
    throw new Error("It ends too early");
  };
  while (at < message.length) {
    const tag = number();
    const kind = tag % 8;
    if (kind === 0) number();
    else if (kind === 1) at += 8;
    else if (kind === 5) at += 4;
    else if (kind === 2) {
      const length = number();
      yield [Math.floor(tag / 8), message.subarray(at, (at += length))];
    } else throw new Error("Unknown format");
  }
}

const MESSAGES = 1;
const ARCHIVES = 13;

/**
 * All messages that a session had. Each is stored under its hash. When a conversation gets too long, Grok
 * moves the messages into an archive, and goes on with a summary.
 */
function messagesIn(database: DatabaseSync, root: string | null): Json[] {
  const one = database.prepare("SELECT value FROM cursorDiskKV WHERE key = ?");
  const several = database.prepare(
    "SELECT value FROM cursorDiskKV WHERE key LIKE ? || ':%' ORDER BY key",
  );
  const bytesOf = (value: unknown) =>
    typeof value === "string" ? Buffer.from(value) : Buffer.from((value ?? []) as Uint8Array);
  const get = (hash: Uint8Array) =>
    bytesOf(one.get(`agentKv:blob:${Buffer.from(hash).toString("hex")}`)?.value);
  const listed = (name: string) =>
    several.all(`agentHost:${name}`).map(({ value }) => bytesOf(value).subarray(0, 32));
  const fields = (message: Uint8Array, wanted: number) =>
    [...fieldsOf(message)].filter(([field]) => field === wanted).map(([, value]) => value);

  let archives: Uint8Array[] = listed("archives");
  let hashes: Uint8Array[] = listed("prompt");
  if (hashes.length === 0 && root) {
    const state = get(Buffer.from(root, "hex"));
    archives = fields(state, ARCHIVES);
    hashes = fields(state, MESSAGES);
  }
  const all = [...archives.flatMap((archive) => fields(get(archive), MESSAGES)), ...hashes];
  const unique = new Map(all.map((hash) => [Buffer.from(hash).toString("hex"), hash]));
  return [...unique.values()].flatMap((hash) => {
    try {
      const message: unknown = JSON.parse(get(hash).toString());
      return isObject(message) ? [message] : [];
    } catch {
      return [];
    }
  });
}

async function messagesOf(file: string): Promise<Json[]> {
  const about = (await readJson(join(file, "../meta.json"))) as Json | null;
  const messages = query(file, (database) =>
    messagesIn(database, textOf(about?.latestRootBlobIdHex)),
  );
  // Better later than without the conversation.
  if (!messages) throw new Error("The database of this session cannot be read now");
  return messages;
}

/** The messages one by one. The database has them many times, with everything that Grok computed. */
async function linesOf(file: string): Promise<Uint8Array> {
  const lines = (await messagesOf(file)).map((message) => `${JSON.stringify(message)}\n`);
  return Buffer.from(lines.join(""));
}

async function read([first, ...others]: Piece[]): Promise<Whole> {
  const { file, name } = first!;
  const isApp = name === DATABASE;
  const messages = isApp ? await messagesOf(file) : await recordsOf(file);
  const about = ((await readJson(join(file, "..", isApp ? "meta.json" : "summary.json"))) ??
    {}) as Json;
  const info = isObject(about.info) ? about.info : {};
  const [workspace] = Array.isArray(about.workspacePaths) ? about.workspacePaths : [];
  const session = parseGrok(messages);
  const dateOf = (text: unknown, time: unknown) =>
    textOf(text) ?? (typeof time === "number" ? new Date(time).toISOString() : null);
  return {
    session: {
      ...session,
      title: textOf(about.generated_title) ?? textOf(about.title) ?? session.title,
      started: dateOf(about.created_at, about.createdAtMs),
      updated: dateOf(about.updated_at, about.updatedAtMs),
      directory: textOf(info.cwd) ?? textOf(workspace),
      model: session.model ?? textOf(about.current_model_id),
      // The program replaces what it summed up.
      isCut: others.some(isCheckpoint),
    },
    agents: [],
  };
}

const history = new History(READERS.grok);

/** One for each work directory. */
async function histories(homes: string[]): Promise<string[]> {
  const files = homes.map(async (home) => {
    const root = join(home, "sessions");
    return (await namesIn(root)).map((name) => join(root, name, "prompt_history.jsonl"));
  });
  return (await Promise.all(files)).flat();
}

export const grok: Adapter = {
  directories: [process.env.GROK_HOME ?? join(homedir(), ".grok")],
  async find(directories) {
    const found = new Map<string, Piece[]>();
    for (const home of directories) {
      await fromProgram(home, found);
      await fromApp(home, found);
    }
    return found;
  },
  read: (_, pieces) => read(pieces),
  typed: async (directories) => history.in(await histories(directories)),
  name: ({ name }) => (name === HISTORY || name === DATABASE ? "session.jsonl" : name),
};
