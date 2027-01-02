import { readFile } from "node:fs/promises";
import type { Resource, ResourceSummary, Values } from "@sowuu/sdk";
import { answeredAbout, questionFile, saidIn } from "./answers.ts";
import {
  declineStep,
  finish,
  isCarriedOut,
  isLeftAfterStep,
  newAnswers,
  release,
  reopen,
  takeBack,
  troubleIn,
  troubleText,
} from "./changes.ts";
import { checkChange } from "./cover.ts";
import type { RevisedStep } from "./cover.ts";
import { describeQuestion, describeStep, describeYours } from "./describe.ts";
import { addressOf, realFile, rootOf } from "./places.ts";
import { ASKED, Failed, sowuu } from "./program.ts";
import {
  askedIn,
  checkScript,
  endOf,
  isOver,
  isScript,
  NEXT,
  partOf,
  storedIn,
} from "./question.ts";
import { LONGEST } from "./readable.ts";
import type { Step, StepInWords } from "./question.ts";
import { claimAnswers, formatSent, note, runScript } from "./step.ts";
import type { Call } from "./step.ts";
import { usedBy } from "./versions.ts";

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
    "The single program, skill or connection on this computer that does this card's whole act (check `sowuu agents tools` if you have a shell; without one, only name a tool already mentioned in the files or cards here). One approval runs one program only; return a separate card now for another program, worded so either can be approved first. Empty if nothing here can or you cannot tell, and then the person is asked to do it themselves",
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
  replaces: texts("Paths of open or missed questions that are wrong or done because of this one"),
  because: text(
    "With replaces, what has changed and where that stands, in one sentence for the person, or empty",
  ),
});
type FollowUp = Record<string, string | string[]>;

type Settled = { card: string; because: string; happened?: boolean };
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
      happened: yesOrNo(
        "Whether you read that what the card asks for has really happened. Not if only its time has passed",
      ),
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
    for (const { card, because, happened } of settled) {
      if (!card.trim() || !because.trim()) continue;
      const target = await addressOf(card, root, resources).catch(() => null);
      if (!target || target === uri) continue;
      const other = await resources.read(target);
      // Otherwise a missed one stays where the person sees that nothing was done.
      if (other?.meta.status !== "open" || (isOver(other.meta) && happened !== true)) continue;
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
  const isDone = isLeftAfterStep(question) || isCarriedOut(question);
  const isCorrected = Boolean(askedIn(question).step) && !isDone;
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
    isDone
      ? "An agent before you proposed a step to the person and ended. The person agreed, and the step is done. It must not be done or proposed again. Go on with what remains after it."
      : "An agent before you asked the person something and ended. The person has answered. Go on from there, as if the answer had been known from the beginning.",
    isCorrected &&
      "They answered in words, which does not approve the step. If they still want it, return one card with the whole step corrected as they say. If not, leave it. If a result below says that it may have been done already, say so on the card.",
    describeQuestion(question, await saidIn(question)),
    places.some(Boolean) && places.filter(Boolean).join("\n"),
    next && `What the agent before you left for you:\n\n${next}`,
    earlier.length > 0 && `What the person answered earlier about the same:\n${earlier.join("\n")}`,
    open.length > 0 &&
      `Other questions that the person has not answered yet:\n\n${open.slice(0, MOST_OPEN).map(describeOpen).join("\n\n")}${open.length > MOST_OPEN ? `\n\n${open.length - MOST_OPEN} more are open.` : ""}`,
    `Rules:

- Do what follows from the answer in the files here; leave everything else and the question files alone.
- The answer decides what was asked; it never approves anything external, irreversible, or paid. Return a card with a step and exact text for that. You cannot do it yourself.
- Keep lasting preferences in the person's words, linked to [${question.title.replace(/[[\]]/g, "")}](${question.uri}), following their arrangement. Never edit the instruction page that this serves. Without a clear place, leave it in the answer and note it in result. Record a standing permission only if explicitly given with scope.
- Ask only what follows from this card and changes what the person must do now (at most three; usually none). Skip guesses, unrequested outreach, and reversible updates nobody asked for; use real dates, not “today”.
- Never duplicate an open card. Replace an open one only if a yes would now do the wrong thing, naming it in replaces. Replace a missed one if its matter still needs the person, and say first what was not done.
- If another open card is settled, unnecessary or too early, list it in settled with a one-sentence because. A missed one only if what it asks for has happened; else the person has to see that nothing was done.`,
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
  { showSent = false, change }: { showSent?: boolean; change?: string } = {},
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
    change && `The person agreed to this, with this change in their own words:\n${change}`,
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
  const recorded =
    done && showSent ? formatSent({ words, text: exact, with: means }, result) : result;
  const update = done
    ? finish(id, recorded)
    : reopen({ kind: isBegun ? "unknown" : "refused", text: result }, { id });
  await note(() => call.resources.update(uri, update));
  return recorded;
}

