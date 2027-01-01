import { randomUUID } from "node:crypto";
import { defineCollector, Unavailable } from "@sowuu/sdk";
import type {
  Context,
  Json,
  Resource,
  ResourceChange,
  SourceContent,
  SourceDefinition,
  Values,
} from "@sowuu/sdk";
import { ACCESS, check, contextOf, MINUTES, work } from "./agent.ts";
import { approval, day, local, MINUTE, QUIET, schedule } from "./schedule.ts";
import { changes, sowuu, subscription } from "./sowuu.ts";

type Attempt = {
  id: string;
  mark: string;
  before: string;
  start: number;
  subscription: string;
  deviceLimit: number;
  deviceCount: number;
  chinese: boolean;
};
type State = {
  mark: string;
  next: number;
  unavailable?: { reason: string; checkAt: number };
  day: string;
  count: number;
  failures: number;
  error?: string;
  retry?: number;
  attempt?: Attempt;
};

type Result = { title: string; body: string } | { error: string };
type Plan = ReturnType<typeof schedule>;
type Run = {
  signal: AbortSignal;
  attempt: Attempt;
  inputs: Set<string>;
  start?: () => Promise<{ title: string; body: string }>;
  result?: Result;
};

const services = {
  check,
  changes,
  subscription,
  work,
  scan: async () => {
    await sowuu(["scan"]);
  },
};
const keyOf = (params: Values) =>
  JSON.stringify(
    Object.keys(params)
      .sort()
      .map((name) => [name, params[name]]),
  );
const version = (c: ResourceChange) => c.revision;

const nothing = (cursor: State, more = false) => ({ items: [], cursor, more });
const resumes = (next: number) =>
  next ? `Next check on ${local(next)}.` : "Checks resume at midnight.";

function checkWish(wish: Resource | null, params: Values, id: string): asserts wish is Resource {
  if (!wish || wish.conflicted)
    throw new Unavailable("The wish is missing or has a conflict. Restore or resolve it first.");
  const approved = approval(wish);
  if (params.approved !== approved)
    throw new Unavailable(
      `The wish “${wish.title}” changed. Read it first. To approve these words, run sowuu sub set ${id} approved=${approved}`,
    );
}

function material(change: ResourceChange, when?: string) {
  if (change.origin?.extension === "routines") return false;
  const path = change.uri.slice("sowuu://".length);
  if (when) return path === when || path.startsWith(when + "/");
  return !/^personal\/(question|report)\//.test(path);
}

function during(changed: ResourceChange[]) {
  return changed
    .filter((c) => material(c))
    .map((c) => {
      const path = c.uri.slice("sowuu://personal/".length);
      const files = (c.files ?? []).map((f) => f.path).join(", ");
      return `- [${path}](${c.uri})${files ? " · " + files : ""}`;
    });
}

/** Keep the mark from just before the agent began, so edits made meanwhile are available next time. */
function after(state: State, attempt: Attempt, plan: Plan, now: number, error?: string) {
  const next: State = {
    mark: error ? state.mark : attempt.mark,
    next: plan.next?.(now) ?? 0,
    day: state.day,
    count: state.count,
    failures: error ? state.failures + 1 : 0,
  };
  const own = state.count >= plan.limit;
  if (own || attempt.deviceCount >= attempt.deviceLimit) {
    const where = own ? "" : " across all routines on this device";
    const limit = own ? plan.limit : attempt.deviceLimit;
    next.error = `${error ? error + ". " : ""}Daily limit of ${limit}${where} reached. ${resumes(next.next)}`;
  } else if (error) {
    next.retry = now + MINUTE;
    next.error = `${error}. ${next.failures >= 2 ? "Stopped until tomorrow." : "Will try once more in a minute."}`;
  }
  return next;
}

