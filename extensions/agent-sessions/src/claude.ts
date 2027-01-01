import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { Adapter } from "./adapter.ts";
import { firstRecord, piecesIn, recordsOf } from "./files.ts";
import type { Piece } from "./files.ts";
import { claudeKeeps } from "./expiry.ts";
import { beside, History, READERS } from "./history.ts";
import { isObject, Transcript, without } from "./session.ts";
import type { AgentRun, Json, Session, Whole, Writer } from "./session.ts";

/** Text that Claude Code itself puts into the user's messages. */
const readableText = without(
  "system-reminder",
  "local-command-caveat",
  "local-command-stdout",
  "local-command-stderr",
  "command-message",
  "task-notification",
);
const readable = (text: string) =>
  readableText(text)
    .replace(/<command-name>(.*?)<\/command-name>/g, "$1")
    .replace(/<command-args>([\s\S]*?)<\/command-args>/g, "$1");

const COMPACT_PREFIX = "This session is being continued from a previous conversation";

/** Older versions wrote a compaction summary without setting `isCompactSummary`. */
function isCompactText(content: unknown): boolean {
  if (typeof content === "string") return content.trimStart().startsWith(COMPACT_PREFIX);
  if (!Array.isArray(content)) return false;
  const first = content.find(
    (piece): piece is { type: string; text: string } =>
      isObject(piece) && piece.type === "text" && typeof piece.text === "string",
  );
  return first?.text.trimStart().startsWith(COMPACT_PREFIX) ?? false;
}

/** What the user wrote while Claude was working. It is in a record of its own. */
function queued(record: Json): unknown {
  const { attachment } = record;
  if (record.type !== "attachment" || !isObject(attachment)) return null;
  const { type, commandMode, isMeta, origin, prompt } = attachment;
  const fromHuman = !origin || (isObject(origin) && origin.kind === "human");
  const isPrompt = type === "queued_command" && commandMode === "prompt" && !isMeta && fromHuman;
  return isPrompt ? prompt : null;
}

/** Since the end of 2026, Claude Code notes where a message comes from. `sdk` is any program that uses it. */
function writerOf({ origin, promptSource, rowSource }: Json): Writer {
  if (rowSource === "harness") return "program";
  if (!isObject(origin)) return "unknown";
  if (origin.kind !== "human") return "program";
  return promptSource === "typed" ? "user" : "unknown";
}

/** `ofAgent`: the whole file is a side conversation, which a main one leaves out. */
export function parseClaude(records: Iterable<unknown>, ofAgent = false): Session {
  const transcript = new Transcript();
  for (const record of records) {
    if (!isObject(record)) continue;
    if (typeof record.customTitle === "string") transcript.title = record.customTitle;
    else if (typeof record.aiTitle === "string") transcript.title ??= record.aiTitle;
    if (record.isSidechain && !ofAgent) continue;
    const later = queued(record);
    if (later) {
      transcript.writer = ofAgent ? "program" : "unknown";
      transcript.at(record.timestamp);
      transcript.pieces("User", later, readable);
    }
    if (record.type !== "user" && record.type !== "assistant") continue;
    // When a conversation gets too long, Claude Code goes on with a summary of its own, in the name of the user.
    if (record.isMeta || record.isCompactSummary || !isObject(record.message)) continue;
    if (record.type === "user" && isCompactText(record.message.content)) continue;
    transcript.at(record.timestamp);
    if (typeof record.cwd === "string") transcript.directory ??= record.cwd;
    transcript.writer = ofAgent ? "program" : writerOf(record);
    const { content, model } = record.message;
    if (typeof model === "string" && !model.startsWith("<")) transcript.model = model;
    if (record.type === "user") transcript.pieces("User", content, readable);
    else transcript.pieces("Assistant", content);
  }
  return transcript.finish();
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const MAIN = new RegExp(`^[^/]+/(${UUID})\\.jsonl(\\.zst)?$`);
/** What Claude Code keeps beside a transcript: `<id>/subagents/…`, `<id>/tool-results/…`, `<id>.orphaned-….jsonl`. */
const BESIDE = new RegExp(`^[^/]+/(${UUID})([/.].+)$`);
const AGENT = /\/agent-([\w-]+)\.jsonl(\.zst)?$/;

/** The transcript of each session first, and then everything that belongs to it. */
function group(pieces: Piece[]): Map<string, Piece[]> {
  const mains = new Map<string, Piece>();
  const beside = new Map<string, Piece[]>();
  for (const piece of pieces) {
    const main = MAIN.exec(piece.name)?.[1];
    const other = main ? undefined : BESIDE.exec(piece.name)?.[1];
    if (main && piece.time > (mains.get(main)?.time ?? -1)) mains.set(main, piece);
    if (other) beside.set(other, [...(beside.get(other) ?? []), piece]);
  }
  return new Map([...mains].map(([id, main]) => [id, [main, ...newest(beside.get(id) ?? [])]]));
}

/** Without copies. A session can be in the directories of two projects. */
function newest(pieces: Piece[]): Piece[] {
  const sorted = pieces.toSorted((a, b) => a.time - b.time);
  return [...new Map(sorted.map((piece) => [nameOf(piece), piece])).values()];
}

/** Where the original of a piece goes, below `original/`. */
function nameOf({ name }: Piece): string {
  const [, id = "", rest = ""] = BESIDE.exec(name) ?? [];
  return MAIN.test(name) ? "session.jsonl" : rest.startsWith("/") ? rest.slice(1) : id + rest;
}

async function read([main, ...beside]: Piece[]): Promise<Whole> {
  const session = parseClaude(await recordsOf(main!.file));
  const agents: AgentRun[] = [];
  for (const { file, name } of beside) {
    const id = AGENT.exec(name)?.[1];
    if (!id) continue;
    const records = await recordsOf(file).catch(() => null);
    if (!records) continue;
    const about = await firstRecord(
      join(dirname(file), `${basename(file).replace(/\.jsonl(\.zst)?$/, "")}.meta.json`),
    );
    const said = (field: string) =>
      isObject(about) && typeof about[field] === "string" ? about[field] : null;
    agents.push({
      id,
      title: said("description"),
      role: said("agentType"),
      workflow: /\/workflows\/([^/]+)\//.exec(name)?.[1] ?? null,
      session: parseClaude(records, true),
    });
  }
  return { session, agents };
}

const history = new History(READERS.claude);

export const claude: Adapter = {
  directories: [join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "projects")],
  find: async (directories) => group(await piecesIn(directories)),
  read: (_, pieces) => read(pieces),
  name: nameOf,
  typed: (directories) => history.in(beside(directories, ["projects"])),
  keeps: (directories) => claudeKeeps(beside(directories, ["projects"], "settings.json")),
  parse: parseClaude,
};