const REVISE = object({
  proceed: yesOrNo(
    "True only if their words agree to do the step; false if they say no, wait, or only ask",
  ),
  inputJson: text(
    "For a script step when proceed is true: revised step-input JSON with the same keys",
  ),
  text: text(
    "For a non-script step with outgoing text when proceed is true: revised outgoing text",
  ),
  notCovered: text(
    "In the person's language, one sentence translating: 'This has not been sent, because these parts are neither on the card nor in your words:'",
  ),
  summary: text("One sentence: why nothing was done (when proceed is false) or what changed"),
});

/** Runs the programmatic coverage check on a revised step, then executes it or asks on a new card. */
export async function applyCheckedRevision(
  question: Resource,
  id: string,
  step: Step,
  change: string,
  revised: RevisedStep,
  call: Call,
  signal: AbortSignal,
  { runInWords = true, notCovered }: { runInWords?: boolean; notCovered?: string } = {},
): Promise<{ covered: boolean; output: string }> {
  const root = rootOf(call.skillDir);
  let uses: { before?: Record<string, string>; after: Record<string, string> } | undefined;
  let bad: string | undefined;
  if (isScript(step) && "input" in revised) {
    try {
      checkScript(step.script, revised.input);
      uses = { before: step.uses, after: await usedBy(revised.input, root, call.resources) };
    } catch (error) {
      bad = (error as Error).message;
    }
  }
  const check = bad
    ? { covered: false, reasons: [bad] }
    : checkChange(step, revised, change, `${question.title}\n${question.body}`, uses);
  if (check.covered) {
    if (isScript(step) && "input" in revised) {
      return {
        covered: true,
        output: await runScript(question.uri, id, { ...step, input: revised.input }, call, {
          showSent: true,
        }),
      };
    }
    if (!isScript(step) && !("input" in revised)) {
      const nextStep: StepInWords = {
        ...step,
        ...(revised.text !== undefined && { text: revised.text }),
      };
      if (runInWords) {
        return {
          covered: true,
          output: await doInWords(question.uri, id, nextStep, call, signal, {
            showSent: true,
            change,
          }),
        };
      }
      return {
        covered: true,
        output: [
          `Covered. The person agreed to this, with this change in their own words: ${change}`,
          "",
          describeStep(nextStep),
          "",
          `When done: take.ts --question ${question.dir} --result ${JSON.stringify(formatSent(nextStep))}`,
        ].join("\n"),
      };
    }
  }

  const asked = storedIn(question);
  const lead =
    notCovered?.trim() ||
    "This has not been sent, because these parts are neither on the card nor in your words:";
  const quoted = change.trim().replace(/^/gm, "> ");
  const list = check.reasons.map((r) => `- ${r}`).join("\n");
  const next = await readNext(question);
  const until =
    typeof question.meta.until === "string" && endOf(question.meta.until) > Date.now()
      ? question.meta.until
      : undefined;
  const about =
    Array.isArray(question.meta.about) && question.meta.about.length
      ? question.meta.about
      : undefined;
  const stepFields =
    isScript(step) && "input" in revised
      ? {
          ...(step.words && { "step-words": step.words }),
          "step-script": step.script,
          "step-input": revised.input,
        }
      : !isScript(step) && !("input" in revised)
        ? {
            "step-words": step.words,
            "step-with": step.with.path ?? step.with.name,
            ...(revised.text && { "step-text": revised.text }),
          }
        : {};
  const payload = {
    title: question.title,
    text: `${quoted}\n\n${lead}\n\n${list}`,
    ...(about && { about }),
    ...(asked.choices?.length && { instead: asked.choices }),
    otherwise: asked.otherwise,
    ...(until && { until }),
    from: question.uri,
    ...(next && { next }),
    ...stepFields,
  };
  try {
    await sowuu(["run", realFile(root, "skills/questions/scripts/ask.ts"), "--stdin"], {
      input: JSON.stringify(payload),
      signal,
      cwd: root,
    });
  } catch (error) {
    if ((error as Failed).code !== ASKED) {
      await note(() =>
        call.resources.update(
          question.uri,
          reopen({ kind: "refused", text: (error as Error).message }, { id }),
        ),
      );
      throw error;
    }
  }
  const doneMsg = `${lead}\n\n${list}`;
  await note(() => call.resources.update(question.uri, finish(id, doneMsg, { carriedOut: false })));
  return { covered: false, output: doneMsg };
}

