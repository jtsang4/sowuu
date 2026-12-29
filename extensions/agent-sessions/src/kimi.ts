import { homedir } from "node:os";
import { join } from "node:path";
import type { Adapter } from "./adapter.ts";
import { oldestFirst, piecesIn, readJson, recordsOf } from "./files.ts";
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

/** `<work directory>/session_<id>/state.json` and `<work directory>/session_<id>/agents/<agent>/wire.jsonl`. */
const PART = /^[^/]+\/session_([\da-z][\da-z-]*)\/((?:state\.json|agents\/([^/]+)\/.+))$/;

const MAIN = "agents/main/wire.jsonl";
const partOf = ({ name }: Piece) => PART.exec(name)?.[2] ?? "";

function group(pieces: Piece[]): Map<string, Piece[]> {
  const found = new Map<string, Piece[]>();
  const directoryOf = ({ name }: Piece) => name.split("/", 2).join("/");
  const own = Map.groupBy(
    pieces.filter((piece) => partOf(piece)),
    directoryOf,
  );
  for (const main of oldestFirst(pieces)) {
    if (partOf(main) !== MAIN) continue;
    const others = own.get(directoryOf(main))!.filter((piece) => piece !== main);
    found.set(PART.exec(main.name)![1]!, [main, ...others]);
  }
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
  name: (piece) => (partOf(piece) === MAIN ? "session.jsonl" : partOf(piece)),
};
