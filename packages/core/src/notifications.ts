import type { ResourceSummary } from "@sowuu/sdk";
import type { DateValue } from "@sowuu/ui/dates";
import { z } from "zod";
import { lastOf } from "./dates.ts";
import { isWithin, pathOf } from "./names.ts";
import { Settings } from "./settings.ts";
import type { Store } from "./store.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
export const FRESH_ALERT = 24 * HOUR;
/** Long enough to do something about it, and late enough that most of it is done by then. */
const LEAD = 4 * HOUR;
/** So long somebody has to see it, before the next device or way says it. */
const STEP = 10 * MINUTE;
/** As the way of a notification: the app on a computer. All others are IDs of subscriptions. */
export const COMPUTER = "computer";

/** Per-path reminder setting. Older devices read only `on` and ignore the rest. */
const ruleSchema = z.object({
  on: z.boolean(),
  now: z.boolean().optional(),
  since: z.number().optional(),
  why: z.string().optional(),
});
export type NotificationRule = { path: string } & z.infer<typeof ruleSchema>;

const attemptSchema = z.object({ at: z.number(), error: z.string().optional() });
type Attempt = z.infer<typeof attemptSchema>;
/** By address: what the person has seen and was told on one device, of what ends then. */
export const notifiedSchema = z.record(
  z.string(),
  z.object({
    end: z.number(),
    seen: z.boolean().optional(),
    seenAt: z.number().optional(),
    /** The last attempt, by way. */
    said: z.record(z.string(), attemptSchema).default({}),
  }),
);
export type Notified = z.infer<typeof notifiedSchema>;

/** Something that the person has to see: before a deadline, or right away on a chosen path. */
export type Ending = Pick<ResourceSummary, "uri" | "revision" | "title" | "updated"> & {
  date?: DateValue;
  end: number;
  immediate?: string;
  /** Earliest time when seeing this item cancels its reminder. */
  seenAfter?: number;
};
export interface Notification {
  title: string;
  text: string;
}

const wordsFor = (language: string) =>
  language.startsWith("zh")
    ? {
        deadline: (today: boolean, clock: string) =>
          `${today ? "今天" : "明天"}${clock ? " " + clock : ""} 截止`,
        fresh: "有新内容",
        more: (n: number) => ` · 另有 ${n} 项`,
        hidden: "有事项即将截止",
        hiddenNew: "有新内容",
        title: "周五能让水管工上门吗？",
        text: "维修期间要停水两小时。",
        test: "测试提醒",
        confirm: (name: string, number: string) =>
          `${name} 能看到这些内容。确认接收提醒，请在 Sowuu 中输入 ${number}`,
      }
    : {
        deadline: (today: boolean, clock: string) =>
          `Due ${today ? "today" : "tomorrow"}${clock ? " at " + clock : ""}`,
        fresh: "New",
        more: (n: number) => ` · ${n} more`,
        hidden: "A deadline is approaching",
        hiddenNew: "Something new arrived",
        title: "Can the plumber come on Friday?",
        text: "The water will be off for two hours.",
        test: "Test reminder",
        confirm: (name: string, number: string) =>
          `${name} can read these reminders. To turn them on, enter this code in Sowuu: ${number}`,
      };

/**
 * Decides when a person who does not look at Sowuu is told about something: shortly before a deadline, or right away
 * for a path the person chose in their own words. Agents and extensions cannot declare urgency.
 */
export class Notifications {
  readonly #store: Store;
  readonly #rules: Settings<z.infer<typeof ruleSchema>>;
  readonly #endings: () => Ending[];
  readonly #others: () => Notified[];
  readonly #onChange: () => void;

  constructor(
    store: Store,
    endings: () => Ending[],
    others: () => Notified[],
    onChange: () => void,
  ) {
    this.#store = store;
    this.#rules = new Settings(store, "notify", ruleSchema);
    this.#endings = endings;
    this.#others = others;
    this.#onChange = onChange;
  }

  /** What this device tells the others. Until the day is over, it also says how much it was. */
  get own(): Notified {
    const all = this.#store.db.kv<Notified>("notified") ?? {};
    const today = midnight();
    return Object.fromEntries(Object.entries(all).filter(([, { end }]) => end > today));
  }

