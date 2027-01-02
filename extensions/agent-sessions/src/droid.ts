import { homedir } from "node:os";
import { basename, join } from "node:path";
import { families } from "./adapter.ts";
import type { Adapter } from "./adapter.ts";
import { firstRecord, oldestFirst, piecesIn, readJson, recordsOf } from "./files.ts";
import type { Piece } from "./files.ts";
import { isObject, textOf, Transcript, without } from "./session.ts";
import type { Json, Session, Whole } from "./session.ts";

const readable = without("system-reminder", "system-notification");
/** An agent has its kind before its title, such as `worker: Look at the routes`. */
const OF_AGENT = /^([\w-]+): (.+)$/s;

export function parseDroid(records: Iterable<unknown>): Session & { isNamed: boolean } {
  const transcript = new Transcript();
  const seen = new Set<unknown>();
  let isSubagent = false;
  for (const record of records) {
    if (!isObject(record)) continue;
    if (record.type === "session_start") {
      transcript.directory = textOf(record.cwd);
      const title = textOf(record.title);
      if (title !== "New Session") transcript.title = title;
      if (textOf(record.callingSessionId)) isSubagent = true;
    }
    if (record.type !== "message" || !isObject(record.message)) continue;
    const { role, content, visibility } = record.message;
    // Some are written twice.
    if (record.id !== undefined && seen.has(record.id)) continue;
    seen.add(record.id);
    transcript.at(record.timestamp);
    if (visibility === "llm_only") continue;
    const isTyped = ["cli_tui", "desktop"].includes(String(record.message.userMessageSource));
    transcript.writer = isSubagent ? "program" : isTyped ? "user" : "unknown";
    if (role === "user") transcript.pieces("User", content, readable);
    if (role === "assistant") transcript.pieces("Assistant", content);
  }
  return { ...transcript.finish(), isNamed: transcript.title !== null };
}

const TRANSCRIPT = /\.jsonl$/;
const SETTINGS = /\.settings\.json$/;
const idOf = ({ name }: Piece) => basename(name).replace(TRANSCRIPT, "").replace(SETTINGS, "");

class Droid implements Adapter {
  readonly directories = [join(homedir(), ".factory/sessions")];
  /** The first record of a file never changes, except for the title. */
  readonly #callers = new Map<string, string | null>();
  /** The files of each session, the transcript first. */
  #files = new Map<string, Piece[]>();
  #children = new Map<string, string[]>();
  #absorbed: { id: string; into: string }[] = [];
  absorbed = () => this.#absorbed;

  async find(directories: string[]): Promise<Map<string, Piece[]>> {
    const pieces = oldestFirst(await piecesIn(directories));
    const files = new Map<string, Piece[]>();
    for (const piece of pieces) if (TRANSCRIPT.test(piece.name)) files.set(idOf(piece), [piece]);
    for (const piece of pieces) {
      const own = files.get(idOf(piece));
      const isBeside = own?.[0]!.name === piece.name.replace(SETTINGS, ".jsonl");
      if (SETTINGS.test(piece.name) && isBeside) own!.push(piece);
    }
    const callers = new Map<string, string | null>();
    for (const [id, [transcript]] of files) callers.set(id, await this.#callerOf(transcript!.file));
    const { children, absorbed } = families(files.keys(), (id) => callers.get(id));
    this.#files = files;
    this.#children = children;
    this.#absorbed = absorbed;
    const isPart = new Set(absorbed.map(({ id }) => id));
    return new Map(
      [...files]
        .filter(([id]) => !isPart.has(id))
        .map(([id, own]) => [
          id,
          [...own, ...(children.get(id) ?? []).flatMap((child) => files.get(child)!)],
        ]),
    );
  }

  /** The session that started this one. */
  async #callerOf(file: string): Promise<string | null> {
    const known = this.#callers.get(file);
    if (known !== undefined) return known;
    const record = await firstRecord(file);
    if (!isObject(record)) return null;
    const caller = textOf(record.callingSessionId);
    this.#callers.set(file, caller);
    return caller;
  }

  async read(id: string): Promise<Whole> {
    const agents = [];
    for (const child of this.#children.get(id) ?? []) {
      const session = await this.#sessionOf(child);
      const [, role = null, title = null] = (session.isNamed && OF_AGENT.exec(session.title)) || [];
      agents.push({ id: child, title, role, workflow: null, session });
    }
    return { session: await this.#sessionOf(id), agents };
  }

  async #sessionOf(id: string) {
    const [transcript, settings] = this.#files.get(id)!;
    const session = parseDroid(await recordsOf(transcript!.file));
    const about = settings && ((await readJson(settings.file)) as Json | null);
    return { ...session, model: textOf(about?.model) };
  }

  name(piece: Piece, id: string): string {
    const file = basename(piece.name);
    return idOf(piece) === id ? file.replace(id, "session") : `agents/${file}`;
  }
}

export const droid: Adapter = new Droid();
