import { readFile } from "node:fs/promises";
import type { Resource, ResourceSummary } from "@sowuu/sdk";
import { answeredAbout, questionFile, saidIn } from "./answers.ts";
import {
  finish,
  isLeftAfterStep,
  newAnswers,
  release,
  reopen,
  takeBack,
  troubleIn,
  troubleText,
} from "./changes.ts";
import { describeQuestion, describeStep, describeYours } from "./describe.ts";
import { addressOf, realFile, rootOf } from "./places.ts";
import { ASKED, Failed, sowuu } from "./program.ts";
import { askedIn, endOf, isOver, NEXT, partOf } from "./question.ts";
import { LONGEST } from "./readable.ts";
import type { StepInWords } from "./question.ts";
import { claimAnswers, note } from "./step.ts";
import type { Call } from "./step.ts";

/** With `limited` it changes files in the context directory, and reaches nobody. */
type Rights = "limited" | "full";

interface Job {
  task: string;
  schema: object;
  rights: Rights;
  minutes: number;
  signal: AbortSignal;
}

/** Checks that an agent can start on this device before anything is begun. */
async function checkAgent(root: string, rights: Rights, signal: AbortSignal): Promise<void> {
  const script = realFile(root, "skills/agent-providers/scripts/run.ts");
  await sowuu(["run", script, "--rights", rights, "--check"], { signal });
}

/** Gives a task to the agent of the person. Another way to start one only has to replace this. */
async function askAgent<T>(root: string, job: Job): Promise<T> {
  const { task, schema, rights, minutes, signal } = job;
  const script = realFile(root, "skills/agent-providers/scripts/run.ts");
  const input = JSON.stringify({ task, rights, minutes, schema: JSON.stringify(schema) });
  return JSON.parse(await sowuu(["run", "--input-json", script], { input, signal })) as T;
}

const text = (description: string) => ({ type: "string", description });
const yesOrNo = (description: string) => ({ type: "boolean", description });
const texts = (description: string) => ({
  type: "array",
  items: { type: "string" },
  description,
});
const object = (properties: Record<string, object>) => ({
  type: "object",
  properties,
  // Codex takes no other form.
  required: Object.keys(properties),
  additionalProperties: false,
});

/** The names are the options of `ask.ts`. What is not needed is empty. */
const QUESTION = object({
  title: text(
    `The question in one sentence, for somebody who has not seen your work. At most ${LONGEST.title} characters`,
  ),
  text: text("What one has to know to answer it"),
  about: texts("Paths of what it is about"),
  otherwise: text(
    `What happens if nobody answers, in one sentence of at most ${LONGEST.otherwise} characters`,
  ),
  until: text("When an answer is of no use any more, such as 2027-01-31T18:00, or empty"),
  "step-words": text("The act, such as “Mail to Jo”, or empty"),
  "step-with": text(
    "What does it: a program, skill or connection on this computer, as the page about this computer names it. Empty if nothing here can, and then the person is asked to do it themselves",
  ),
  "step-text": text("Without step-script, the exact text that leaves then, or empty"),
  "step-script": text("Path of the script of a skill that does it, or empty"),
  "step-input": text(
    "All options of that script as JSON, with the exact text that leaves, or empty",
  ),
  // After the step, because a model that has not written it yet offers "Yes, send it" here.
  instead: texts(
    `Up to four short answers (at most ${LONGEST.choice} characters each). When step-words or step-script is set, leave empty or list ONLY alternatives that do NOT do the step; NEVER include “Yes”, “Order it”, “Send it”, or any approval — Sowuu already adds the approval button`,
  ),
  next: text("For the agent after you: what this is part of, what was tried, what remains"),
  replaces: texts("Paths of open questions that are wrong or done because of this one"),
  because: text(
    "With replaces, what has changed and where that stands, in one sentence for the person, or empty",
  ),
});
type FollowUp = Record<string, string | string[]>;

type Settled = { card: string; because: string };
const RESULT = object({
  result: text(
    "What you did and what the person has to know now, in one or two sentences in their language. They have not seen your work. A program shows your questions beside it, so do not promise any here",
  ),
  questions: { type: "array", items: QUESTION },
  settled: {
    type: "array",
    items: object({
      card: text("Path of another open or missed question that nobody has to answer any more"),
      because: text("What settled it and where that stands, in one sentence for the person"),
    }),
  },
});

const MINUTES = 20;
const MISSED_WINDOW = 7 * 24 * 3600_000;
const isRecentMissed = (meta: ResourceSummary["meta"], now: number) =>
  typeof meta.until === "string" && isOver(meta, now) && endOf(meta.until) >= now - MISSED_WINDOW;

