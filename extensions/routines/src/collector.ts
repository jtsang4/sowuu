import { randomUUID } from "node:crypto";
import { defineCollector, localIso, Unavailable } from "@sowuu/sdk";
import type {
  Context,
  Resource,
  ResourceChange,
  SourceContent,
  SourceDefinition,
  Values,
} from "@sowuu/sdk";
import { ACCESS, check, contextOf, isChinese, MINUTES, work } from "./agent.ts";
import type { Question } from "./agent.ts";
import {
  day,
  DAYS,
  daysBetween,
  endOfDay,
  isApproved,
  isDay,
  MINUTE,
  QUIET,
  schedule,
  wordsOf,
} from "./schedule.ts";
import { changes, isAuthored, sowuu, subscription } from "./sowuu.ts";
import { FAILURES, REASONS, say, SUMMARY } from "./words.ts";

type Attempt = {
  id: string;
  mark: string;
  before: string;
  start: number;
  /** Local day when the run began, so crash recovery finds its report even after a zone change. */
  day?: string;
  /** Chosen day this timed run looks for. */
  due?: string;
  subscription: string;
  deviceLimit: number;
  chinese: boolean;
};
/** Why nothing happens, and for an agent what to do about it. */
type Stop = {
  message: string;
  hint?: string;
  kind?: "limit" | "failed";
  /** When a timed failure wait ends (the next scheduled time). */
  until?: number;
  /** The chosen day whose run failed or hit a limit. */
  skipped?: string;
};
type State = {
  /** What changed after this is news. */
  mark: string;
  /** Another device looked last at this time. A mark does not count here then, and `mark` is only its day. */
  from?: number;
  /** When it looked last. The next time follows from this, also after somebody chose another one. */
  checked: number;
  /** The day for which it looked last at a chosen time. Another time or zone does not give that day a second look. */
  looked?: string;
  /** What the person had chosen then. A limit or a failure of the past says nothing about other choices. */
  chosen: string;
  unavailable?: Stop & { checkAt: number };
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
  error?: Stop;
  retry?: number;
  /** Drafts held back by the open-card limit, ready to file when there is room. */
  waiting?: Question[];
  attempt?: Attempt;
};

type Result = { title: string; body: string; waiting?: Question[] } | { error: string };
type Plan = ReturnType<typeof schedule>;
type Run = {
  signal: AbortSignal;
  attempt: Attempt;
  inputs: Set<string>;
  start?: () => Promise<{ title: string; body: string; waiting?: Question[] }>;
  result?: Result;
};

