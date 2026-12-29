/** A conversation as readable Markdown. */
export interface Session {
  title: string;
  started: string | null;
  updated: string | null;
  directory: string | null;
  model: string | null;
  turns: number;
  text: string;
  /** Its beginning is not at the source any more. */
  isCut?: boolean;
  /** The address of the repository, if the agent wrote it down. */
  repository?: string | null;
}

/** What another agent did for a conversation. */
export interface AgentRun {
  id: string;
  /** What it was asked to do, in a few words. */
  title: string | null;
  /** Such as `Explore`. */
  role: string | null;
  /** The run of a workflow that started it. */
  workflow: string | null;
  session: Session;
}

/** A conversation and all that belongs to it. */
export interface Whole {
  session: Session;
  agents: AgentRun[];
}

const MAX_TOOL_INPUT = 300;

/** A line that a tool which runs agents adds below what was said: `<some-message id="…"/>`. */
const ENVELOPE = /<[a-z]+-message(?:\s+[\w-]+="[^"]*")+\s*\/>$/;

/** What a prompt looks like without the marks of Markdown. */
const plain = (text: string) =>
  text
    .replace(/^\s*(?:#+|>|[-*])\s+/gm, "")
    .replace(/\*\*|`/g, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1");

/** Collects what people search for later: both sides' words, and one line per tool call. */
export class Transcript {
  title: string | null = null;
  directory: string | null = null;
  model: string | null = null;
  #firstPrompt: string | null = null;
  #started: string | null = null;
  #updated: string | null = null;
  #turns = 0;
  #speaker: string | null = null;
  readonly #parts: string[] = [];

  /** `timestamp`: a date as text, or in milliseconds. */
  at(timestamp: unknown): void {
    const time = typeof timestamp === "number" ? new Date(timestamp).toISOString() : timestamp;
    if (typeof time !== "string") return;
    this.#started ??= time;
    this.#updated = time;
  }

  /**
   * Takes what one side said from the pieces that a message consists of. Agents agree about them, except
   * for the names. `readable` leaves out what the user did not write.
   */
  pieces(
    speaker: "User" | "Assistant",
    content: unknown,
    readable: (text: string) => string = (text) => text,
  ): void {
    if (typeof content === "string") return this.say(speaker, readable(content));
    if (!Array.isArray(content)) return;
    for (const piece of content) {
      if (!isObject(piece)) continue;
      const { type, text, name, toolName, input, args, arguments: values } = piece;
      if (type === "text" && typeof text === "string") this.say(speaker, readable(text));
      else if (type === "tool_use" || type === "toolCall" || type === "tool-call") {
        this.tool(textOf(name) ?? textOf(toolName) ?? "tool", input ?? args ?? values);
      }
    }
  }

  say(speaker: "User" | "Assistant", text: string): void {
    const clean = (speaker === "User" ? text.trim().replace(ENVELOPE, "") : text).trim();
    if (!clean) return;
    this.#turns++;
    if (speaker === "User") this.#firstPrompt ??= clean;
    if (this.#speaker !== speaker) this.#parts.push(`## ${speaker}`);
    this.#speaker = speaker;
    this.#parts.push(clean);
  }

  tool(name: string, input: unknown): void {
    const text = typeof input === "string" ? input : JSON.stringify(input ?? "");
    const line = text.replace(/\s+/g, " ").trim();
    const short = line.length > MAX_TOOL_INPUT ? `${line.slice(0, MAX_TOOL_INPUT)}…` : line;
    if (this.#speaker !== "Assistant") this.#parts.push("## Assistant");
    this.#speaker = "Assistant";
    this.#parts.push(`> ${name}: ${short}`);
  }

  finish(): Session {
    const title = plain(this.title ?? this.#firstPrompt ?? "Untitled session")
      .replace(/\s+/g, " ")
      .trim();
    return {
      title: (title.length > 100 ? `${title.slice(0, 99)}…` : title).toWellFormed(),
      started: this.#started,
      updated: this.#updated,
      directory: this.directory,
      model: this.model,
      turns: this.#turns,
      // Half of a character would come back from the disk as something else.
      text: this.#parts.join("\n\n").toWellFormed(),
    };
  }
}

/**
 * The whole text of a conversation whose beginning is gone at the source, with what was stored before.
 * `stored` can already contain a part of what is still there. If the two do not meet exactly, something is
 * in the text twice. That is better than to lose it.
 */
export function resume(stored: string, now: string): string {
  if (!stored.trim() || !now) return stored.trimEnd() || now;
  const before = stored.trimEnd().split("\n\n");
  // It can go on in the middle of what one side said, and then the name of the side stands further up.
  const [name, ...rest] = now.split("\n\n");
  for (const length of overlaps(before, rest)) {
    const earlier = before.slice(0, before.length - length);
    if (earlier.findLast(isSpeaker) === name) return [...earlier, ...rest].join("\n\n");
  }
  return [...before, now].join("\n\n");
}

const isSpeaker = (line: string) => line === "## User" || line === "## Assistant";

/** How many of the last of `a` are also the first of `b`, the most first. This is the method of Knuth, Morris and Pratt. */
function* overlaps(a: string[], b: string[]): Generator<number> {
  /** For each beginning of `b`: how much of its end is also a beginning of `b`. */
  const shorter = [0, 0];
  const next = (length: number, line: string) => {
    let n = length;
    while (n > 0 && b[n] !== line) n = shorter[n]!;
    return b[n] === line ? n + 1 : 0;
  };
  for (let i = 1; i < b.length; i++) shorter.push(next(shorter[i]!, b[i]!));
  let length = 0;
  for (const line of a) length = next(length, line);
  for (; length > 0; length = shorter[length]!) yield length;
}

export type Json = Record<string, unknown>;

/** Leaves out elements such as `<system-reminder>…</system-reminder>`, which agents add to a message. */
export const without = (...names: string[]) => {
  const added = new RegExp(`<(${names.join("|")})(?:\\s[^>]*)?>[\\s\\S]*?</\\1>`, "g");
  return (text: string) => text.replace(added, "");
};

/** Text that is not empty. */
export const textOf = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

export const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
