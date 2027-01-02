// What can happen to a question. The buttons of the app and the scripts of the skill share these rules.
import { localIso } from "@sowuu/sdk";
import type { Action, Json, Resource, Values } from "@sowuu/sdk";
import { ANSWER, writeAnswer } from "./answer.ts";
import { askedIn, isOver, NEXT, storedIn } from "./question.ts";
import type { Step } from "./question.ts";

/** What the person agreed to. */
export interface Agreed {
  /** The revision the person saw. Restoring an agreement gives it a different parent. */
  base: string;
  time: string;
  /** Their words, when an agent passes them on. */
  said?: string;
  /** Changes the person asked for when pressing “Do it with this change”. */
  change?: string;
}

/** Somebody has begun. */
export interface Working {
  id: string;
  kind: "answer" | "step";
  by: string;
  device: string;
  /** The process that does it, if one waits for the end. */
  pid?: number;
  time: string;
  /** All that were there, so that later ones are seen to be new. */
  answers: string[];
}

export type ChangedWhat = "script" | "page" | "file";

/** Why an agreed step waits for the person again. */
export interface Trouble {
  /**
   * `unknown`: it was begun, and nobody knows how far it got. `refused`: it was not begun, and `text` says
   * what is missing. `changed`: something differs from what was shown. `edited`: the last change came from a
   * file and not from a person who agreed.
   */
  kind: "unknown" | "refused" | "changed" | "edited";
  /** Which part changed when `kind` is `changed`. */
  what?: ChangedWhat;
  text?: string;
}

/** For agents. People read it in the viewer, in their language. */
const TROUBLES: Record<Trouble["kind"], string> = {
  unknown: "The step was begun, and nobody knows whether it was done.",
  refused: "The step was agreed to, and not done.",
  changed: "The step was agreed to, and not done, because something differs from what was shown.",
  edited: "The step was not done, because the file of the question was edited.",
};

const CHANGED_WHAT: Record<ChangedWhat, string> = {
  script: "Not done, because the program that does this was updated. What it sends is the same.",
  page: "Not done, because a page it names changed after you agreed.",
  file: "Not done, because a file it uses changed after you agreed.",
};

/** The result kept alongside a warning, so that the next agent sees it too. */
export const troubleText = (trouble: Trouble) => {
  const base =
    trouble.kind === "changed" && trouble.what
      ? CHANGED_WHAT[trouble.what]
      : TROUBLES[trouble.kind];
  return base + (trouble.text ? ` ${trouble.text}` : "");
};

/** Whoever works longer than this is gone. */
export const LONGEST = 30 * 60_000;
const workingUntil = () => localIso(Date.now() + LONGEST);

const json = (value: unknown) => value as Json;
export const agreedIn = ({ meta }: Pick<Resource, "meta">) =>
  meta.agreed as unknown as Agreed | undefined;
export const workingIn = ({ meta }: Pick<Resource, "meta">) =>
  meta.working as unknown as Working | undefined;
export const troubleIn = ({ meta }: Pick<Resource, "meta">) =>
  meta.trouble as unknown as Trouble | undefined;

export const answerFiles = ({ files }: Pick<Resource, "files">): string[] =>
  files.map(({ path }) => path).filter((path) => ANSWER.test(path));
/** Answers that nobody has acted on. They count whatever `status` says, because two devices can have set that. */
export function newAnswers(question: Pick<Resource, "files" | "meta">): string[] {
  const { answers = [] } = (question.meta.handled ?? {}) as { answers?: string[] };
  return answerFiles(question).filter((file) => !answers.includes(file));
}

/** A step is done, and what the one who asked left for afterwards is still to do. */
export const isLeftAfterStep = ({ meta }: Pick<Resource, "meta">): boolean =>
  (meta.handled as { step?: string } | undefined)?.step === "new";

/** The step was agreed to, and is over. What the person says afterwards does not take back what happened. */
export const isCarriedOut = ({ meta }: Pick<Resource, "meta">): boolean =>
  meta.consent === "given" && meta.status !== "agreed";

/** Whether the one who asked left something for an agent that goes on. */
const hasNext = (files: Resource["files"]): boolean => files.some(({ path }) => path === NEXT);

const answerInput = { text: { type: "text", label: "Your answer", required: true } } as const;