/** Gives the answers of a question to a fresh agent, and notes what came of it. */
export async function goOn(question: Resource, call: Call, signal: AbortSignal): Promise<string> {
  const { resources, skillDir } = call;
  const { uri } = question;
  const root = rootOf(skillDir);
  const id = await claimAnswers(question, call, true);
  try {
    const task = await taskFrom(question, call);
    const job = { schema: RESULT, rights: "limited", minutes: MINUTES, signal } as const;
    let {
      result,
      questions,
      settled = [],
    } = await askAgent<{ result: string; questions: FollowUp[]; settled?: Settled[] }>(root, {
      ...job,
      task,
    });
    for (const { card, because } of settled) {
      if (!card.trim() || !because.trim()) continue;
      const target = await addressOf(card, root, resources).catch(() => null);
      if (!target || target === uri) continue;
      if ((await resources.read(target))?.meta.status !== "open") continue;
      await resources.update(target, takeBack(because.trim())).catch(() => {});
    }
    let refused = await fileAll(questions, question, root, signal);
    if (refused.length > 0) {
      // It keeps no session, so it has to hear everything again.
      const again = [
        task,
        "You have done this already, and nothing of it has to be done again. Your result was:",
        result,
        "These of your questions were refused. Correct them, and return only these, with the same result:",
        ...refused.map(({ why, draft }) => `${JSON.stringify(draft)}\nRefused: ${why}`),
      ].join("\n\n");
      const before = refused;
      ({ questions } = await askAgent<{ questions: FollowUp[] }>(root, { ...job, task: again }));
      refused = await fileAll(questions, question, root, signal);
      // Whoever gave up on one has to say so, and some only leave it out.
      if (questions.length < before.length) refused = before;
    }
    const open = refused.map(
      ({ draft, why }) => `Still open, and could not be asked: ${draft.title as string}\n\n${why}`,
    );
    result = [result.trim(), ...open].join("\n\n");
    await note(() => resources.update(uri, finish(id, result, { blocked: open.length > 0 })));
    return result;
  } catch (error) {
    await note(() => resources.update(uri, release(id)));
    throw error;
  }
}

/** Asks what the agent wants to know. Returns what nobody could have answered. */
async function fileAll(
  questions: FollowUp[],
  before: Resource,
  root: string,
  signal: AbortSignal,
): Promise<{ draft: FollowUp; why: string }[]> {
  const script = realFile(root, "skills/questions/scripts/ask.ts");
  const refused: { draft: FollowUp; why: string }[] = [];
  const remaining = await readNext(before);
  for (const draft of questions) {
    const next = draft.next || remaining;
    const input = JSON.stringify({ ...draft, next, from: before.uri });
    try {
      // The agent works there, so its paths begin there.
      await sowuu(["run", script, "--stdin"], { input, signal, cwd: root });
    } catch (error) {
      const { code, message: why } = error as Failed;
      // Of an attempt that ended in the middle.
      if (code === ASKED) continue;
      console.error(`Could not ask “${draft.title as string}”: ${why}`);
      refused.push({ draft, why });
    }
  }
  return refused;
}

async function readNext(question: Resource): Promise<string> {
  if (!question.files.some(({ path }) => path === NEXT)) return "";
  return (await questionFile(question, NEXT)).trim();
}

