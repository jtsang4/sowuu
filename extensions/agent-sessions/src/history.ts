import { join } from "node:path";
import type { Said } from "@sowuu/sdk";
import { pieceOf, recordsOf } from "./files.ts";
import { BACKGROUND, COMMAND, isObject, textOf, Transcript } from "./session.ts";
import type { Json, Session } from "./session.ts";

/**
 * In the terminal, agents keep what somebody typed, so that they can bring it back with the arrow keys. That stays when
 * the conversation is deleted, and it proves that a person wrote a message.
 */
export interface Typed {
  text: string;
  /** ISO date. */
  at: string;
  directory: string | null;
}

interface Line extends Typed {
  conversation: string;
}

/** How one agent writes a line. Null for what belongs to no conversation, or is no message to the agent. */
type Reader = (record: Json) => Line | null;

const dateOf = (time: unknown) => {
  const date = new Date(typeof time === "number" || typeof time === "string" ? time : NaN);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

function line(conversation: unknown, text: unknown, time: unknown, directory: unknown) {
  const id = textOf(conversation);
  const words = textOf(text);
  const at = dateOf(time);
  if (!id || !words || !at || COMMAND.test(words) || words.startsWith(BACKGROUND)) return null;
  return { conversation: id, text: words, at, directory: textOf(directory) };
}

/** Long pasted text stands beside a line, and sometimes only its hash does. */
function withPasted(text: unknown, pasted: unknown): unknown {
  if (typeof text !== "string" || !isObject(pasted)) return text;
  return text.replace(/\[Pasted text #(\d+)[^\]]*\]/g, (mark, n: string) => {
    const part = pasted[n];
    return isObject(part) && typeof part.content === "string" ? part.content : mark;
  });
}

export const READERS = {
  claude: (r) => line(r.sessionId, withPasted(r.display, r.pastedContents), r.timestamp, r.project),
  codex: (r) => line(r.session_id, r.text, Number(r.ts) * 1000, null),
  antigravity: (r) => line(r.conversationId, r.display, r.timestamp, r.workspace),
  grok: (r) => (r.is_bash ? null : line(r.session_id, r.prompt, r.timestamp, null)),
} satisfies Record<string, Reader>;

/** What somebody typed in each conversation, in the order of time. A file is read again only after it changed. */
export class History {
  readonly #read: Reader;
  #files = new Map<string, { version: string; lines: Line[] }>();
  constructor(read: Reader) {
    this.#read = read;
  }

  async in(files: string[]): Promise<Map<string, Typed[]>> {
    const now = new Map<string, { version: string; lines: Line[] }>();
    for (const file of new Set(files)) {
      const piece = await pieceOf(file, file);
      if (!piece) continue;
      const version = `${piece.size} ${piece.time}`;
      const known = this.#files.get(file);
      const lines = known?.version === version ? known.lines : await this.#linesOf(file);
      now.set(file, { version, lines });
    }
    this.#files = now;
    const all = [...now.values()].flatMap(({ lines }) => lines);
    return Map.groupBy(
      all.toSorted((a, b) => a.at.localeCompare(b.at)),
      ({ conversation }) => conversation,
    );
  }

  async #linesOf(file: string): Promise<Line[]> {
    const records = [...(await recordsOf(file))];
    return records.flatMap((record) => (isObject(record) && this.#read(record)) || []);
  }
}

/** The file with this name beside each directory with conversations. */
export const beside = (directories: string[], name = "history.jsonl") =>
  directories.map((directory) => join(directory, "..", name));

const plain = (text: string) => text.replace(/\s+/g, " ").trim();
const MARK = /\[(?:Pasted text|Image|\.{3}Truncated text) #\d+[^\]]*\]/;

/** Whether a message is what somebody typed. A mark stands for text that the history does not have. */
function isTyped(message: string, typed: string): boolean {
  const parts = plain(typed).split(MARK);
  const words = plain(message);
  if (parts.length === 1) return words === parts[0];
  const [first, last] = [parts[0]!.trim(), parts.at(-1)!.trim()];
  // A mark alone could be any message.
  if (!parts.some((part) => part.trim().length > 2)) return false;
  if (!words.startsWith(first) || !words.endsWith(last)) return false;
  let from = 0;
  return parts.every((part) => {
    const at = words.indexOf(part.trim(), from);
    from = at + part.trim().length;
    return at >= 0;
  });
}

/** Now it is known that a person wrote these. Each line proves one message, because a program can send the same words. */
export function confirmed(said: Said[], typed: Typed[]): Said[] {
  const left = [...typed];
  return said.map((passage) => {
    if (!passage.by) return passage;
    const found = left.findIndex(({ text }) => isTyped(passage.text, text));
    if (found < 0) return passage;
    left.splice(found, 1);
    const { text, at } = passage;
    return { text, ...(at && { at }) };
  });
}

/** What is left of a conversation that is gone. */
export function onlyTyped(typed: Typed[], agent: string): Session {
  const transcript = new Transcript();
  transcript.writer = "user";
  for (const { text, at, directory } of typed) {
    transcript.directory ??= directory;
    transcript.at(at);
    transcript.say("User", text);
  }
  const session = transcript.finish();
  const notice = `> Only what the user typed is left of this conversation, from the input history of ${agent}. What the agent said and did is gone.`;
  return { ...session, text: session.text && `${notice}\n\n${session.text}` };
}
