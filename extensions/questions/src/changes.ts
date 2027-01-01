// What can happen to a question. The buttons of the app and the scripts of the skill share these rules.
import type { Action, Json, Resource, Values } from "@sowuu/sdk";
import { ANSWER, writeAnswer } from "./answer.ts";
import { askedIn, codeOf, isOver, NEXT } from "./question.ts";
import type { Asked, Step } from "./question.ts";

/** What the person agreed to. */
export interface Agreed {
  /** The revision the person saw. Restoring an agreement gives it a different parent. */
  base: string;
  /** A copy, because the question is a file that anybody can edit. */
  step: Step;
  code: string;
  by: string;
  time: string;
  /** Their words, when an agent passes them on. */
  said?: string;
  /** Answers that were there. A later one takes the agreement back. */
  answers: string[];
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

/** Why an agreed step waits for the person again. */
export interface Trouble {
  /**
   * `unknown`: it was begun, and nobody knows how far it got. `refused`: it was not begun, and `text` says
   * what is missing. `changed`: something differs from what was shown. `edited`: the last change came from a
   * file and not from a person who agreed.
   */
  kind: "unknown" | "refused" | "changed" | "edited";
  text?: string;
}

/** For agents. People read it in the viewer, in their language. */
const TROUBLES: Record<Trouble["kind"], string> = {
  unknown: "The step was begun, and nobody knows whether it was done.",
  refused: "The step was agreed to, and not done.",
  changed: "The step was agreed to, and not done, because something differs from what was shown.",
  edited: "The step was not done, because the file of the question was edited.",
};

/** Whoever works longer than this is gone. */
export const LONGEST = 30 * 60_000;

type Question = Pick<Resource, "title" | "body" | "meta" | "files" | "revision">;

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

const codeNow = (question: Question): Promise<string> => {
  const { title, body: text, meta } = question;
  return codeOf({ title, text, until: meta.until, asked: askedIn(question) });
};

/** What the person sees is what was asked. */
async function checkShown(question: Question): Promise<Asked> {
  const asked = askedIn(question) as Asked | undefined;
  if (!asked?.step) throw new Error("There is nothing to agree to. Answer in words");
  if ((await codeNow(question)) !== asked.code) {
    throw new Error(
      "The question was changed after it was asked, so nobody can agree to it any more. Answer in words, or let it be asked again",
    );
  }
  return asked;
}

const answerInput = { text: { type: "text", label: "Your answer", required: true } } as const;

/** Any sentence. It never counts as an agreement, and takes one back. */
export const answer = {
  input: answerInput,
  exclusive: true,
  run({ resource: { meta }, input: { text }, actor }) {
    if (meta.status === "open" && isOver(meta))
      throw new Error("It is too late for this. Nothing was done");
    if (meta.status === "withdrawn" || meta.status === "missed") {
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
    return {
      files,
      set: { status: "answered", consent: "", agreed: null, trouble: null },
      message: "Answered",
    };
  },
} as const satisfies Action;

/**
 * Consent to exactly the step that is shown, once. A click brings the version that was on the screen, and a script the
 * code of what it printed. Without either, nobody knows what the person saw.
 */
export const agree = {
  when: { status: ["open"], consent: ["asked"] },
  input: {
    shown: { type: "string", label: "Code of what was shown" },
    said: { type: "text", label: "The words of the person" },
  },
  exclusive: true,
  async run({ resource, input: { shown, said }, actor, seen }) {
    const { step, code } = await checkShown(resource);
    if ((seen ?? shown) !== resource.revision) {
      throw new Error("The question has changed since it was shown. Look at it again");
    }
    if (seen === undefined && !(typeof said === "string" && said.trim())) {
      throw new Error("Pass the person's own words of consent with --said");
    }
    if (isOver(resource.meta)) {
      throw new Error("It is too late for this. Nothing was done");
    }
    const agreed: Agreed = {
      base: resource.revision,
      step: step as Step,
      code,
      by: actor,
      time: new Date().toISOString(),
      ...(typeof said === "string" && { said }),
      answers: answerFiles(resource),
    };
    return {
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

/** Nobody has to answer any more. */
export const withdraw: Action = {
  when: { status: ["open", "answered", "agreed"] },
  exclusive: true,
  run: ({ resource: { meta } }) => ({
    set: {
      status: meta.status === "open" && isOver(meta) ? "missed" : "withdrawn",
      consent: "",
      agreed: null,
      trouble: null,
    },
    message: "No longer asked",
  }),
};

type Who = Pick<Working, "id" | "device" | "pid">;

/** Takes the answers, so that nobody else goes on from them. */
export const takeAnswers = (who: Who, checked: string): Action => ({
  exclusive: true,
  run({ resource, actor }) {
    const { meta } = resource;
    refuseBusy(resource);
    if (resource.revision !== checked) throw new Error("It changed a moment ago. Try again");
    if (meta.status === "withdrawn" || meta.status === "missed")
      throw new Error("Nobody asks this any more");
    if (newAnswers(resource).length === 0 && !isLeftAfterStep(resource)) {
      throw new Error(
        meta.status === "open"
          ? "Nobody has answered yet"
          : `There is no new answer. It is ${meta.status as string}`,
      );
    }
    return {
      set: { status: "doing", working: json(workOf("answer", who, actor, answerFiles(resource))) },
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
 * Marks an agreed step as begun. `checked` is the version whose author is known, since this cannot see who wrote
 * the newest one.
 */
export const beginStep = (who: Who, checked: string): Action => ({
  exclusive: true,
  async run({ resource, actor }) {
    refuseBusy(resource);
    const agreed = agreedIn(resource);
    if (resource.meta.status !== "agreed" || !agreed) throw new Error("Nobody has agreed to this");
    if (resource.revision !== checked) throw new Error("It changed a moment ago. Try again");
    if (answerFiles(resource).some((file) => !agreed.answers.includes(file))) {
      throw new Error("There is an answer after the agreement, so it is not done");
    }
    const asked = askedIn(resource);
    const { title, body: text, meta } = resource;
    const now = await codeNow(resource);
    const then = await codeOf({
      title,
      text,
      until: meta.until,
      asked: { ...asked, step: agreed.step },
    });
    if (now !== asked.code || then !== asked.code || agreed.code !== asked.code) {
      throw new NotAgreed({ kind: "changed" });
    }
    if (isOver(resource.meta)) throw new NotAgreed({ kind: "refused", text: "It was too late." });
    return {
      set: { status: "doing", working: json(workOf("step", who, actor, answerFiles(resource))) },
    };
  },
});

const workOf = (kind: Working["kind"], who: Who, by: string, answers: string[]): Working => ({
  ...who,
  kind,
  by,
  time: new Date().toISOString(),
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
export const finish = (id: string, result: string): Action => ({
  exclusive: true,
  run({ resource: { meta, files }, actor }) {
    const { answers, kind } = mine(meta, id);
    const isAnswered = newAnswers({ files, meta: { handled: { answers } } }).length > 0;
    const isLeft = kind === "step" && files.some(({ path }) => path === NEXT);
    return {
      set: {
        status: isAnswered || isLeft ? "answered" : "done",
        consent: meta.consent === "given" ? "given" : "",
        working: null,
        trouble: null,
        handled: { answers, ...(isLeft && { step: "new" }) },
      },
      files: resultFile(result, actor),
      message: "Done",
    };
  },
});

/** Gives it back as if nobody had begun. Never for a step that may have begun. */
export const release = (id: string): Action => ({
  exclusive: true,
  run({ resource: { meta } }) {
    if (mine(meta, id).kind !== "answer") throw new Error("A step cannot be released");
    return { set: { status: "answered", working: null } };
  },
});

/** Only the person can say how it goes on. `step` replaces one whose script is another version now. */
export const reopen = (
  trouble: Trouble,
  { id, step }: { id?: string; step?: Step } = {},
): Action => ({
  exclusive: true,
  async run({ resource, actor }) {
    const { meta, title, body } = resource;
    if (id) mine(meta, id);
    else if (meta.status !== "agreed") throw new Error("Nobody has agreed to this");
    const asked = askedIn(resource);
    const next = { ...asked, ...(step && { step }) };
    // Of a question that somebody edited, the old code stays, so that nobody can agree to it.
    if (step && (await codeNow(resource)) === asked.code) {
      next.code = await codeOf({ title, text: body, until: meta.until, asked: next });
    }
    const answers = workingIn(resource)?.answers ?? answerFiles(resource);
    const isAnswered =
      newAnswers({ files: resource.files, meta: { handled: { answers } } }).length > 0;
    return {
      set: {
        status: isAnswered ? "answered" : "open",
        consent: asked.step ? "asked" : "",
        agreed: null,
        working: null,
        asked: json(next),
        trouble: json(trouble),
      },
      // An answer removes the trouble, and whoever goes on from it has to know.
      files: resultFile(TROUBLES[trouble.kind] + (trouble.text ? ` ${trouble.text}` : ""), actor),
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
