import { homedir } from "node:os";
import { join } from "node:path";
import type { Adapter } from "./adapter.ts";
import { piecesIn, readJson, recordsOf } from "./files.ts";
import type { Piece } from "./files.ts";
import { isObject, textOf, Transcript, without } from "./session.ts";
import type { AgentRun, Json, Session, Whole } from "./session.ts";

const readable = without("system-reminder", "system");

export function parseKimi(records: Iterable<unknown>): Session & { profile: string | null } {
  const transcript = new Transcript();
  let profile: string | null = null;
  for (const record of records) {
    if (!isObject(record)) continue;
    const { type, message, event } = record;
    profile ??= textOf(record.profileName);
    if (type === "llm.request") transcript.model = textOf(record.model);
    if (type === "context.append_message" && isObject(message) && message.role === "user") {
      const { origin } = message;
      // Kimi adds the date and the like as messages of the user.
      if (isObject(origin) && origin.kind === "injection") continue;
      transcript.at(record.time);
      transcript.pieces("User", message.content, readable);
    }
    if (type !== "context.append_loop_event" || !isObject(event)) continue;
    transcript.at(record.time);
    if (event.type === "content.part") transcript.pieces("Assistant", [event.part]);
    if (event.type === "tool.call") transcript.tool(textOf(event.name) ?? "tool", event.args);
  }
  return { ...transcript.finish(), profile };
}

/** `<work directory>/<session>/state.json` and `<work directory>/<session>/agents/<agent>/wire.jsonl`. */
const PART = /^[^/]+\/(session_[\w-]+)\/((?:state\.json|agents\/([^/]+)\/.+))$/;

function group(pieces: Piece[]): Map<string, Piece[]> {
  const found = new Map<string, Piece[]>();
  for (const piece of pieces) {
    const [, id, rest] = PART.exec(piece.name) ?? [];
    if (!id) continue;
    const own = found.get(id) ?? [];
    if (rest === "agents/main/wire.jsonl") own.unshift(piece);
    else own.push(piece);
    found.set(id, own);
  }
  for (const [id, [first]] of found)
    if (!first!.name.endsWith("/main/wire.jsonl")) found.delete(id);
  return found;
}

async function read(pieces: Piece[]): Promise<Whole> {
  const state = pieces.find(({ name }) => name.endsWith("/state.json"));
  const about = ((state && (await readJson(state.file))) ?? {}) as Json;
  const agents: AgentRun[] = [];
  for (const { file, name } of pieces.slice(1)) {
    const id = PART.exec(name)?.[3];
    if (!id || !name.endsWith("/wire.jsonl")) continue;
    const session = parseKimi(await recordsOf(file));
    agents.push({ id, title: null, role: session.profile, workflow: null, session });
  }
  const session = parseKimi(await recordsOf(pieces[0]!.file));
  const title = textOf(about.title);
  const directory = textOf(about.workDir) ?? textOf(about.cwd);
  return { session: { ...session, title: title ?? session.title, directory }, agents };
}

export const kimi: Adapter = {
  directories: [join(process.env.KIMI_CODE_HOME ?? join(homedir(), ".kimi-code"), "sessions")],
  find: async (directories) => group(await piecesIn(directories)),
  read: (_, pieces) => read(pieces),
  name: ({ name }, _, isFirst) => (isFirst ? "session.jsonl" : PART.exec(name)![2]!),
};
