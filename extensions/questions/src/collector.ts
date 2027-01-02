import { defineCollector } from "@sowuu/sdk";
import type { ResourceSummary } from "@sowuu/sdk";
import { hasAnswers } from "./agent.ts";
import { isGone, troubleIn, workingIn } from "./changes.ts";
import { Failed, SOON, sowuu } from "./program.ts";
import { rootAbove } from "./places.ts";
import { isAlive, missingFor } from "./step.ts";

const LOOK = 5000;
/** A program can be away for a moment while it is updated. */
const GONE = 30_000;
/** An agent that fails has cost something already, so it is not asked again all the time. */
const WAITS = [60_000, 600_000, 3600_000, 24 * 3600_000];
/** An answer that comes from another device can meet a question that is done. Later than this, nobody waits for it. */
const RECENT = 90 * 24 * 3600_000;

interface Failure {
  message: string;
  count: number;
  /** When it is tried again, unless somebody changes the question before. */
  next: number;
  revision: string;
}

export default defineCollector((ctx) => {
  /** Process of each question that somebody is at. */
  const running = new Map<string, Promise<void>>();
  const failures = new Map<string, Failure>();
  /** Versions in which nothing is left to do. */
  const settled = new Map<string, string>();
  /** Since when nothing here could do the step of a question. */
  const gone = new Map<string, number>();
  let scanError: string | undefined;
  let withAgent: string | undefined;

  /** A button with nothing behind it is not offered for long, and comes back with what was missing. */
  async function isOtherNow(question: ResourceSummary): Promise<boolean> {
    const { uri, meta } = question;
    const missing = await missingFor(question, rootAbove(question), ctx.device.slug);
    if (!missing || meta.missing) {
      gone.delete(uri);
      return missing === null && !!meta.missing;
    }
    const since = gone.get(uri) ?? Date.now();
    gone.set(uri, since);
    return Date.now() - since >= GONE;
  }

  async function isWaiting(question: ResourceSummary): Promise<boolean> {
    const { uri, meta, revision, updated } = question;
    if (meta.device !== ctx.device.slug || settled.get(uri) === revision) return false;
    if (meta.status === "agreed") return true;
    if (meta.status === "open") return isOtherNow(question);
    if (meta.status === "doing") {
      const working = workingIn(question);
      return working !== undefined && isGone(working, isAlive, ctx.device.slug);
    }
    if (meta.status !== "answered" && meta.status !== "done") return false;
    if (meta.status === "answered" || updated > Date.now() - RECENT) {
      const full = await ctx.resources.read(uri);
      if (full && hasAnswers(full)) return true;
    }
    settled.set(uri, revision);
    return false;
  }

  async function goOn(question: ResourceSummary, signal: AbortSignal): Promise<void> {
    const { uri, dir, title } = question;
    try {
      const { root } = JSON.parse(await sowuu(["--json", "status"], { signal })) as {
        root: string;
      };
      const script = `${root}/skills/questions/scripts/go-on.ts`;
      const env = { SOWUU_ACTOR: "questions", SOWUU_WATCH_ANSWER: "1" };
      await sowuu(["run", script, "--question", dir], { env, signal });
      failures.delete(uri);
    } catch (error) {
      if (signal.aborted) return;
      const { code, message } = error as Failed;
      const count = code === SOON ? 0 : (failures.get(uri)?.count ?? 0) + 1;
      const wait = WAITS[Math.min(Math.max(count - 1, 0), WAITS.length - 1)] as number;
      // A failed agent can have released the question in a new revision. Even if the read fails,
      // keep the original reason and let the next scan check the revision.
      const current = await ctx.resources.read(uri).catch(() => null);
      if (signal.aborted) return;
      // A step that reopened already shows the reason on its own card and waits for the person.
      if (current?.meta.status === "open" && troubleIn(current)) {
        failures.delete(uri);
        return;
      }
      failures.set(uri, {
        message: `“${title}” — ${message}`,
        count,
        next: Date.now() + wait,
        revision: current?.revision ?? question.revision,
      });
    }
  }

  async function look(signal: AbortSignal, notify: () => void): Promise<void> {
    // The first answer comes first.
    const all = (await ctx.resources.list("question")).toReversed();
    for (const uri of failures.keys()) {
      if (!all.some((question) => question.uri === uri)) {
        failures.delete(uri);
        notify();
      }
    }
    for (const question of all) {
      const { uri, revision, meta } = question;
      const failure = failures.get(uri);
      const isTooSoon = failure && failure.next > Date.now() && failure.revision === revision;
      if (running.has(uri) || isTooSoon) continue;
      if (!(await isWaiting(question))) {
        // Somebody else has settled it.
        if (failures.delete(uri)) notify();
        continue;
      }
      // Two agents at the same time could change the same file. A step that was agreed to waits for nobody.
      const needsAgent = meta.status !== "agreed" && meta.status !== "open";
      if (needsAgent && withAgent) continue;
      if (needsAgent) withAgent = uri;
      const run = goOn(question, signal).finally(() => {
        running.delete(uri);
        if (withAgent === uri) withAgent = undefined;
        // Sowuu shows what failed twice, so it has to hear of each time.
        if (failures.has(uri) || failure) notify();
      });
      running.set(uri, run);
    }
  }

  ctx.source({
    id: "go-on",
    title: "Let my agent go on from answers",
    description:
      "Your agent can update your files after any answer and carry out each approved step once, including sending messages. This covers questions asked on the same device.",
    startsAgent: true,
    interval: 300,
    relation: "own",
    writes: "question",

    /** It brings in nothing. The work is in `watch`, which has no end, and this says what does not work. */
    async changes() {
      const messages = Array.from(failures.values(), (failure) => failure.message);
      if (scanError) messages.unshift(scanError);
      if (messages.length) throw new Error(messages.join("\n"));
      return { items: [] };
    },

    fetch: async () => null,

    async watch({ signal, notify }) {
      while (!signal.aborted) {
        try {
          await look(signal, notify);
          if (scanError) {
            scanError = undefined;
            notify();
          }
        } catch (error) {
          if (signal.aborted) return;
          scanError = `Could not look for answers: ${(error as Error).message}`;
          notify();
        }
        if (!signal.aborted)
          await new Promise<void>((resolve) => {
            const finish = () => {
              clearTimeout(timer);
              signal.removeEventListener("abort", finish);
              resolve();
            };
            const timer = setTimeout(finish, LOOK);
            signal.addEventListener("abort", finish, { once: true });
          });
      }
    },
  });
});