async function taskFrom(question: Resource, { resources, skillDir }: Call): Promise<string> {
  const { about = [], from } = question.meta;
  const named = [...(Array.isArray(about) ? about : []), from].filter((a) => typeof a === "string");
  const places = await Promise.all(
    named.map(async (address) => {
      const { place, part: file } = partOf(address);
      const found = await resources.read(place);
      const what = address === from ? "This serves" : "This is about";
      return found && `- ${what} “${found.title}”: ${found.dir}/${file ?? "index.md"}`;
    }),
  );
  const next = await readNext(question);
  const all = await resources.list("question");
  const others = all.filter(({ uri }) => uri !== question.uri);
  const now = Date.now();
  const open = others.filter(
    ({ meta }) => meta.status === "open" && (!isOver(meta, now) || isRecentMissed(meta, now)),
  );
  const earlier = await answeredAbout(
    named.filter((address) => address !== from),
    others,
    resources,
  );
  // A limited agent returns questions as data. The command below the guidance is for interactive use.
  const guide = await readFile(realFile(skillDir, "asking.md"), "utf8");
  const howToAsk = /^# How to ask\r?\n([\s\S]*?)(?=^## The command\s*$)/m.exec(guide)?.[1]?.trim();
  if (!howToAsk) throw new Error("Missing instructions for follow-up questions in asking.md");
  return [
    isLeftAfterStep(question)
      ? "An agent before you proposed a step to the person and ended. The person agreed, and the step is done. It must not be done or proposed again. Go on with what remains after it."
      : "An agent before you asked the person something and ended. The person has answered. Go on from there, as if the answer had been known from the beginning.",
    describeQuestion(question, await saidIn(question)),
    places.some(Boolean) && places.filter(Boolean).join("\n"),
    next && `What the agent before you left for you:\n\n${next}`,
    earlier.length > 0 && `What the person answered earlier about the same:\n${earlier.join("\n")}`,
    open.length > 0 &&
      `Other questions that the person has not answered yet:\n\n${open.slice(0, MOST_OPEN).map(describeOpen).join("\n\n")}${open.length > MOST_OPEN ? `\n\n${open.length - MOST_OPEN} more are open.` : ""}`,
    `Rules:

- Do what follows from the answer in the files of the present directory. Leave everything else as it is. The files of the questions are not for you: what you return is stored by a program.
- The answer decides what was asked. It is no permission for anything that reaches others, cannot be undone, or costs money, even if it sounds like one. Return a question with a step for that, with the exact text. You cannot do it yourself.
- Keep lasting preferences in the person's words, linked to [${question.title.replace(/[[\]]/g, "")}](${question.uri}). Follow their existing arrangement. Never edit the wish that this serves: an agent may follow its exact words, and it gets this answer anyway. If there is no established place for a broader preference, leave it in the answer and mention it in your result. Record a standing permission only if the person explicitly gave it for the future and defined its scope.
- Ask only what nobody but the person can decide, at most three things. Usually nothing is left to ask.
- Do not ask again what is open already, also not in better words. Only if a yes to an open question would now do the wrong thing, ask the right one and name the old one in replaces.
- If the answer settles another open or missed question, or a missed one only had a good moment, list it in settled with a one-sentence because. If missing a deadline did harm and needs the person now, ask what to do now and name the old one in replaces.`,
    `How to ask:\n${howToAsk}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

const DONE = object({
  done: yesOrNo("Whether it was done, completely and exactly as written"),
  begun: yesOrNo("Whether any part of it was done"),
  result: text(
    "What happened, in one sentence for the person. If it was not done, what is missing",
  ),
});

const STEP_MINUTES = 10;

/** They only have to be recognized, and the task has to stay short. */
const MOST_OPEN = 20;
const LONGEST_OPEN = 600;
const describeOpen = (question: ResourceSummary): string => {
  const { step, yours } = askedIn(question);
  const trouble = troubleIn(question);
  const act = step ? describeStep(step) : yours && describeYours(yours);
  const more = [trouble && troubleText(trouble), act].filter(Boolean).join("\n");
  const part = more.length > LONGEST_OPEN ? `${more.slice(0, LONGEST_OPEN).trimEnd()} …` : more;
  const lines = [question.dir, ...part.split("\n")].map((line) => line && `  ${line}`);
  return [`- ${question.title}${isOver(question.meta) ? " (missed)" : ""}`, ...lines]
    .join("\n")
    .trimEnd();
};

/** Lets an agent with all rights do what the person agreed to. */
export async function doInWords(
  uri: string,
  id: string,
  { words, text: exact, with: means }: StepInWords,
  call: Call,
  signal: AbortSignal,
): Promise<string> {
  const root = rootOf(call.skillDir);
  try {
    await checkAgent(root, "full", signal);
  } catch (error) {
    const why = (error as Failed).message;
    await note(() => call.resources.update(uri, reopen({ kind: "refused", text: why }, { id })));
    throw error;
  }
  const task = [
    "The person has seen the following step and agreed to it. Do it once, exactly as it is written, and nothing else.",
    `The step: ${words}`,
    `Do it with ${means.name}${means.path ? ` (${means.path})` : ""}, and with nothing else.`,
    exact &&
      `Use the decoded value of this JSON string as the exact outgoing text, including its line breaks. ${exact.endsWith("\n") ? "It ends with a newline." : "It has no final newline. For standard input, use printf '%s' or its equivalent."}\n${JSON.stringify(exact)}`,
    "If this is not possible with what you find on this device, for example because no program for it is there or nobody is logged in, do not look for another way. Do nothing, and say what is missing.",
  ];
  let said: { done: boolean; begun: boolean; result: string };
  try {
    said = await askAgent(root, {
      task: task.filter(Boolean).join("\n\n"),
      schema: DONE,
      rights: "full",
      minutes: STEP_MINUTES,
      signal,
    });
  } catch (error) {
    const why = (error as Failed).message;
    await note(() => call.resources.update(uri, reopen({ kind: "unknown", text: why }, { id })));
    throw error;
  }
  const { done, begun: isBegun, result } = said;
  const change = done
    ? finish(id, result)
    : reopen({ kind: isBegun ? "unknown" : "refused", text: result }, { id });
  await note(() => call.resources.update(uri, change));
  return result;
}

export const hasAnswers = (question: Resource): boolean =>
  (newAnswers(question).length > 0 || isLeftAfterStep(question)) &&
  question.files.some(({ path }) => path === NEXT);
