// What a question is, and how one begins. This runs in the app too, so nothing of Node.js is here.
import { localIso } from "@sowuu/sdk";
import type { Creation, Json, Resource, Values } from "@sowuu/sdk";

/** What is done after the person agreed: by a program, or by an agent that gets these words and has the means. */
export type Step = StepInWords | StepByScript;
export interface StepInWords {
  words: string;
  /** What leaves, letter by letter. */
  text?: string;
  with: Means;
}
/** With what an agent does it. It was there when it was asked. */
export interface Means {
  name: string;
  /** Of a program. A skill or a connection of the agent has none. */
  path?: string;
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

/** What only the person can do, because nothing here can. */
export interface Yours {
  words: string;
  /** What they send or say, letter by letter. */
  text?: string;
  /** Of a script. */
  input?: Values;
  /** What should do it, and is not there now. */
  missing?: string;
}

/** A card offers what an agent does, or what the person does, and never both: nobody could say what a click means. */
export type Act = { step: Step; yours?: never } | { yours: Yours; step?: never };

/** What was asked. Whoever wants to ask something else asks again. */
export type Asked = {
  by: string;
  choices?: string[];
  otherwise: string;
} & (Act | { step?: never; yours?: never });

export interface Draft {
  title: string;
  text?: string;
  about?: string[];
  choices?: string[];
  otherwise: string;
  until?: string;
  act?: Act;
  next?: string;
  from?: string;
}

/** For the next agent: what this is part of, what was tried, what remains. */
export const NEXT = "next.md";

/** What was stored. What the card offers can be less. */
export const storedIn = ({ meta }: Pick<Resource, "meta">) => meta.asked as unknown as Asked;

/**
 * What the card offers now. A step is for the person while nothing here can do it: `missing` names what is not there, and
 * goes away when it is back.
 */
export function askedIn(question: Pick<Resource, "meta">): Asked {
  const stored = storedIn(question);
  const { step, ...rest } = stored ?? {};
  const missing = question.meta.missing as string | undefined;
  if (!step || (!missing && (isScript(step) || step.with?.name))) return stored;
  const { words = isScript(step) ? step.script : "" } = step;
  const exact = isScript(step) ? { input: step.input } : step.text && { text: step.text };
  return { ...rest, yours: { words, ...exact, ...(missing && { missing }) } };
}

/** `device` is where it is asked. An agent there goes on, because the logins and the files of the work are there. */
export const newQuestion = (draft: Draft, device: string): Creation => ({
  run({ actor }) {
    const { title, text = "", until, next, choices, otherwise, act, about, from } = draft;
    const asked: Asked = {
      by: actor,
      ...(choices?.length && { choices }),
      otherwise,
      ...act,
    };
    return {
      title,
      meta: {
        status: "open",
        // Empty without a step, so that "Do it" is not offered.
        consent: act?.step ? "asked" : "",
        ...(about?.length && { about }),
        ...(from && { from }),
        date: localIso(),
        ...(until && { until }),
        ...(next && { hasNext: true }),
        device,
        asked: asked as unknown as Json,
      },
      body: text,
      ...(next && { files: { [NEXT]: `${next.trim()}\n` } }),
    };
  },
});

/** Whether a card offers the same to the letter already. An agent that can do what was the person's is something new. */
export function isOffered(act: Act, before: Asked): boolean {
  const all = ({ step, yours }: Asked | Act) => {
    if (!step) return yours && JSON.stringify([yours.words, yours.text]);
    if (!isScript(step)) return JSON.stringify([step.words, step.text]);
    const values = Object.entries(step.input).toSorted(([x], [y]) => (x < y ? -1 : 1));
    return JSON.stringify([step.script, values]);
  };
  if (all(act) !== all(before) || (act.step && before.yours)) return false;
  const means = ({ step }: Asked | Act) => step && !isScript(step) && step.with.name;
  return !act.step || means(act) === means(before);
}

/** The moment in `until`. A day lasts until its end on the asking device. */
export function endOf(until: string): number {
  const isDay = /^\d{4}-\d{2}-\d{2}$/.test(until);
  return Date.parse(isDay ? `${until}T23:59:59.999` : until);
}
export const isOver = ({ until }: Values, now = Date.now()): boolean =>
  typeof until === "string" && endOf(until) < now;

/** An address of content has no `#` itself, but the name of a file behind it can. */
export function partOf(address: string): { place: string; part?: string } {
  const at = address.indexOf("#");
  return at < 0 ? { place: address } : { place: address.slice(0, at), part: address.slice(at + 1) };
}