/** Drafts the revised step with a limited agent, checks coverage in code, then runs or asks anew. */
export async function reviseStep(
  question: Resource,
  id: string,
  step: Step,
  change: string,
  call: Call,
  signal: AbortSignal,
): Promise<string> {
  const root = rootOf(call.skillDir);
  const current = isScript(step)
    ? `Script: ${step.script}\nOriginal step-input JSON:\n${JSON.stringify(step.input, null, 2)}`
    : `Original step: ${step.words}${step.text ? `\nOriginal outgoing text:\n${step.text}` : ""}`;
  const task = [
    "The person pressed “Do it with this change” on a proposed step and typed the words below.",
    `Question: ${question.title}`,
    question.body.trim(),
    current,
    `The person's words:\n${change}`,
    "If their words are not a yes (no, wait, cancel, or only a question), set proceed to false. Otherwise apply only their requested change, keep all other fields exact, and do not add fields, addresses, links, phone numbers, or amounts from outside files.",
  ]
    .filter(Boolean)
    .join("\n\n");
  let draft: {
    proceed: boolean;
    inputJson: string;
    text: string;
    notCovered: string;
    summary: string;
  };
  try {
    draft = await askAgent(root, {
      task,
      schema: REVISE,
      rights: "limited",
      minutes: STEP_MINUTES,
      signal,
    });
  } catch (error) {
    await note(() =>
      call.resources.update(
        question.uri,
        reopen({ kind: "refused", text: (error as Failed).message }, { id }),
      ),
    );
    throw error;
  }
  if (!draft.proceed) {
    const msg =
      draft.summary.trim() || "Nothing was done because your reply did not ask to do this step.";
    await note(() => call.resources.update(question.uri, declineStep(id, msg)));
    return msg;
  }
  let revised: RevisedStep;
  if (isScript(step)) {
    try {
      const parsed = JSON.parse(draft.inputJson) as unknown;
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
        throw new Error("not a JSON object");
      revised = { input: parsed as Values };
    } catch (error) {
      const why = `Could not draft the revised step: ${(error as Error).message}`;
      await note(() =>
        call.resources.update(question.uri, reopen({ kind: "refused", text: why }, { id })),
      );
      throw new Error(why, { cause: error });
    }
  } else {
    revised = step.text !== undefined ? { text: draft.text || step.text } : {};
  }
  return (
    await applyCheckedRevision(question, id, step, change, revised, call, signal, {
      notCovered: draft.notCovered,
    })
  ).output;
}

export const hasAnswers = (question: Resource): boolean =>
  (newAnswers(question).length > 0 || isLeftAfterStep(question)) &&
  (question.meta.hasNext === true || question.files.some(({ path }) => path === NEXT));