async function record(
  ctx: Context,
  use: typeof services,
  state: State,
  attempt: Attempt,
  plan: Plan,
  uri: string,
  job: Run | undefined,
) {
  const result = job?.result ?? { error: "The agent was interrupted" };
  const id = `${attempt.subscription}/${day(attempt.start)}`;
  const previous = await ctx.resources.read(`sowuu://personal/report/${id}`);
  const now = Date.now();
  // The host can stop between saving the report and advancing the cursor.
  if (previous?.meta.attempt === attempt.id) {
    const error = previous.meta.failure as string | undefined;
    return { id, content: previous, next: after(state, attempt, plan, now, error) };
  }
  // A direct edit may still be waiting for the file watcher.
  await use.scan();
  const { changes: observed, since } = await use.changes(ctx, attempt.before);
  const changed = observed.filter((c) => !job?.inputs.has(c.revision));
  for (const row of changed) {
    if (!row.moreFiles && row.files) continue;
    const detail = await use.changes(ctx, since, row.uri);
    row.files = detail.changes.find((c) => c.uri === row.uri)?.files;
  }

  const failure = "error" in result ? result.error : undefined;
  const next = after(state, attempt, plan, now, failure);
  const files = during(changed);
  const earlier = previous?.meta.revisions;
  const revisions = [...(Array.isArray(earlier) ? earlier : []), ...changed.map(version)];
  const zh = attempt.chinese;
  const title =
    "title" in result
      ? result.title
      : `${zh ? "本次运行中断" : "Routine interrupted"} · ${local(now)}`;
  const body = [
    `${local(attempt.start)} · ${ctx.device.name} · [${zh ? "原文" : "Wish"}](${uri})`,
    "body" in result && result.body,
    files.length &&
      `${zh ? "运行期间修改的文件" : "Changed during this run"}\n\n${files.join("\n")}`,
    next.error ?? (zh ? plan.chinese : `Next check ${plan.text}.`),
    previous && `---\n\n## ${previous.title}\n\n${previous.body}`,
  ]
    .filter(Boolean)
    .join("\n\n");
  const meta: Values = {
    date: day(attempt.start),
    device: ctx.device.slug,
    starts: state.count,
    from: uri,
    revisions,
    attempt: attempt.id,
  };
  if (failure) meta.failure = failure;
  return { id, content: { title, body, meta }, next };
}

async function run(job: Run, start: NonNullable<Run["start"]>, notify: () => void) {
  try {
    job.result = await start();
  } catch (error) {
    job.result = { error: error instanceof Error ? error.message : String(error) };
  }
  if (!job.signal.aborted) notify();
}

