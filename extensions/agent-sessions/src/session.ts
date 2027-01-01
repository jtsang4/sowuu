import type { Said } from "@sowuu/sdk";

/** A conversation as readable Markdown. */
export interface Session {
  title: string;
  started: string | null;
  updated: string | null;
  directory: string | null;
  model: string | null;
  turns: number;
  text: string;
  /** The messages in it that the user wrote, or can have written. */
  said: Said[];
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

/**
 * Who wrote what stands in the name of the user. Most programs that talk to an agent do that in the name of the user,
 * too, and few agents note the difference. So it is `unknown`, unless the agent says it.
 */
export type Writer = "user" | "unknown" | "program";

/** What agents add as a message of its own: one element, a tag alone, or that the user stopped them. */
function isAdded(text: string): boolean {
  if (/^(?:<\/?[a-z][\w-]*(?:\s[^>]*)?>|\[Request interrupted by user[^\]]*\])$/.test(text))
    return true;
  const match = /^<([a-z][\w-]*)(?:\s[^>]*)?>([\s\S]*)<\/\1>$/.exec(text);
  // `<code>a</code> should be <code>b</code>` has the user's words between two tags.
  return match !== null && !match[2]!.includes(`</${match[1]!}>`);
}
/**
 * The extension `agent-providers` begins its tasks with this. The other agents keep no session of them, and
 * Antigravity keeps the transcript even when the session is deleted.
 */
export const BACKGROUND = "[sowuu:background]";
/** Built-in commands that only operate the agent's own program, also with options such as `/model opus`. */
const PROGRAM_COMMAND =
  /^\/(?:add-dir|agents|approvals|branch|bug|clear|color|config|context|copy|cost|desktop|diff|doctor|effort|exit|export|fast|feedback|fork|help|hooks|ide|init|insights|keybindings|login|logout|mcp|memory|model|new|output-style|permissions|plugins?|quit|record|reload-plugins|remote-control|rename|resume|rewind|sandbox|settings|skills|stats|status|statusline|theme|title|update|upgrade|usage|version|vim|voice)(?:\s|$)/i;
/** A command without text of the user, or one that only operates the agent's own program. */
export const isCommand = (text: string): boolean =>
  /^\/[\w:.-]+$/.test(text) || PROGRAM_COMMAND.test(text);

/** A line that a tool which runs agents adds below what was said: `<some-message id="…"/>`. */
const ENVELOPE = /<[a-z][\w-]*-message(?:\s+[\w-]+="[^"]*")+\s*\/>$/;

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
  #now: string | undefined;
  readonly #said: Said[] = [];
  readonly #parts: string[] = [];

  /** `timestamp`: a date as text, or in milliseconds. */
  at(timestamp: unknown): void {
    const time = typeof timestamp === "number" ? new Date(timestamp).toISOString() : timestamp;
    if (typeof time !== "string") return;
    const date = new Date(time);
    this.#now = Number.isNaN(date.getTime()) ? undefined : date.toISOString();
    this.#started ??= time;
    this.#updated = time;
  }

  /** Who writes the next messages in the name of the user. */
  writer: Writer = "unknown";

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
    const words = text.trim();
    const clean = speaker === "User" ? words.replace(ENVELOPE, "").trimEnd() : words;
    if (!clean) return;
    const isUser = speaker === "User" && this.writer !== "program" && clean === words;
    if (isUser && !isAdded(clean) && !isCommand(clean)) {
      this.#said.push({
        text: clean.toWellFormed(),
        ...(this.#now && { at: this.#now }),
        ...(this.writer === "unknown" && { by: "unknown" }),
      });
    }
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
      said: this.#said,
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

/** The same, and who wrote it. `said` is null if nobody noted that when it was stored. */
export function resumed(
  stored: { text: string; said: Said[] | null },
  now: Session,
): Pick<Session, "text" | "said"> {
  const text = resume(stored.text, now.text);
  // It ends with all that is still there, except for the name of who begins.
  const rest = now.text.split("\n\n").slice(1).join("\n\n");
  const before = stored.said ?? saidIn(text.slice(0, text.length - rest.length));
  const texts = (said: Said[]) => said.map((passage) => passage.text);
  const [length = 0] = stored.said ? overlaps(texts(before), texts(now.said)) : [];
  return { text, said: [...before.slice(0, before.length - length), ...now.said] };
}

/** A summary that Claude Code wrote, in the text of a conversation that Sowuu stored before it knew them. */
const SUMMARY = /(?:^|\n\n)This session is being continued from a previous conversation[\s\S]*$/;

/** From a text that was stored before Sowuu noted who wrote something. */
export const saidIn = (text: string): Said[] =>
  `\n\n${text}`.split(/\n\n(?=## (?:User|Assistant)(?:\n|$))/).flatMap((part): Said[] => {
    if (!part.startsWith("## User\n\n")) return [];
    const words = part.slice("## User\n\n".length).replace(SUMMARY, "").trim();
    return words && !isAdded(words) && !isCommand(words) ? [{ text: words, by: "unknown" }] : [];
  });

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
