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

/** What was asked. Whoever wants to ask something else asks again. */
export interface Asked {
  by: string;
  choices?: string[];
  otherwise: string;
  step?: Step;
  /** The source `go-on` was there when it was asked, so nobody has to do anything after the answer. */
  goesOn?: boolean;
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

/** `device` is where it is asked. An agent there goes on, because the logins and the files of the work are there. */
export const newQuestion = (draft: Draft, device: string): Creation => ({
  run({ actor }) {
    const { title, text = "", until, next, choices, otherwise, step, about, from, goesOn } = draft;
    const asked: Asked = {
      by: actor,
      ...(choices?.length && { choices }),
      otherwise,
      ...(step && { step }),
      ...(goesOn && { goesOn }),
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

/** An address of content has no `#` itself, but the name of a file behind it can. */
export function partOf(address: string): { place: string; part?: string } {
  const at = address.indexOf("#");
  return at < 0 ? { place: address } : { place: address.slice(0, at), part: address.slice(at + 1) };
}