/** The host saves a cursor before asking for the next batch. Only then can an agent start. */
export function routine(ctx: Context, use = services): SourceDefinition {
  const watches = new Map<string, { signal: AbortSignal; notify: () => void }>();
  const reports = new Map<string, SourceContent>();
  let running: Run | undefined;

  return {
    id: "routine",
    title: "Routine",
    description: ACCESS,
    interval: 30,
    relation: "own",
    writes: "report",
    params: {
      wish: { type: "resource", label: "Wish", required: true, description: ACCESS },
      at: { type: "string", label: "Local time", description: "For example, 19:00" },
      days: { type: "list", label: "Days of the week", description: "For example, mon,wed,fri" },
      when: {
        type: "string",
        label: "After changes under",
        description: "Instead of a time, wait for five quiet minutes",
      },
      limit: {
        type: "number",
        label: "Starts per day",
        default: 6,
        description:
          "If the agent cannot start, Sources shows why and checks again in an hour. This does not count as a start.",
      },
      approved: {
        type: "string",
        label: "Approved text",
        required: true,
        description: "Use the routines skill to approve the words and choose one device.",
      },
    },
    watch({ params, signal, notify }) {
      const key = keyOf(params);
      watches.set(key, { signal, notify });
      signal.addEventListener(
        "abort",
        () => {
          if (watches.get(key)?.signal === signal) {
            watches.delete(key);
            reports.delete(key);
          }
          if (running?.signal === signal) running = undefined;
        },
        { once: true },
      );
    },
    async changes({ cursor, params, signal }) {
      const plan = schedule(params);
      const uri = params.wish as string;
      const now = Date.now();
      const today = day(now);
      const key = keyOf(params);
      const watch = watches.get(key);
      const state = cursor as State | undefined;
      if (!state) {
        const { mark } = await use.changes(ctx, undefined, plan.when);
        return nothing({ mark, next: plan.next?.(now) ?? 0, day: today, count: 0, failures: 0 });
      }

      const attempt = state.attempt;
      if (attempt) {
        // A check by hand runs in another process, which cannot know whether the agent still works.
        if (!watch) return nothing(state);
        const job = running?.attempt.id === attempt.id ? running : undefined;
        if (job?.start) {
          const start = job.start;
          delete job.start;
          void run(job, start, watch.notify);
          return nothing(state);
        }
        if (job && !job.result) return nothing(state);

        const { id, content, next } = await record(ctx, use, state, attempt, plan, uri, job);
        reports.set(key, { title: content.title, body: content.body, meta: content.meta });
        if (job && running === job) running = undefined;
        return { items: [{ id, version: attempt.id }], cursor: next, more: !!next.error };
      }

      if (state.day !== today) {
        state.day = today;
        state.count = state.failures = 0;
        delete state.error;
        delete state.retry;
      }
      if (state.unavailable && (now < state.unavailable.checkAt || running))
        throw new Unavailable(state.unavailable.reason);
      if (
        state.error &&
        (state.count >= plan.limit ||
          state.failures >= 2 ||
          state.retry === undefined ||
          now < state.retry)
      )
        throw new Unavailable(state.error);
      if (!watch || running) return nothing(state);

      const wish = await ctx.resources.read(uri);
      if (!wish || wish.conflicted || approval(wish) !== params.approved)
        checkWish(wish, params, (await use.subscription(params, signal)).id);

      if (!state.retry && now < state.next) return nothing(state);
      const batch = await use.changes(ctx, state.mark, plan.when);
      const news = batch.changes.filter((c) => material(c, plan.when) && c.uri !== wish.uri);
      const outputs = new Set<Json>();
      let deviceCount = 0;
      if (news.length) {
        for (const { meta } of await ctx.resources.list("personal/report")) {
          if (
            meta.date === today &&
            meta.device === ctx.device.slug &&
            typeof meta.starts === "number"
          )
            deviceCount += meta.starts;
          if (Array.isArray(meta.revisions)) for (const r of meta.revisions) outputs.add(r);
        }
      }
      const fresh = news.filter((c) => !outputs.has(version(c)));
      if (!fresh.length && !(state.retry && news.length)) {
        delete state.retry;
        delete state.error;
        state.failures = 0;
        delete state.unavailable;
        if (!news.length) state.mark = batch.mark;
        state.next = plan.next?.(now) ?? 0;
        return nothing(state);
      }
      if (plan.when && !state.retry && fresh.some((c) => c.time > now - QUIET))
        return nothing(state);

      const sub = await use.subscription(params, signal);
      signal.throwIfAborted();
      if (running || sub.device !== ctx.device.id || watch.signal.aborted) return nothing(state);
      const deviceLimit = await ctx.settings.get("dailyLimit");
      if (typeof deviceLimit !== "number" || !Number.isSafeInteger(deviceLimit) || deviceLimit < 1)
        throw new Unavailable("Set the daily limit for all routines to a positive whole number");
      if (deviceCount >= deviceLimit) {
        state.next = plan.next?.(now) ?? 0;
        state.error = `This device reached its daily limit of ${deviceLimit} starts across all routines. ${resumes(state.next)}`;
        delete state.retry;
        delete state.unavailable;
        return nothing(state, true);
      }
      if (running || signal.aborted || watch.signal.aborted) return nothing(state);
      try {
        await use.check(contextOf(wish), signal);
      } catch (error) {
        signal.throwIfAborted();
        const reason = error instanceof Error ? error.message : String(error);
        state.unavailable = { reason, checkAt: Date.now() + 60 * MINUTE };
        // The host saves the cursor only when the call succeeds. The next call shows the reason.
        return nothing(state, true);
      }
      delete state.unavailable;
      // The agent can also edit files outside the watched directory.
      const before = (await use.changes(ctx)).mark;
      if (running || signal.aborted || watch.signal.aborted) return nothing(state);
      const begun = {
        deviceCount: deviceCount + 1,
        chinese: /\p{Script=Han}/u.test(wish.body || wish.title),
        deviceLimit,
        id: randomUUID(),
        start: now,
        mark: batch.mark,
        before,
        subscription: sub.id,
      };
      running = {
        signal: watch.signal,
        attempt: begun,
        inputs: new Set(news.map(version)),
        async start() {
          const timeout = AbortSignal.timeout(MINUTES * MINUTE);
          const stop = AbortSignal.any([timeout, watch.signal]);
          stop.throwIfAborted();
          const current = await ctx.resources.read(wish.uri);
          checkWish(current, params, sub.id);
          try {
            const result = await use.work(ctx, current, news, stop);
            stop.throwIfAborted();
            return result;
          } catch (error) {
            if (timeout.aborted) throw new Error(`Stopped after ${MINUTES} minutes`);
            throw error;
          }
        },
      };
      return nothing({ ...state, count: state.count + 1, attempt: begun }, true);
    },
    async fetch({ params }) {
      return reports.get(keyOf(params)) ?? null;
    },
  };
}

export default defineCollector((ctx) => ctx.source(routine(ctx)));