/** Any sentence. It never counts as an agreement, and takes one back. */
export const answer = {
  input: answerInput,
  exclusive: true,
  run({ resource, input: { text }, actor }) {
    const { meta } = resource;
    if (meta.status === "open" && isOver(meta))
      throw new Error("It is too late for this. Nothing was done");
    if (meta.status === "withdrawn") {
      throw new Error("Nobody asks this any more, so nobody would read the answer");
    }
    const { file, content } = writeAnswer(text as string, actor);
    const files = { [file]: content };
    if (meta.status === "doing") {
      return {
        files,
        message: "It has begun already. Your answer is kept, and looked at afterwards",
      };
    }
    const asked = askedIn(resource);
    const wasDone = isCarriedOut(resource);
    // Own words instead of a yes correct the step or ask for something else, and somebody has to do that. A choice
    // is an end that the one who asked had foreseen.
    const isCorrected =
      Boolean(asked?.step) && !wasDone && !asked?.choices?.includes((text as string).trim());
    const isLeft = isCorrected || hasNext(resource.files);
    return {
      files,
      set: {
        status: isLeft ? "answered" : "done",
        hasNext: isLeft ? true : null,
        until: null,
        ...(!wasDone && { consent: "", agreed: null }),
        workingUntil: null,
        trouble: null,
      },
      message: "Answered",
    };
  },
} as const satisfies Action;

/**
 * Consent to exactly the step that is shown, once. A click brings the version that was on the screen, and a script the
 * version that it printed. Without either, nobody knows what the person saw.
 */
export const agree = {
  when: { status: ["open"], consent: ["asked"] },
  input: {
    shown: { type: "string" },
    said: { type: "text" },
    change: { type: "text" },
  },
  exclusive: true,
  run({ resource, input: { shown, said, change }, seen, actor }) {
    if (!askedIn(resource)?.step) {
      throw new Error("There is nothing to agree to. Answer in words");
    }
    if ((seen ?? shown) !== resource.revision) {
      throw new Error("The question has changed since it was shown. Look at it again");
    }
    const words = typeof said === "string" && said.trim() ? said.trim() : undefined;
    const delta = typeof change === "string" && change.trim() ? change.trim() : undefined;
    if (seen === undefined && !words && !delta) {
      throw new Error("Pass the person's own words of consent with --said");
    }
    if (isOver(resource.meta)) {
      throw new Error("It is too late for this. Nothing was done");
    }
    const agreed: Agreed = {
      base: resource.revision,
      time: localIso(),
      ...(words && { said: words }),
      ...(delta && { change: delta }),
    };
    const answerFile = delta ? writeAnswer(delta, actor) : undefined;
    return {
      ...(answerFile && { files: { [answerFile.file]: answerFile.content } }),
      set: { status: "agreed", consent: "given", agreed: json(agreed), trouble: null },
      message: "Agreed",
    };
  },
} as const satisfies Action;

/** What came of it, beside the answers and in the same form. */
const resultFile = (text: string, actor: string): Record<string, string> => {
  const { file, content } = writeAnswer(text, actor);
  return { [file.replace("answers/", "results/")]: content };
};

const WITHDRAWN = {
  status: "withdrawn",
  consent: "",
  agreed: null,
  workingUntil: null,
  trouble: null,
} as const;

/** Nobody has to answer any more. */
export const withdraw: Action = {
  when: { status: ["open", "answered", "agreed", "blocked"] },
  exclusive: true,
  run: () => ({ set: WITHDRAWN, message: "No longer asked" }),
};

/**
 * An agent takes back what still waits for the person, and never what they have decided. What a mail says can lead it
 * to that, so the reason stays with the question, where the person finds it and can bring the question back.
 */
export const takeBack = (because: string): Action => ({
  when: { status: ["open", "blocked"] },
  exclusive: true,
  run({ actor }) {
    if (!because.trim()) throw new Error("--because has to say why nobody has to answer any more");
    return { set: WITHDRAWN, files: resultFile(because, actor), message: "No longer asked" };
  },
});

/** Marks that what should do the step is not there, or that it is back. The step itself stays as it was asked. */
export const setMissing = (missing: string | null): Action => ({
  when: { status: ["open"] },
  exclusive: true,
  run: () => ({ set: { missing } }),
});

type Who = Pick<Working, "id" | "device" | "pid">;

/** Takes the answers, so that nobody else goes on from them. */
export const takeAnswers = (who: Who, checked: string): Action => ({
  exclusive: true,
  run({ resource, actor }) {
    const { meta } = resource;
    refuseBusy(resource);
    if (resource.revision !== checked) throw new Error("It changed a moment ago. Try again");
    if (meta.status === "withdrawn") throw new Error("Nobody asks this any more");
    if (newAnswers(resource).length === 0 && !isLeftAfterStep(resource)) {
      throw new Error(
        meta.status === "open"
          ? "Nobody has answered yet"
          : `There is no new answer. It is ${meta.status as string}`,
      );
    }
    return {
      set: {
        status: "doing",
        working: json(workOf("answer", who, actor, answerFiles(resource))),
        workingUntil: workingUntil(),
      },
    };
  },
});

/** Why an agreed step is not begun, and the question is open again. */
export class NotAgreed extends Error {
  readonly trouble: Trouble;
  constructor(trouble: Trouble) {
    super(trouble.text ?? trouble.kind);
    this.trouble = trouble;
  }
}

/**
 * Marks an agreed step as begun. `checked` is the version that the person made when they agreed, since this cannot see
 * who wrote the newest one.
 */
