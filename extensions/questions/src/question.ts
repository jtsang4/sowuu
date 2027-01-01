// What a question is, and how one begins. This runs in the app too, so nothing of Node.js is here.
import type { Creation, Json, Resource, Values } from "@sowuu/sdk";

/** What is done after the person agreed: by a program, or by an agent that gets these words. */
export type Step = StepInWords | StepByScript;
export interface StepInWords {
  words: string;
  /** What leaves, letter by letter. */
  text?: string;
}
export interface StepByScript {
  /** Says for a person what the script does. */
  words?: string;
  /** Below `skills` of the context directory, such as `mail/scripts/send.ts`. */
  script: string;
  input: Values;
  /** Of the script, when it was shown. Another version could do something else. */
  version: string;
  /** The revisions of the content that `input` names. */
  uses?: Record<string, string>;
}
export const isScript = (step: Step): step is StepByScript => "script" in step;

/** A program step must do its own work, without delegating to an agent or approving another step. */
export function checkScript(script: string, input: Values): void {
  if (
    script === "agent-providers/scripts/run.ts" ||
    /^questions\/scripts\/(agree|take|go-on)\.ts$/.test(script)
  ) {
    throw new Error("Use --step-words for an agent, so the person can see who will act");
  }
  if (!Object.keys(input).every((name) => /^(?!help$|no-)[a-z][\w-]*$/i.test(name))) {
    throw new Error("Invalid script option name");
  }
}

/** What was asked. It never changes: whoever wants to ask something else asks again. */
export interface Asked {
  by: string;
  choices?: string[];
  otherwise: string;
  step?: Step;
  /** The source `go-on` was there when it was asked, so nobody has to do anything after the answer. */
  goesOn?: boolean;
  /** Of everything that is shown, so that nobody agrees to something else. */
  code: string;
}

export interface Draft {
  title: string;
  text?: string;
  about?: string[];
  choices?: string[];
  otherwise: string;
  until?: string;
  step?: Step;
  next?: string;
  from?: string;
  goesOn?: boolean;
}

/** For the next agent: what this is part of, what was tried, what remains. */
export const NEXT = "next.md";

export const askedIn = ({ meta }: Pick<Resource, "meta">) => meta.asked as unknown as Asked;

/** The same for the same question, and another one as soon as anything that the person sees differs. */
export async function codeOf(shown: {
  title: string;
  text: string;
  until?: Json;
  asked: Pick<Asked, "choices" | "otherwise" | "step">;
}): Promise<string> {
  const { title, text, until = null, asked } = shown;
  const { choices = [], otherwise, step = null } = asked;
  const all = sorted([title, text.trim(), until, choices, otherwise, step as unknown as Json]);
  const bytes = new TextEncoder().encode(JSON.stringify(all));
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash.slice(0, 8), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The order of fields can change on the way through a file. */
function sorted(value: Json): Json {
  if (Array.isArray(value)) return value.map(sorted);
  if (value === null || typeof value !== "object") return value;
  const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1));
  return Object.fromEntries(entries.map(([key, inner]) => [key, sorted(inner)]));
}

/** `device` is where it is asked. An agent there goes on, because the logins and the files of the work are there. */
export const newQuestion = (draft: Draft, device: string): Creation => ({
  async run({ actor }) {
    const { title, text = "", until, next, choices, otherwise, step, about, from, goesOn } = draft;
    const shown = { ...(choices?.length && { choices }), otherwise, ...(step && { step }) };
    const asked: Asked = {
      by: actor,
      ...shown,
      ...(goesOn && { goesOn }),
      code: await codeOf({ title, text, until, asked: shown }),
    };
    return {
      title,
      meta: {
        status: "open",
        // Empty without a step, so that "Do it" is not offered.
        consent: step ? "asked" : "",
        ...(about?.length && { about }),
        ...(from && { from }),
        date: new Date().toISOString(),
        ...(until && { until }),
        device,
        asked: asked as unknown as Json,
      },
      body: text,
      ...(next && { files: { [NEXT]: `${next.trim()}\n` } }),
    };
  },
});

/** The moment in `until`. A day lasts until its end on the asking device. */
export function endOf(until: string): number {
  const isDay = /^\d{4}-\d{2}-\d{2}$/.test(until);
  return Date.parse(isDay ? `${until}T23:59:59.999` : until);
}
export const isOver = ({ until }: Values, now = Date.now()): boolean =>
  typeof until === "string" && endOf(until) < now;
