import { homedir } from "node:os";
import { join } from "node:path";
import type { Adapter } from "./adapter.ts";
import { oldestFirst, piecesIn, recordsOf } from "./files.ts";
import type { Piece } from "./files.ts";
import { isObject, textOf, Transcript, without } from "./session.ts";
import type { AgentRun, Session, Whole } from "./session.ts";

/** Pi puts the text of a skill in the place of its name. */
const skill = /<skill name="([^"]*)"[^>]*>[\s\S]*?<\/skill>/g;
const added = without("system-reminder");
const readable = (text: string) => added(text.replace(skill, "/skill:$1"));

export function parsePi(records: Iterable<unknown>): Session & { role: string | null } {
  const transcript = new Transcript();
  let name: string | null = null;
  for (const record of records) {
    if (!isObject(record)) continue;
    if (record.type === "session") {
      transcript.at(record.timestamp);
      transcript.directory = textOf(record.cwd);
    }
    if (record.type === "session_info") name = textOf(record.name);
    if (record.type !== "message" || !isObject(record.message)) continue;
    const { role, content, model, command } = record.message;
    transcript.at(record.timestamp);
    transcript.writer = role === "bashExecution" ? "program" : "unknown";
    if (role === "user") transcript.pieces("User", content, readable);
    if (role === "bashExecution" && textOf(command))
      transcript.say("User", `\`! ${textOf(command)}\``);
    if (role !== "assistant") continue;
    transcript.model = textOf(model) ?? transcript.model;
    transcript.pieces("Assistant", content);
  }
  // Such as `subagent-reviewer-1d27250a-1`, which says nothing about its task.
  const role = /^subagent-(.+)-[0-9a-f]+-\d+$/.exec(name ?? "")?.[1] ?? null;
  if (!role) transcript.title = name;
  return { ...transcript.finish(), role };
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const MAIN = new RegExp(`^(?:[^/]+/)?[^/]*_(${UUID})\\.jsonl$`);
/** The extension for agents keeps their conversations in a directory beside the main one. */
const BESIDE = new RegExp(`^(?:[^/]+/)?[^/]*_(${UUID})/(.+)$`);
const AGENT = /^([\w-]+)\/run-(\d+)\/session\.jsonl$/;

function group(pieces: Piece[]): Map<string, Piece[]> {
  const found = new Map<string, Piece[]>();
  for (const piece of oldestFirst(pieces)) {
    const id = MAIN.exec(piece.name)?.[1];
    if (id) found.set(id, [piece]);
  }
  for (const piece of pieces) {
    const own = found.get(BESIDE.exec(piece.name)?.[1] ?? "");
    if (own && piece.name.startsWith(own[0]!.name.replace(/\.jsonl$/, "/"))) own.push(piece);
  }
  return found;
}

async function read([main, ...beside]: Piece[]): Promise<Whole> {
  const agents: AgentRun[] = [];
  for (const { file, name } of beside) {
    const [, run, n] = AGENT.exec(BESIDE.exec(name)?.[2] ?? "") ?? [];
    if (!run) continue;
    const session = parsePi(await recordsOf(file));
    agents.push({ id: `${run}-${n}`, title: null, role: session.role, workflow: null, session });
  }
  return { session: parsePi(await recordsOf(main!.file)), agents };
}

export const pi: Adapter = {
  directories: [
    process.env.PI_CODING_AGENT_SESSION_DIR ??
      join(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi/agent"), "sessions"),
  ],
  find: async (directories) => group(await piecesIn(directories)),
  read: (_, pieces) => read(pieces),
  name: ({ name }) => BESIDE.exec(name)?.[2] ?? "session.jsonl",
};