const services = {
  check,
  changes,
  isAuthored,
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
/** What later runs need to know of one. It is a field inside a field, and the app shows no person those. */
type OfRun = { revisions?: string[]; failure?: string };
function ofRun({ run, revisions, failure }: Values): OfRun {
  if (run && typeof run === "object" && !Array.isArray(run)) return run as OfRun;
  // Earlier versions stored these at the top of the report's fields.
  return {
    ...(Array.isArray(revisions) && { revisions: revisions.map(String) }),
    ...(typeof failure === "string" && { failure }),
  };
}
const version = (c: ResourceChange) => c.revision;

const nothing = (cursor: State, more = false) => ({ items: [], cursor, more });

const LIMIT_REASONS: readonly string[] = [
  REASONS.spentUntilTime,
  REASONS.spentUntilMidnight,
  REASONS.allSpentUntilTime,
  REASONS.allSpentUntilMidnight,
];
const isLimitError = (error: Stop) =>
  error.kind === "limit" || LIMIT_REASONS.includes(error.message);

/** Says which limit was reached, if one was. */
function spent({ count, starts }: State, plan: Plan, deviceLimit: number, id: string) {
  const isOwn = count >= plan.limit;
  if (!isOwn && starts < deviceLimit) return undefined;
  const until = plan.next ? "UntilTime" : "UntilMidnight";
  return {
    message: REASONS[`${isOwn ? "spent" : "allSpent"}${until}`],
    hint: isOwn
      ? `It may start ${plan.limit} times a day. To allow more, run sowuu auto set ${id} limit=…`
      : `They may start ${deviceLimit} times a day. To allow more, run sowuu ext set routines dailyLimit=…`,
  };
}

/** Without an exact approval, no word of the wish goes to an agent. */
function checkWish(wish: Resource | null, params: Values, id: string): asserts wish is Resource {
  if (!wish || wish.conflicted || !wordsOf(wish)) throw new Unavailable(REASONS.missing);
  if (!isApproved(wish, params))
    throw new Unavailable(
      typeof params.approved === "string" && params.approved ? REASONS.changed : REASONS.unapproved,
      `Read the person the title and text of ${wish.uri}. If they agree, run sowuu auto set ${id} approved=… with exactly these words, the title first unless the text begins with it. Never do this for words that they have not heard`,
      { approved: wordsOf(wish) },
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
  manual = false,
  waiting?: Question[],
) {
  const { day: stateDay, chosen, count, starts } = state;
  const started = Math.min(attempt.start, now);
  const looked = !error ? (attempt.due ?? state.looked) : state.looked;
  const kept = error ? state.waiting : waiting;
  const next: State = {
    mark: error ? state.mark : attempt.mark,
    ...(error && state.from && { from: state.from }),
    checked: error ? state.checked : started,
    ...(looked && { looked }),
    chosen,
    day: stateDay,
    count,
    starts,
    failures: error ? state.failures + 1 : 0,
    own: error ? [...state.own, ...written] : written,
    ...(kept?.length && { waiting: kept }),
  };
  if (!error) return next;
  next.pending = true;
  const limit = spent(state, plan, attempt.deviceLimit, attempt.subscription);
  if (!manual && !limit && next.failures < 2) next.retry = now + MINUTE;
  else {
    const message = REASONS[plan.next ? "failedUntilTime" : "failedUntilMidnight"];
    next.error = {
      message,
      hint: error,
      kind: "failed",
      ...(plan.next && { until: plan.next(started), skipped: attempt.due }),
    };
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
  manual = false,
): Promise<{ id: string; content?: SourceContent; next: State }> {
  const result = job?.result ?? { error: FAILURES.interrupted };
  // Each run has its own report. Nothing that is filed later comes back to one that the person deleted.
  const id = `${attempt.subscription}/${attempt.day ?? day(attempt.start)}-${attempt.id.slice(0, 8)}`;
  const filed = await ctx.resources.read(`sowuu://personal/report/${id}`);
  const now = Date.now();
  // The host can stop between saving the report and advancing the cursor.
  if (filed) {
    const { revisions, failure } = ofRun(filed.meta);
    const next = after(state, attempt, plan, now, revisions ?? [], failure, false, state.waiting);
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
  const waiting = "waiting" in result ? result.waiting : undefined;
  const revisions = changed.map(version);
  const next = after(state, attempt, plan, now, revisions, failure, manual, waiting);
  const edited = changed.filter((c) => material(c));
  const files = during(changed);
  // The person has nothing to read or do after a run without a result, or before the second try.
  if (!files.length && ("body" in result ? !result.body : next.retry)) return { id, next };

  const zh = attempt.chinese;
  const editsOnly = "body" in result && !result.body;
  const title =
    "body" in result
      ? result.title || (zh ? "已修改你的内容" : "Your content was edited")
      : zh
        ? "运行失败"
        : "The run failed";
  const stop =
    next.error ??
    (plan.next ? undefined : spent(next, plan, attempt.deviceLimit, attempt.subscription));
  const SENTENCE_END = /[.!?。！？…]["”’」』)]*$/;
  const sentence = (text: string) => {
    const trimmed = text.trim();
    return !trimmed || SENTENCE_END.test(trimmed) ? trimmed : trimmed + (zh ? "。" : ".");
  };
  const goesOn = next.retry
    ? zh
      ? "一分钟后重试一次。"
      : "It tries once more in a minute."
    : stop
      ? sentence(say(stop.message, zh))
      : zh
        ? plan.chinese
        : `Next check ${plan.text}.`;
  const body = editsOnly
    ? ""
    : [
        "body" in result ? result.body : sentence(say(result.error, zh)),
        files.length &&
          `${zh ? "运行期间修改的文件" : "Changed during this run"}\n\n${files.join("\n")}`,
        goesOn,
      ]
        .filter(Boolean)
        .join("\n\n");
  const meta: Values = {
    date: localIso(attempt.start),
    device: ctx.device.slug,
    wish: uri,
    ...(editsOnly && { "changed in this run": edited.map((c) => c.uri) }),
  };
  const run: OfRun = { ...(revisions.length && { revisions }), ...(failure && { failure }) };
  if (Object.keys(run).length) meta.run = run;
  return { id, content: { title, body, meta }, next };
}

/**
 * When another device looked last, for one that takes over. Its last report says so. Without any, it is the time
 * before this one, because that report would have come after it. Undefined if there was no other device.
 */
async function lookedElsewhere(
  ctx: Context,
  { id, moves }: { id: string; moves: boolean },
  plan: Plan,
  now: number,
) {
  const prefix = `sowuu://personal/report/${id}/`;
  const [last] = (await ctx.resources.list("personal/report"))
    .filter(({ uri, meta }) => uri.startsWith(prefix) && !ofRun(meta).failure)
    .map(({ meta }) => ({ device: meta.device, time: Date.parse(meta.date as string) }))
    .filter(({ time }) => Number.isFinite(time))
    .sort((a, b) => b.time - a.time);
  if (last && last.device !== ctx.device.slug) return Math.min(last.time, now);
  return moves ? plan.previous(now) : undefined;
}

/** On a device that joined lately, everything arrived lately. Then it counts when it was written. */
const isSince = ({ written, time }: ResourceChange, from: number) => (written ?? time) > from;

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
  const authoredWishes = new Set<string>();
  let running: Run | undefined;
  let device = { day: "", starts: 0 };

  async function requireAuthored(wish: Resource | null, signal: AbortSignal): Promise<Resource> {
    if (!wish || wish.conflicted || !wordsOf(wish)) throw new Unavailable(REASONS.missing);
    const key = wish.revision ? `${wish.uri}\0${wish.revision}` : "";
    if (key && authoredWishes.has(key)) return wish;
    if (!(await use.isAuthored(wish.uri, signal))) throw new Unavailable(REASONS.collected);
    if (key) authoredWishes.add(key);
    return wish;
  }

  return {
    id: "routine",
    title: "Routine",
    description: `Your agent looks after something you asked for, at a chosen time or after changes. ${ACCESS}`,
    summary: SUMMARY,
    startsAgent: true,
    setup: "Every day at 19:00, look through my notes in Sowuu and …",
    interval: 30,
    relation: "own",
    writes: "report",
    perSubscription: true,
    authored: true,
    params: {
      wish: { type: "resource", label: "Wish", required: true, description: ACCESS },
      approved: {
        type: "text",
        label: "Approved words",
        keepsCursor: true,
        hidden: true,
        description:
          "Your agent follows exactly these words. If you leave this empty or change the wish, Sowuu shows you its words to approve.",
      },
      at: {
        type: "string",
        label: "Local time",
        keepsCursor: true,
        description:
          "For example, 19:00. Your agent starts once on each chosen day, also without changes. If today’s look has already happened, a later time starts on the next chosen day.",
      },
      days: {
        type: "list",
        label: "Days of the week",
        options: [...DAYS.slice(1), DAYS[0]],
        keepsCursor: true,
        description: "For example, Mon, Wed, Fri",
      },
      when: {
        type: "string",
        label: "After changes under",
        description:
          "With a time, your agent starts only if something has changed here. Without one, it starts after five quiet minutes.",
      },
      limit: {
        type: "number",
        label: "Starts per day",
        keepsCursor: true,
        default: 6,
        description:
          "If the agent cannot start, Automatic shows why and checks again in an hour. This does not count as a start.",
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
    async changes({ cursor, params, signal, manual = false }) {
      if (process.platform === "win32") throw new Unavailable(REASONS.windows);
      const plan = schedule(params);
      const uri = params.wish as string;
      const now = Date.now();
      const today = day(now);
      const key = keyOf(params);
      const watch = watches.get(key);
      let state = cursor as State | undefined;
      if (!state) {
        const sub = await use.subscription(params, signal);
        const from = await lookedElsewhere(ctx, sub, plan, now);
        const mark = from ? day(from) : (await use.changes(ctx, undefined, plan.when)).mark;
        const looked =
          from !== undefined && plan.previousSlot ? plan.previousSlot(from).day : undefined;
        const begins = {
          mark,
          ...(from && { from }),
          checked: from ?? now,
          ...(looked && { looked }),
          chosen: key,
        };
        const first: State = {
          ...begins,
          day: today,
          count: 0,
          starts: 0,
          failures: 0,
          own: [],
        };
        // Whoever just added it without approved words should not wait for the next check to see them.
        if (!manual) return nothing(first, !params.approved);
        state = first;
      }
      if (state.chosen !== key) {
        state.chosen = key;
        state.failures = 0;
        delete state.error;
        delete state.unavailable;
        delete state.retry;
      }
      // Each routine keeps the number in its cursor, and the highest is right after a restart.
      if (device.day !== today) device = { day: today, starts: 0 };
      if (state.day === today) device.starts = Math.max(device.starts, state.starts);

      const attempt = state.attempt;
      if (attempt) {
        // A check by hand runs in another process, which cannot know whether the agent still works. So does the first
        // check after the start, before Sowuu watches.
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
        if (state.error && plan.previousSlot && isDay(state.day))
          state.looked = plan.previousSlot(endOfDay(state.day)).day;
        state.day = today;
        state.count = 0;
        // Keep an active one-minute retry across midnight so a late failure or overnight crash is not dropped.
        if (!state.retry) {
          state.failures = 0;
          delete state.error;
        }
      }
      state.starts = device.starts;
      if (state.error?.until !== undefined && now >= state.error.until) {
        if (state.error.skipped) state.looked = state.error.skipped;
        state.failures = 0;
        delete state.error;
      }
      if (state.error && isLimitError(state.error)) {
        const deviceLimit = await ctx.settings.get("dailyLimit");
        if (
          typeof deviceLimit === "number" &&
          Number.isSafeInteger(deviceLimit) &&
          deviceLimit >= 1 &&
          !spent(state, plan, deviceLimit, "")
        ) {
          delete state.error;
        }
      }
      // Manual runs retry immediately after a person fixes a login or transient failure.
      if (manual) {
        delete state.unavailable;
        if (state.error && !isLimitError(state.error)) {
          delete state.error;
          delete state.retry;
          state.failures = 0;
        }
      }
      // If the clock was ahead when a time was noted, that is later than it can be, and not waited for.
      const waits = (until: number, longest: number) => now < until && until <= now + longest;
      // Earlier cursors stored `next` instead of `checked`.
      const oldNext = (state as { next?: unknown }).next;
      const checked =
        typeof state.checked === "number" && Number.isFinite(state.checked)
          ? state.checked
          : typeof oldNext === "number" && Number.isFinite(oldNext) && oldNext > 0
            ? oldNext - 1
            : now;
      state.checked = Math.min(checked, now);
      // Crossing the date line west can leave `looked` up to two days ahead; more means the clock was wrong.
      if (state.looked && (!isDay(state.looked) || daysBetween(today, state.looked) > 2))
        delete state.looked;
      const next =
        plan.afterDay && state.looked
          ? plan.afterDay(state.looked).time
          : (plan.next?.(state.checked) ?? 0);
      /** The day whose time has come, also when that was before a long sleep. */
      const due = plan.previousSlot?.(now).day;
      if (state.unavailable && (waits(state.unavailable.checkAt, HOUR) || running))
        throw new Unavailable(state.unavailable.message, state.unavailable.hint);
      if (state.error) throw new Unavailable(state.error.message, state.error.hint);
      if (!manual && state.retry && waits(state.retry, MINUTE)) return nothing(state);
      const wish = await requireAuthored(await ctx.resources.read(uri), signal);
      if (!isApproved(wish, params))
        checkWish(wish, params, (await use.subscription(params, signal)).id);
      if (running || !(manual || watch)) return nothing(state);

      if (!manual && !state.retry && now < next) return nothing(state);
      // Whoever opens the computer shortly before the time needs no look for a day that was missed as well.
      const coming = plan.nextSlot?.(now);
      if (
        !manual &&
        !state.retry &&
        !state.unavailable &&
        coming &&
        coming.day !== due &&
        coming.time - now < HOUR
      )
        return nothing(state);
      const batch = await use.changes(ctx, state.mark, plan.when);
      const news = batch.changes.filter(
        (c) =>
          material(c, plan.when) && c.uri !== wish.uri && (!state.from || isSince(c, state.from)),
      );
      const outputs = new Set(state.own);
      if (news.length) {
        for (const { meta } of await ctx.resources.list("personal/report"))
          for (const revision of ofRun(meta).revisions ?? []) outputs.add(revision);
      }
      const fresh = news.filter((c) => !outputs.has(version(c)));
      // At a chosen time without a directory, the day itself is news.
      if (!manual && plan.when && !fresh.length && !(state.pending && news.length)) {
        delete state.retry;
        delete state.pending;
        state.failures = 0;
        delete state.unavailable;
        if (!news.length) {
          state.mark = batch.mark;
          state.own = [];
          delete state.from;
        }
        state.checked = now;
        if (due) state.looked = due;
        return nothing(state);
      }
      if (
        !manual &&
        !plan.next &&
        !state.retry &&
        fresh.some((c) => c.time > now - QUIET && c.time <= now)
      )
        return nothing(state);

      const sub = await use.subscription(params, signal);
      signal.throwIfAborted();
      if (running || watch?.signal.aborted) return nothing(state);
      if (sub.device !== ctx.device.id) {
        if (sub.moves) {
          const from = await lookedElsewhere(ctx, sub, plan, now);
          if (from !== undefined && from > state.checked) {
            state.checked = from;
            state.from = from;
            state.mark = day(from);
            if (plan.previousSlot) state.looked = plan.previousSlot(from).day;
          }
        }
        return nothing(state);
      }
      const deviceLimit = await ctx.settings.get("dailyLimit");
      if (typeof deviceLimit !== "number" || !Number.isSafeInteger(deviceLimit) || deviceLimit < 1)
        throw new Unavailable(REASONS.limit);
      const limit = spent(state, plan, deviceLimit, sub.id);
      if (limit) {
        state.error = { ...limit, kind: "limit", ...(due && { skipped: due }) };
        delete state.retry;
        delete state.unavailable;
        return nothing(state, true);
      }
      if (running || signal.aborted || watch?.signal.aborted) return nothing(state);
      try {
        await use.check(contextOf(wish), signal);
      } catch (error) {
        signal.throwIfAborted();
        const message = error instanceof Error ? error.message : String(error);
        if (manual) throw new Unavailable(message);
        state.unavailable = { message, checkAt: Date.now() + HOUR };
        // The host saves the cursor only when the call succeeds. The next call shows the reason.
        return nothing(state, true);
      }
      delete state.unavailable;
      // The agent can also edit files outside the watched directory.
      const before = (await use.changes(ctx)).mark;
      if (running || signal.aborted || watch?.signal.aborted) return nothing(state);
      // A manual run of a timed routine without a watched folder counts as today's look so the regular slot does not repeat it.
      const attemptDue = manual && plan.next && !plan.when ? today : due;
      const begun: Attempt = {
        chinese: isChinese(wish),
        deviceLimit,
        id: randomUUID(),
        start: now,
        day: today,
        ...(attemptDue && { due: attemptDue }),
        mark: batch.mark,
        before,
        subscription: sub.id,
      };
      const inputs = new Set(news.map(version));
      const execute = async (parentSignal: AbortSignal) => {
        const timeout = AbortSignal.timeout(MINUTES * MINUTE);
        const stop = AbortSignal.any([timeout, parentSignal]);
        stop.throwIfAborted();
        const current = await ctx.resources.read(wish.uri);
        try {
          await requireAuthored(current, stop);
          checkWish(current, params, sub.id);
          const result = await use.work(
            ctx,
            current,
            news,
            stop,
            undefined,
            sub.repairs,
            state.waiting,
          );
          stop.throwIfAborted();
          return result;
        } catch (error) {
          if (timeout.aborted) throw new Error(FAILURES.late);
          throw error;
        }
      };

      if (manual) {
        const starts = ++device.starts;
        let result: Result;
        try {
          result = await execute(signal);
        } catch (error) {
          signal.throwIfAborted();
          result = { error: error instanceof Error ? error.message : String(error) };
        }
        const manualState: State = { ...state, count: state.count + 1, starts };
        const job: Run = { signal, attempt: begun, inputs, result };
        const {
          id,
          content,
          next: nextState,
        } = await record(ctx, use, manualState, begun, plan, uri, job, true);
        if (!content) {
          if ("error" in result) throw new Error(result.error);
          return nothing(nextState);
        }
        reports.set(key, { title: content.title, body: content.body, meta: content.meta });
        return { items: [{ id, version: begun.id }], cursor: nextState };
      }

      const until = watch!.signal;
      running = {
        signal: until,
        attempt: begun,
        inputs,
        start: () => execute(until),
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
