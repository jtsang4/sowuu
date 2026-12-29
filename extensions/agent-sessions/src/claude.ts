import { basename, dirname, join } from "node:path";
import { firstRecord, recordsOf } from "./files.ts";
import type { Piece } from "./files.ts";
import { isObject, Transcript } from "./session.ts";
import type { AgentRun, Session, Whole } from "./session.ts";

/** Text that Claude Code itself puts into the user's messages. */
const INJECTED =
  /<(system-reminder|local-command-caveat|local-command-stdout|command-message|task-notification)>[\s\S]*?<\/\1>/g;

function readable(text: string): string {
  return text
    .replace(INJECTED, "")
    .replace(/<command-name>(.*?)<\/command-name>/g, "$1")
    .replace(/<command-args>([\s\S]*?)<\/command-args>/g, "$1");
}

/** `ofAgent`: the whole file is a side conversation, which a main one leaves out. */
export function parseClaude(records: Iterable<unknown>, ofAgent = false): Session {
  const transcript = new Transcript();
  for (const record of records) {
    if (!isObject(record)) continue;
    if (typeof record.customTitle === "string") transcript.title = record.customTitle;
    else if (typeof record.aiTitle === "string") transcript.title ??= record.aiTitle;
    if (record.type !== "user" && record.type !== "assistant") continue;
    if ((record.isSidechain && !ofAgent) || record.isMeta || !isObject(record.message)) continue;
    transcript.at(record.timestamp);
    if (typeof record.cwd === "string") transcript.directory ??= record.cwd;
    const { content, model } = record.message;
    if (typeof model === "string" && !model.startsWith("<")) transcript.model = model;
    const speaker = record.type === "user" ? "User" : "Assistant";
    const blocks = typeof content === "string" ? [{ type: "text", text: content }] : content;
    if (!Array.isArray(blocks)) continue;
    for (const block of blocks) {
      if (!isObject(block)) continue;
      if (block.type === "text" && typeof block.text === "string") {
        transcript.say(speaker, speaker === "User" ? readable(block.text) : block.text);
      } else if (block.type === "tool_use") {
        transcript.tool(String(block.name), block.input);
      }
    }
  }
  return transcript.finish();
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const MAIN = new RegExp(`^[^/]+/(${UUID})\\.jsonl(\\.zst)?$`);
/** What Claude Code keeps beside a transcript: `<id>/subagents/…`, `<id>/tool-results/…`, `<id>.orphaned-….jsonl`. */
const BESIDE = new RegExp(`^[^/]+/(${UUID})([/.].+)$`);
const AGENT = /\/agent-([\w-]+)\.jsonl(\.zst)?$/;

/** The transcript of each session first, and then everything that belongs to it. */
export function groupClaude(pieces: Piece[]): Map<string, Piece[]> {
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
  return [...new Map(sorted.map((piece) => [nameClaude(piece), piece])).values()];
}

/** Where the original of a piece goes, below `original/`. */
export function nameClaude({ name }: Piece): string {
  const [, id = "", rest = ""] = BESIDE.exec(name) ?? [];
  return MAIN.test(name) ? "session.jsonl" : rest.startsWith("/") ? rest.slice(1) : id + rest;
}

export async function readClaude([main, ...beside]: Piece[]): Promise<Whole> {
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
