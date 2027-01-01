import { join } from "node:path";
import type { Json, Resource } from "@sowuu/sdk";
import type { ScriptCall } from "@sowuu/sdk/script";
import {
  agreedIn,
  beginStep,
  finish,
  isGone,
  NotAgreed,
  release,
  reopen,
  takeAnswers,
  workingIn,
} from "./changes.ts";
import type { Agreed } from "./changes.ts";
import { rootOf } from "./places.ts";
import { Failed, sowuu } from "./program.ts";
import { checkOptions, isOver, isScript } from "./question.ts";
import type { Step, StepByScript } from "./question.ts";
import { usedBy, versionOf } from "./versions.ts";

export type Call = Pick<ScriptCall, "resources" | "device" | "skillDir">;

export const workId = (): string => crypto.randomUUID().slice(0, 8);

/** Another attempt later can work, and the agreement stays. */
export class Later extends Error {}

export const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

/**
 * What somebody began and can never finish, because the process is gone. Answers are free again. A step may have been
 * done, so only the person can say how it goes on.
 */
export async function tidy(uri: string, { resources, device }: Call): Promise<void> {
  const question = await resources.read(uri);
  const working = question && workingIn(question);
  if (question?.meta.status !== "doing" || !working) return;
  if (!isGone(working, isAlive, device.slug)) return;
  const { id, kind } = working;
  if (kind === "answer") await checkAuthor(question);
  await resources.update(
    uri,
    kind === "answer" ? release(id) : reopen({ kind: "unknown" }, { id }),
  );
}

/** Whether the server can say who was first. A device that never had one is alone. */
export async function checkConnection(uri: string, { resources }: Call): Promise<void> {
  const { tentative } = await resources.update(uri, { exclusive: true, run: () => ({}) });
  if (tentative) {
    throw new Later("There is no connection, so it waits: another device may have a later answer");
  }
}

/**
 * An edit or a merge has no actor. A restore can have one, but it cannot bring back the original parent.
 */
async function checkAuthor(
  { dir, revision, conflicted }: Resource,
  agreed?: Agreed,
): Promise<void> {
  const [newest] = JSON.parse(await sowuu(["--json", "history", dir])) as {
    id: string;
    actor: string | null;
    parent: string | null;
    merged: string | null;
  }[];
  if (newest?.id !== revision) throw new Later("It changed a moment ago. Try again");
  if (!agreed) {
    // Two offline answers can first appear together in a merge. Neither author can grant consent here.
    if (!newest.actor && !newest.merged)
      throw new Error("The question was edited. Answer it again");
    return;
  }
  if (
    conflicted ||
    !newest.actor ||
    newest.actor !== agreed.by ||
    !agreed.base ||
    newest.parent !== agreed.base
  ) {
    throw new NotAgreed({ kind: "edited" });
  }
}

/** Claim exactly the answers we will show, and only after the server confirms the claim. */
export async function claimAnswers(
  question: Resource,
  call: Call,
  waits: boolean,
): Promise<string> {
  const { uri, revision } = question;
  const { resources, device } = call;
  await checkConnection(uri, call);
  await checkAuthor(question);
  const id = workId();
  const who = { id, device: device.slug, ...(waits && { pid: process.pid }) };
  const { tentative } = await resources.update(uri, takeAnswers(who, revision));
  if (!tentative) return id;
  await resources.update(uri, release(id));
  throw new Later("The connection was lost, so it waits");
}

/** The script, and the content that its values name, as they are now. */
async function asNow(step: StepByScript, { resources, skillDir }: Call): Promise<StepByScript> {
  const root = rootOf(skillDir);
  const version = await versionOf(root, step.script);
  if (!version) {
    const [skill = ""] = step.script.split("/");
    throw new NotAgreed({
      kind: "refused",
      text: `The program for it is not on this device. It belongs to the extension ${skill}.`,
    });
  }
  const { uses: _, ...rest } = step;
  checkOptions(step.input);
  const uses = await usedBy(step.input, root, resources).catch(() => {
    throw new NotAgreed({ kind: "changed" });
  });
  return { ...rest, version, ...(Object.keys(uses).length > 0 && { uses }) };
}

const isSame = (a: StepByScript, b: StepByScript) => {
  const all = ({ uses = {} }: StepByScript) =>
    JSON.stringify(Object.entries(uses).toSorted(([x], [y]) => (x < y ? -1 : 1)));
  return a.version === b.version && all(a) === all(b);
};

export interface Begun {
  id: string;
  agreed: Agreed;
}

/**
 * Begins an agreed step, or says why not. From here on it counts as done as long as nobody says otherwise. `waits`
 * is false for somebody who reports the end later, in another process.
 */
export async function begin(uri: string, call: Call, waits: boolean): Promise<Begun> {
  const { resources, device } = call;
  await checkConnection(uri, call);
  const question = await resources.read(uri);
  const agreed = question && agreedIn(question);
  if (!question || question.meta.status !== "agreed" || !agreed) {
    throw new Error("Nobody has agreed to this");
  }
  const id = workId();
  let changed: Step | undefined;
  try {
    await checkAuthor(question, agreed);
    if (isScript(agreed.step)) {
      const now = await asNow(agreed.step, call);
      if (!isSame(now, agreed.step)) {
        changed = now;
        throw new NotAgreed({ kind: "changed" });
      }
    }
    const who = { id, device: device.slug, ...(waits && { pid: process.pid }) };
    const { tentative } = await resources.update(uri, beginStep(who, question.revision));
    if (!tentative) {
      if (!isOver(question.meta)) return { id, agreed };
      // The deadline passed while waiting for the server.
      await resources.update(uri, reopen({ kind: "refused", text: "It was too late." }, { id }));
      throw new Error("It was too late.");
    }
  } catch (error) {
    if (!(error instanceof NotAgreed)) throw error;
    await resources.update(uri, reopen(error.trouble, { step: changed }));
    throw error;
  }
  // The connection was lost in between. Nothing has happened yet.
  await resources.update(uri, reopen({ kind: "refused" }, { id }));
  throw new Error("The connection was lost. Nothing was done. Ask for consent again");
}

/** Every value as one option, as the person saw it. */
export const optionsFrom = (step: StepByScript): string[] =>
  Object.entries(step.input).flatMap(([name, value]) => {
    const option = (one: Json) =>
      typeof one === "boolean"
        ? `--${one ? "" : "no-"}${name}`
        : `--${name}=${one as string | number}`;
    return Array.isArray(value) ? value.map(option) : [option(value)];
  });

const MINUTES = 10;

/** Runs the script of a step that was begun, without any model, and notes what came of it. */
export async function runScript(uri: string, { id, agreed }: Begun, call: Call): Promise<string> {
  const step = agreed.step as StepByScript;
  const file = join(rootOf(call.skillDir), "skills", step.script);
  const signal = AbortSignal.timeout(MINUTES * 60_000);
  let said: string;
  try {
    said = await sowuu(["run", `--if-version=${step.version}`, file, ...optionsFrom(step)], {
      signal,
    });
  } catch (error) {
    const text = signal.aborted
      ? `It was not done after ${MINUTES} minutes.`
      : (error as Failed).message;
    await note(() => call.resources.update(uri, reopen({ kind: "unknown", text }, { id })));
    throw error;
  }
  await note(() => call.resources.update(uri, finish(id, said || "Done.")));
  return said;
}

/** What has happened has to be noted, also when Sowuu starts again at this moment. */
export async function note(write: () => Promise<unknown>): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await write();
      return;
    } catch (error) {
      if (attempt === 20) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}