  /** What the person decided about types and single resources, the most exact one first. */
  rules(): NotificationRule[] {
    return [...this.#rules.all()]
      .map(([path, rule]) => ({ path, ...rule }))
      .sort((a, b) => b.path.length - a.path.length || (a.path < b.path ? -1 : 1));
  }

  isOn(path: string, rules = this.rules()): boolean {
    return rules.find((rule) => isWithin(path, rule.path))?.on ?? true;
  }

  immediateOf(path: string, rules = this.rules()): NotificationRule | undefined {
    const rule = rules.find((entry) => isWithin(path, entry.path));
    return rule?.on && rule.now ? rule : undefined;
  }

  decide(path: string, on: boolean, immediate?: { now: boolean; why?: string }): void {
    const current = this.#rules.get(path);
    if (immediate?.now) {
      const why = immediate.why?.trim() || current?.why;
      const since = current?.now ? (current.since ?? Date.now()) : Date.now();
      return this.#rules.set(path, { on: true, now: true, since, ...(why && { why }) });
    }
    if (current) this.#rules.delete(path);
    if (this.isOn(path) !== on) this.#rules.set(path, { on });
  }

  see(revisions: string[]): void {
    const now = Date.now();
    const reports = this.reports();
    const unseen = this.#endings().filter(
      (item) =>
        revisions.includes(item.revision) &&
        (item.seenAfter === undefined || now >= item.seenAfter) &&
        !this.about(item, reports).seen,
    );
    if (unseen.length > 0) this.#note(unseen, { seen: true });
  }

  /** Keep what the person already saw or received when this device removes another one. */
  remember(report?: Notified) {
    if (!report) return;
    const own = this.own;
    for (const item of this.#endings()) {
      const { uri, end } = item;
      if (report[uri]?.end !== end) continue;
      const { seen, seenAt, said } = this.about(item, [own, report]);
      const delivered = [...said].filter(([, attempt]) => !attempt.error);
      if (seen || delivered.length)
        own[uri] = {
          end,
          ...(seen && { seen }),
          ...(seenAt !== undefined && { seenAt }),
          said: Object.fromEntries(delivered),
        };
    }
    this.#store.db.setKv("notified", own);
    this.#onChange();
  }