export const beginStep = (who: Who, checked: string): Action => ({
  exclusive: true,
  run({ resource, actor }) {
    refuseBusy(resource);
    if (resource.meta.status !== "agreed") throw new Error("Nobody has agreed to this");
    if (resource.revision !== checked) throw new Error("It changed a moment ago. Try again");
    if (isOver(resource.meta)) throw new NotAgreed({ kind: "refused", text: "It was too late." });
    return {
      set: {
        status: "doing",
        working: json(workOf("step", who, actor, answerFiles(resource))),
        workingUntil: workingUntil(),
      },
    };
  },
});

const workOf = (kind: Working["kind"], who: Who, by: string, answers: string[]): Working => ({
  ...who,
  kind,
  by,
  time: localIso(),
  answers,
});

function refuseBusy({ meta }: Pick<Resource, "meta">): void {
  const working = workingIn({ meta });
  if (meta.status !== "doing" || !working) return;
  throw new Error(`${working.by} on ${working.device} is at it since ${working.time}`);
}

const mine = (meta: Values, id: string): Working => {
  const working = workingIn({ meta });
  if (meta.status !== "doing" || working?.id !== id) throw new Error("Somebody else has it by now");
  return working;
};

/** What came of it. Answers that came meanwhile are still new, and after a step, what remains is next. */
export const finish = (
  id: string,
  result: string,
  { blocked = false, carriedOut = true } = {},
): Action => ({
  exclusive: true,
  run({ resource: { meta, files }, actor }) {
    const { answers, kind } = mine(meta, id);
    const isAnswered = newAnswers({ files, meta: { handled: { answers } } }).length > 0;
    const afterStep = carriedOut && kind === "step" && hasNext(files);
    // Words that came meanwhile are read, as they were told, even if nothing was left to do before.
    const isLeft = (isAnswered && (kind === "step" || meta.hasNext === true)) || hasNext(files);
    // If a follow-up could not be asked, keep the result in view without repeating the work.
    const more = afterStep || (isAnswered && isLeft);
    return {
      set: {
        status: more ? "answered" : blocked ? "blocked" : "done",
        ...(isLeft && { hasNext: true }),
        until: null,
        consent: carriedOut && meta.consent === "given" ? "given" : "",
        working: null,
        workingUntil: null,
        trouble: null,
        handled: { answers, ...(afterStep && { step: "new" }) },
      },
      files: resultFile(result, actor),
      message: blocked ? "A follow-up question could not be saved." : "Done",
    };
  },
});

/** When “Do it with this change” was pressed with words that are not a yes: clear consent and treat as a plain answer. */
export const declineStep = (id: string, result: string): Action => ({
  exclusive: true,
  run({ resource: { meta }, actor }) {
    if (mine(meta, id).kind !== "step") throw new Error("Only a step can be declined");
    return {
      set: {
        status: "answered",
        hasNext: true,
        until: null,
        consent: "",
        agreed: null,
        working: null,
        workingUntil: null,
        trouble: null,
      },
      files: resultFile(result, actor),
      message: "Answered",
    };
  },
});

/** Gives it back as if nobody had begun. Never for a step that may have begun. */
export const release = (id: string): Action => ({
  exclusive: true,
  run({ resource: { meta } }) {
    if (mine(meta, id).kind !== "answer") throw new Error("A step cannot be released");
    return { set: { status: "answered", working: null, workingUntil: null } };
  },
});

/** Only the person can say how it goes on. `step` replaces one whose script is another version now. */
export const reopen = (
  trouble: Trouble,
  { id, step }: { id?: string; step?: Step } = {},
): Action => ({
  exclusive: true,
  run({ resource, actor }) {
    const { meta } = resource;
    if (id) mine(meta, id);
    else if (meta.status !== "agreed") throw new Error("Nobody has agreed to this");
    const answers = workingIn(resource)?.answers ?? answerFiles(resource);
    const isAnswered =
      newAnswers({ files: resource.files, meta: { handled: { answers } } }).length > 0;
    const isLeft = hasNext(resource.files);
    const more = isAnswered && isLeft;
    return {
      set: {
        status: more ? "answered" : "open",
        ...(more && { until: null }),
        ...(isLeft && { hasNext: true }),
        consent: "asked",
        agreed: null,
        working: null,
        workingUntil: null,
        ...(step && { asked: json({ ...storedIn(resource), step }) }),
        trouble: json(trouble),
      },
      // An answer removes the trouble, and whoever goes on from it has to know.
      files: resultFile(troubleText(trouble), actor),
    };
  },
});

/** Whoever worked on it is gone. `isAlive` knows that on the same device. */
export function isGone(
  working: Working,
  isAlive: (pid: number) => boolean,
  device: string,
): boolean {
  if (Date.now() - Date.parse(working.time) > LONGEST) return true;
  return working.device === device && working.pid !== undefined && !isAlive(working.pid);
}
