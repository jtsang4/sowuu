import * as fs from "node:fs";
import { dirname, join } from "node:path";
import { redact } from "./login.ts";

/** Everything that happened in a run, in order. */
export type Entry = { step: number; time: string } & (
  | { kind: "step"; title: string; day: string }
  | { kind: "wake" }
  | { kind: "setup"; text: string; answer: string; answerWords: number }
  | { kind: "said"; text: string; answer: string; answerWords: number }
  | {
      kind: "session";
      id: string;
      startedBy: string;
      parent: string | null;
      what: "start" | "end";
      seconds?: number;
      code?: number | null;
      isLate?: boolean;
    }
  | { kind: "quiet"; seconds: number; isCut: boolean }
  | { kind: "open" }
  | { kind: "saw"; text: string; words: number }
  | { kind: "pressed"; what: string }
  | { kind: "wrote"; where: string; text: string; words: number }
  | {
      kind: "told";
      session: string;
      /** It went on with a conversation of this moment, so the person did not have to begin anything. */
      isReply: boolean;
      text: string;
      words: number;
      answer: string;
      answerWords: number;
    }
  | { kind: "did"; text: string }
  | { kind: "visit"; visit: Visit }
  | { kind: "limit" }
  | { kind: "trouble"; text: string }
);
type WithoutPlace<T> = T extends unknown ? Omit<T, "step" | "time"> : never;
export type Happening = WithoutPlace<Entry>;

/** What the player says about a moment when it is over. */
export interface Visit {
  looked: boolean;
  why: string;
  /** What they had to react to, in their view, and whether what they saw was enough for it. */
  reactions: { about: string; enough: boolean; missing: string }[];
  remembers: string;
}

/** The directory of one run. Nothing gets there with a secret in it. */
export class Records {
  readonly dir: string;
  constructor(dir: string) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
  }

  path = (...names: string[]): string => join(this.dir, ...names);

  add(entry: Entry): void {
    fs.appendFileSync(this.path("events.jsonl"), `${redact(JSON.stringify(entry))}\n`);
  }

  entries(): Entry[] {
    return this.readText("events.jsonl")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Entry);
  }

  write(name: string, content: unknown): void {
    const text = typeof content === "string" ? content : `${JSON.stringify(content, null, 2)}\n`;
    const file = this.path(name);
    fs.mkdirSync(dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.new`, redact(text));
    fs.renameSync(`${file}.new`, file);
  }

  readText(name: string): string {
    return fs.existsSync(this.path(name)) ? fs.readFileSync(this.path(name), "utf8") : "";
  }
  read<T>(name: string): T | null {
    const text = this.readText(name);
    return text ? (JSON.parse(text) as T) : null;
  }
}

/** Words as the language counts them, also in one that puts no spaces between them. */
export function countWords(text: string, language: string): number {
  const parts = new Intl.Segmenter(language, { granularity: "word" }).segment(text);
  return [...parts].filter(({ isWordLike }) => isWordLike).length;
}

/** What an agent did, as a person can read it. Long results are cut. */
export function transcriptOf(input: string, out: string, log: string): string {
  const cut = (text: string, length = 1500) =>
    text.length > length
      ? `${text.slice(0, length)}\n… (${text.length - length} more letters)`
      : text;
  const parts = [`## Was asked\n\n${input.trim() || "(in its arguments)"}`];
  let isJson = false;
  for (const line of out.split("\n")) {
    let event: {
      type?: string;
      message?: { content?: unknown };
      item?: {
        type: string;
        text?: string;
        tool?: string;
        arguments?: unknown;
        result?: unknown;
        error?: unknown;
      };
      result?: string;
      num_turns?: number;
      is_error?: boolean;
    };
    try {
      event = JSON.parse(line) as typeof event;
    } catch {
      continue;
    }
    isJson = true;
    const item = event.item;
    if (event.type === "item.completed" && item) {
      if (item.type === "agent_message" && item.text) parts.push(item.text);
      if (item.type === "mcp_tool_call")
        parts.push(
          `### ${item.tool}\n\n${cut(JSON.stringify(item.arguments ?? {}))}\n\n${cut(JSON.stringify(item.result ?? item.error ?? ""), 800)}`,
        );
    }
    const content = event.message?.content;
    for (const block of Array.isArray(content) ? (content as Record<string, unknown>[]) : []) {
      if (block.type === "text") parts.push(String(block.text as string));
      if (block.type === "tool_use") {
        const { command, ...rest } = block.input as { command?: string };
        const text = command ?? JSON.stringify(rest);
        parts.push(`### ${String(block.name as string)}\n\n\`\`\`\n${cut(text)}\n\`\`\``);
      }
      if (block.type === "tool_result") {
        const result = block.content;
        const text = typeof result === "string" ? result : JSON.stringify(result);
        parts.push(`\`\`\`\n${cut(text, 800)}\n\`\`\``);
      }
    }
    if (event.type === "result") {
      parts.push(
        `## Ended${event.is_error ? " with an error" : ""} after ${event.num_turns} turns`,
      );
      if (event.is_error) parts.push(String(event.result));
    }
  }
  if (!isJson) parts.push(out, log && `## Log\n\n${log}`);
  return `${parts.filter(Boolean).join("\n\n")}\n`;
}