  reports() {
    return [this.own, ...this.#others()];
  }

  /** What all devices know about it. Without `end`, uses any active record for `uri`. */
  about(
    { uri, end, seenAfter }: { uri: string; end?: number; seenAfter?: number },
    reports: Notified[],
  ) {
    const known = reports.flatMap((all) => {
      const entry = all[uri];
      return entry && (end === undefined || entry.end === end) ? [entry] : [];
    });
    const said = new Map<string, Attempt>();
    for (const [way, attempt] of known.flatMap((entry) => Object.entries(entry.said))) {
      const other = said.get(way);
      // What arrived counts, whatever failed elsewhere.
      if (!other || (other.error && (!attempt.error || attempt.at > other.at)))
        said.set(way, attempt);
    }
    const qualifying = known.filter(
      ({ seen, seenAt }) =>
        seen && (seenAfter === undefined || seenAt === undefined || seenAt >= seenAfter),
    );
    const seenAt = qualifying.reduce<number | undefined>(
      (latest, entry) =>
        entry.seenAt === undefined
          ? latest
          : latest === undefined
            ? entry.seenAt
            : Math.max(latest, entry.seenAt),
      undefined,
    );
    return { seen: qualifying.length > 0, seenAt, said };
  }

  /** Read each report and the rules once for the whole batch. */
  pending() {
    const reports = this.reports();
    const rules = this.rules();
    const waiting = this.#endings().flatMap((item) => {
      const { seen, said } = this.about(item, reports);
      return !seen && this.isOn(barePath(item.uri), rules) ? [{ ...item, said }] : [];
    });
    return { waiting, reports };
  }

  /** One ten-minute turn at a time, including when several devices wake up late together. */
  due(
    way: string,
    { waiting, reports } = this.pending(),
    turn?: { place: number; of: number },
  ): Ending[] {
    const now = Date.now();
    const times = new Set<number>();
    const today = midnight();
    for (const report of reports) {
      for (const { said } of Object.values(report)) {
        const attempt = said[way];
        if (attempt && !attempt.error && attempt.at >= today && attempt.at <= now)
          times.add(attempt.at);
      }
    }
    if (now < Math.max(...times) + HOUR * 2 ** (times.size - 1)) return [];
    const tomorrowNoon = new Date(now).setHours(24 + 12, 0, 0, 0);
    return waiting.filter(({ uri, end, immediate, said }) => {
      if (!immediate && end >= tomorrowNoon) return false;
      const own = reports[0]![uri];
      const tried = own?.end === end ? own.said[way] : undefined;
      for (const [id, attempt] of said)
        if (!attempt.error && (!turn || id !== COMPUTER)) return false;
      const desktop = said.get(COMPUTER);
      const after = desktop && !desktop.error && desktop.at <= now ? desktop.at : 0;
      const written = this.#store.head(pathOf(uri))?.time ?? 0;
      const start = reminderAt(
        end,
        written <= now ? written : 0,
        now,
        turn ? after : undefined,
        Boolean(immediate),
      );
      if (!turn) return !tried && now >= start;
      if (tried && tried.at <= now && now < tried.at + STEP * turn.of) return false;
      const slot = Math.floor((now - start) / STEP);
      return slot >= 0 && slot % turn.of === turn.place;
    });
  }

  said(items: Ending[], way: string, error?: string): void {
    if (items.length === 0) return;
    this.#note(items, { way, attempt: { at: Date.now(), ...(error && { error }) } });
  }

  compose(items: Ending[], language: string, shows: unknown): Notification {
    const first = items[0]!;
    const words = wordsFor(language);
    const day = first.date && new Date(lastOf(first.date));
    const today = day?.toDateString() === new Date(Date.now()).toDateString();
    const time = first.date?.hasTime
      ? day!.toLocaleTimeString("en-GB", { timeStyle: "short" })
      : "";
    const lead = first.date ? words.deadline(today, time) : words.fresh;
    const body = shows === "all" ? this.#store.read(first.uri)?.body.trim() : "";
    const text = body
      ?.replace(/^# (.*?)(?:\n|$)/, (line, heading) => (heading === first.title ? "" : line))
      .trim();
    const more = items.length > 1 ? words.more(items.length - 1) : "";
    return {
      title: shows === "nothing" ? (first.date ? words.hidden : words.hiddenNew) : first.title,
      text: [lead + more, text].filter(Boolean).join("\n"),
    };
  }

  example(shows: unknown, language: string, readers: string, number: string): Notification {
    const words = wordsFor(language);
    return {
      title: words.test + " · " + (shows === "nothing" ? words.hidden : words.title),
      text: [
        words.deadline(true, "18:00"),
        shows === "all" && words.text,
        words.confirm(readers, number),
      ]
        .filter(Boolean)
        .join("\n"),
    };
  }

  #note(items: Ending[], news: { seen: true } | { way: string; attempt: Attempt }): void {
    const all = this.own;
    const now = Date.now();
    for (const { uri, end } of items) {
      const entry = all[uri]?.end === end ? all[uri] : { end, said: {} };
      all[uri] =
        "seen" in news
          ? { ...entry, seen: true, seenAt: now }
          : { ...entry, said: { ...entry.said, [news.way]: news.attempt } };
    }
    this.#store.db.setKv("notified", all);
    this.#onChange();
  }
}

/** Calendar hours follow the person's zone, even on nights when the clocks change. */
function reminderAt(
  end: number,
  written: number,
  now: number,
  desktop?: number,
  isImmediate = false,
): number {
  const morning = new Date(now);
  const hour = morning.getHours();
  if (hour >= 22 || hour < 8) {
    if (hour >= 22) morning.setDate(morning.getDate() + 1);
    if (!isImmediate && end >= morning.setHours(10, 0, 0, 0)) return Infinity;
    const seven = morning.setHours(7, 0, 0, 0);
    if (written < morning.setHours(22 - 24, 0, 0, 0)) return Infinity;
    const ready = isImmediate ? written + MINUTE : written;
    if (desktop === undefined) return ready;
    return Math.max(seven, Math.max(ready, desktop) + STEP);
  }

  const due = new Date(end - LEAD);
  const at = due.getHours();
  let start = isImmediate ? written + MINUTE : Math.max(due.getTime(), written + MINUTE);
  if (!isImmediate && (at >= 22 || at < 8)) {
    if (at < 8) due.setDate(due.getDate() - 1);
    start = Math.max(written + (hour >= 20 ? 0 : MINUTE), due.setHours(20, 0, 0, 0));
  }
  if (desktop === undefined) return start;
  const phone = Math.max(start, desktop) + STEP;
  return Math.min(phone, new Date(phone).setHours(21, 59, 0, 0));
}

const midnight = () => new Date(Date.now()).setHours(0, 0, 0, 0);
/** As the ID of a type, which says nothing about the space. */
export const barePath = (uri: string): string => pathOf(uri).split("/").slice(1).join("/");
