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
import { ACCESS, check, contextOf, isChinese, MINUTES, work } from "./agent.ts";
import { approval, day, local, MINUTE, QUIET, schedule } from "./schedule.ts";
import { changes, sowuu, subscription } from "./sowuu.ts";

type Attempt = {
  id: string;
  mark: string;
  before: string;
  start: number;
  subscription: string;
  deviceLimit: number;
  chinese: boolean;
};
type State = {
  /** What changed after this is news. */
  mark: string;
  next: number;
  unavailable?: { reason: string; checkAt: number };
  day: string;
  count: number;
  /** Starts of all routines on this device that day. Reports cannot tell, because the person may delete them. */
  starts: number;
  failures: number;
  /** A run with the news since `mark` failed, so it is still to be done. */
  pending?: boolean;
  /** Revisions since `mark` that an agent may have written. They start nothing. */
  own: string[];
  /** Why nothing more happens that day. */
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
const HOUR = 60 * MINUTE;
const version = (c: ResourceChange) => c.revision;
const listOf = (value: Json | undefined) => (Array.isArray(value) ? (value as string[]) : []);

const nothing = (cursor: State, more = false) => ({ items: [], cursor, more });
const resumes = (next: number) =>
  next ? `Next check on ${local(next)}.` : "Checks resume at midnight.";

/** Says which limit was reached, if one was. */
function spent({ count, starts }: State, limit: number, deviceLimit: number, next: number) {
  if (count < limit && starts < deviceLimit) return undefined;
  const which = count >= limit ? `${limit}` : `${deviceLimit} across all routines on this device`;
  return `Daily limit of ${which} reached. ${resumes(next)}`;
}

function checkWish(wish: Resource | null, params: Values, id: string): asserts wish is Resource {
  if (!wish || wish.conflicted)
    throw new Unavailable("The wish is missing or has a conflict. Restore or resolve it first.");
  const approved = approval(wish);
  if (!listOf(params.approved).includes(approved))
    throw new Unavailable(
      `The wish “${wish.title}” changed. Read it first. To approve these words, run sowuu sub set ${id} approved=${approved}. It then starts with what is new from that moment`,
    );
}

function material(change: ResourceChange, when?: string) {
  if (change.origin?.extension === "routines") return false;
  const path = decodeURIComponent(change.uri.slice("sowuu://".length));
  if (when) return path === when || path.startsWith(when + "/");
  return !/^personal\/(question|report)\//.test(path);
}

function during(changed: ResourceChange[]) {
  return changed
    .filter((c) => material(c))
    .map((c) => {
      const path = decodeURIComponent(c.uri.slice("sowuu://personal/".length)).replaceAll(
        /[[\]]/g,
        " ",
      );
      const files = (c.files ?? []).map((f) => f.path).join(", ");
      return `- [${path}](${c.uri})${files ? " · " + files : ""}`;
    });
}

/** Keep the mark from just before the agent began, so edits made meanwhile are available next time. */
function after(
  state: State,
  attempt: Attempt,
  plan: Plan,
  now: number,
  written: string[],
  error?: string,
) {
  const { day, count, starts } = state;
  const next: State = {
    mark: error ? state.mark : attempt.mark,
    next: plan.next?.(now) ?? 0,
    day,
    count,
    starts,
    failures: error ? state.failures + 1 : 0,
    own: error ? [...state.own, ...written] : written,
  };
  if (!error) return next;
  next.pending = true;
  const limit = spent(state, plan.limit, attempt.deviceLimit, next.next);
  if (!limit && next.failures < 2) next.retry = now + MINUTE;
  else next.error = `${error}. ${limit ?? resumes(next.next)}`;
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
): Promise<{ id: string; content?: SourceContent; next: State }> {
  const result = job?.result ?? { error: "The agent was interrupted" };
  // Each run has its own report. Nothing that is filed later comes back to one that the person deleted.
  const id = `${attempt.subscription}/${day(attempt.start)}-${attempt.id.slice(0, 8)}`;
  const filed = await ctx.resources.read(`sowuu://personal/report/${id}`);
  const now = Date.now();
  // The host can stop between saving the report and advancing the cursor.
  if (filed) {
    const { revisions, failure } = filed.meta;
    const next = after(state, attempt, plan, now, listOf(revisions), failure as string | undefined);
    return { id, content: { title: filed.title, body: filed.body, meta: filed.meta }, next };
  }
  // A direct edit may still be waiting for the file watcher.
  await use.scan();
  const { changes: observed, since } = await use.changes(ctx, attempt.before);
  // The agent can only edit files here. What came from another device or through a command is the person's.
  const isDirect = ({ by }: ResourceChange) =>
    !by.length || by.some(({ actor, device }) => actor === null && device === ctx.device.name);
  const changed = observed.filter((c) => !job?.inputs.has(c.revision) && isDirect(c));
  for (const row of changed) {
    if (!row.moreFiles && row.files) continue;
    const detail = await use.changes(ctx, since, row.uri);
    row.files = detail.changes.find((c) => c.uri === row.uri)?.files;
  }

  const failure = "error" in result ? result.error : undefined;
  const revisions = changed.map(version);
  const next = after(state, attempt, plan, now, revisions, failure);
  const files = during(changed);
  // The person has nothing to read or do after a run without a result, or before the second try.
  if (!files.length && ("body" in result ? !result.body : next.retry)) return { id, next };

  const zh = attempt.chinese;
  const title =
    "body" in result
      ? result.title || (zh ? "已修改你的内容" : "Your content was edited")
      : zh
        ? "运行失败"
        : "The run failed";
  const again = zh
    ? `${failure}。一分钟后重试一次。`
    : `${failure}. Will try once more in a minute.`;
  const limit = plan.next ? undefined : spent(state, plan.limit, attempt.deviceLimit, next.next);
  const body = [
    "body" in result && result.body,
    files.length &&
      `${zh ? "运行期间修改的文件" : "Changed during this run"}\n\n${files.join("\n")}`,
    next.retry ? again : (next.error ?? limit ?? (zh ? plan.chinese : `Next check ${plan.text}.`)),
  ]
    .filter(Boolean)
    .join("\n\n");
  const meta: Values = {
    date: new Date(attempt.start).toISOString(),
    device: ctx.device.slug,
    wish: uri,
  };
  if (revisions.length) meta.revisions = revisions;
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
  let device = { day: "", starts: 0 };

  return {
    id: "routine",
    title: "Routine",
    description: `Your agent looks after something you asked for, at a chosen time or after changes. ${ACCESS}`,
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
      // Sowuu puts texts beside the name of a source, and lists not. Nobody wants to read a fingerprint there.
      approved: {
        type: "list",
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
        const next = plan.next?.(now) ?? 0;
        return nothing({ mark, next, day: today, count: 0, starts: 0, failures: 0, own: [] });
      }
      // Each routine keeps the number in its cursor, and the highest is right after a restart.
      if (device.day !== today) device = { day: today, starts: 0 };
      if (state.day === today) device.starts = Math.max(device.starts, state.starts);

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
        if (job && running === job) running = undefined;
        if (!content) return nothing(next, !!next.error);
        reports.set(key, { title: content.title, body: content.body, meta: content.meta });
        return { items: [{ id, version: attempt.id }], cursor: next, more: !!next.error };
      }

      if (state.day !== today) {
        state.day = today;
        state.count = state.failures = 0;
        delete state.error;
        delete state.retry;
      }
      state.starts = device.starts;
      // If the clock was ahead when a time was noted, that is further away than it can be, and not waited for.
      const waits = (until: number, longest: number) => now < until && until <= now + longest;
      if (plan.next) state.next = Math.min(state.next, plan.next(now));
      if (state.unavailable && (waits(state.unavailable.checkAt, HOUR) || running))
        throw new Unavailable(state.unavailable.reason);
      if (state.error) throw new Unavailable(state.error);
      if (state.retry && waits(state.retry, MINUTE)) return nothing(state);
      if (!watch || running) return nothing(state);

      const wish = await ctx.resources.read(uri);
      if (!wish || wish.conflicted || !listOf(params.approved).includes(approval(wish)))
        checkWish(wish, params, (await use.subscription(params, signal)).id);

      if (!state.retry && now < state.next) return nothing(state);
      const batch = await use.changes(ctx, state.mark, plan.when);
      const news = batch.changes.filter((c) => material(c, plan.when) && c.uri !== wish.uri);
      const outputs = new Set(state.own);
      if (news.length) {
        for (const { meta } of await ctx.resources.list("personal/report"))
          for (const revision of listOf(meta.revisions)) outputs.add(revision);
      }
      const fresh = news.filter((c) => !outputs.has(version(c)));
      if (!fresh.length && !(state.pending && news.length)) {
        delete state.retry;
        delete state.pending;
        state.failures = 0;
        delete state.unavailable;
        if (!news.length) {
          state.mark = batch.mark;
          state.own = [];
        }
        state.next = plan.next?.(now) ?? 0;
        return nothing(state);
      }
      if (plan.when && !state.retry && fresh.some((c) => c.time > now - QUIET && c.time <= now))
        return nothing(state);

      const sub = await use.subscription(params, signal);
      signal.throwIfAborted();
      if (running || sub.device !== ctx.device.id || watch.signal.aborted) return nothing(state);
      const deviceLimit = await ctx.settings.get("dailyLimit");
      if (typeof deviceLimit !== "number" || !Number.isSafeInteger(deviceLimit) || deviceLimit < 1)
        throw new Unavailable("Set the daily limit for all routines to a positive whole number");
      const next = plan.next?.(now) ?? 0;
      const limit = spent(state, plan.limit, deviceLimit, next);
      if (limit) {
        state.next = next;
        state.error = limit;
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
        state.unavailable = { reason, checkAt: Date.now() + HOUR };
        // The host saves the cursor only when the call succeeds. The next call shows the reason.
        return nothing(state, true);
      }
      delete state.unavailable;
      // The agent can also edit files outside the watched directory.
      const before = (await use.changes(ctx)).mark;
      if (running || signal.aborted || watch.signal.aborted) return nothing(state);
      const begun = {
        chinese: isChinese(wish),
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
      const starts = ++device.starts;
      return nothing({ ...state, count: state.count + 1, starts, attempt: begun }, true);
    },
    async fetch({ params }) {
      return reports.get(keyOf(params)) ?? null;
    },
  };
}

export default defineCollector((ctx) => ctx.source(routine(ctx)));
