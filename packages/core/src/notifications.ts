import { z } from "zod";
import { isWithin, pathOf } from "./names.ts";
import { Settings } from "./settings.ts";
import type { Store } from "./store.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Long enough to do something about it, and late enough that most of it is done by then. */
const LEAD = 4 * HOUR;
/** So long somebody has to see it, before the next device or way says it. */
const STEP = 10 * MINUTE;
/** As the way of a notification: the app on a computer. All others are IDs of subscriptions. */
export const COMPUTER = "computer";

const attemptSchema = z.object({ at: z.number(), error: z.string().optional() });
type Attempt = z.infer<typeof attemptSchema>;
/** By address: what the person has seen and was told on one device, of what ends then. */
export const notifiedSchema = z.record(
  z.string(),
  z.object({
    end: z.number(),
    seen: z.boolean().optional(),
    /** The last attempt, by way. */
    said: z.record(z.string(), attemptSchema).default({}),
  }),
);
export type Notified = z.infer<typeof notifiedSchema>;

/** Something that the person has to see, and after this it is of no use. */
export interface Ending {
  uri: string;
  revision: string;
  title: string;
  /** When somebody wrote the present version. */
  written: number;
  date: { start: number; end: number; hasTime: boolean };
}
export interface Notification {
  title: string;
  text: string;
}

const wordsFor = (language: string) => (language.startsWith("zh") ? WORDS.zh : WORDS.en);
const WORDS = {
  en: {
    until: (time: string, isToday: boolean) => `Until ${time}${isToday ? "" : " tomorrow"}`,
    day: (isToday: boolean) => (isToday ? "Until the end of today" : "Until the end of tomorrow"),
    more: (n: number) => `, and ${n} more`,
    hidden: "Something waits for you",
    title: "Can the plumber come on Friday?",
    text: "It takes two hours, and the water is off meanwhile.",
    about: "This is an example of how Sowuu tells you what ends soon.",
    readers: (names: string) => `${names} can read this.`,
    number: (number: string) => `Your number for Sowuu: ${number}`,
  },
  zh: {
    until: (time: string, isToday: boolean) => `${isToday ? "今天" : "明天"} ${time} 截止`,
    day: (isToday: boolean) => (isToday ? "今天之内" : "明天之内"),
    more: (n: number) => `，另有 ${n} 项`,
    hidden: "有一件事在等你",
    title: "水管工周五可以来吗？",
    text: "需要两个小时，期间停水。",
    about: "这是一个示例：快要截止的事，Sowuu 会这样告诉你。",
    readers: (names: string) => `${names} 能读到这些内容。`,
    number: (number: string) => `在 Sowuu 中输入的数字：${number}`,
  },
};

/**
 * Decides when a person who does not look at Sowuu is told about something: once, shortly before it is of no use any
 * more, and only if they have not seen it on any device. An agent can only give a date. It cannot say that it is urgent.
 */
export class Notifications {
  readonly #store: Store;
  readonly #rules: Settings<{ on: boolean }>;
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
    this.#rules = new Settings(store, "notify", z.object({ on: z.boolean() }));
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
  rules(): { path: string; on: boolean }[] {
    return [...this.#rules.all()]
      .map(([path, { on }]) => ({ path, on }))
      .sort((a, b) => b.path.length - a.path.length || (a.path < b.path ? -1 : 1));
  }

  isOn(path: string, rules = this.rules()): boolean {
    return rules.find((rule) => isWithin(path, rule.path))?.on ?? true;
  }

  /** `path` has no space in front, like the ID of a type. */
  decide(path: string, on: boolean): void {
    if (this.#rules.get(path)) this.#rules.delete(path);
    if (this.isOn(path) !== on) this.#rules.set(path, { on });
  }

  see(revisions: string[]): void {
    const reports = this.reports();
    const unseen = this.#endings().filter(
      (item) => revisions.includes(item.revision) && !this.about(item, reports).seen,
    );
    if (unseen.length > 0) this.#note(unseen, { seen: true });
  }

  reports() {
    return [this.own, ...this.#others()];
  }

  /** What all devices know about it. */
  about({ uri, date }: Pick<Ending, "uri" | "date">, reports: Notified[]) {
    const known = reports.flatMap((all) => {
      const entry = all[uri];
      return entry?.end === date.end ? [entry] : [];
    });
    const said = new Map<string, Attempt>();
    for (const [way, attempt] of known.flatMap((entry) => Object.entries(entry.said))) {
      const other = said.get(way);
      // What arrived counts, whatever failed elsewhere.
      if (!other || (other.error && (!attempt.error || attempt.at > other.at)))
        said.set(way, attempt);
    }
    return { seen: known.some(({ seen }) => seen), said };
  }

  /** Read each report and the rules once for the whole batch. */
  unseen(reports = this.reports()) {
    const rules = this.rules();
    return this.#endings().flatMap((item) => {
      const { seen, said } = this.about(item, reports);
      return !seen && this.isOn(barePath(item.uri), rules) ? [{ ...item, said }] : [];
    });
  }

  /** One ten-minute turn at a time, including when several devices wake up late together. */
  due(way: string, turn?: { place: number; of: number }): Ending[] {
    const now = Date.now();
    const reports = this.reports();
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
    return this.unseen(reports).filter(({ uri, date, written, said }) => {
      const own = reports[0]![uri];
      const tried = own?.end === date.end ? own.said[way] : undefined;
      const start = Math.max(date.end - LEAD, written <= now ? written + MINUTE : 0);
      if (!turn) return now >= start && !tried && !arrived(said);
      const desktop = said.get(COMPUTER);
      said.delete(COMPUTER);
      if (arrived(said)) return false;
      if (tried && tried.at <= now && now < tried.at + STEP * turn.of) return false;
      const after =
        desktop && !desktop.error && desktop.at <= now ? Math.max(start, desktop.at) : start;
      const slot = Math.floor((now - after) / STEP) - 1;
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
    const day = new Date(first.date.start);
    const today = day.toDateString() === new Date(Date.now()).toDateString();
    const time = day.toLocaleTimeString("en-GB", { timeStyle: "short" });
    const until = first.date.hasTime ? words.until(time, today) : words.day(today);
    const body =
      shows === "all" &&
      this.#store
        .read(first.uri)
        ?.body.replace(/^\s*# .*\n/, "")
        .trim();
    const more = items.length > 1 ? words.more(items.length - 1) : "";
    return {
      title: shows === "nothing" ? words.hidden : first.title,
      text: [until + more, body].filter(Boolean).join("\n"),
    };
  }

  example(shows: unknown, language: string, readers: string, number: string): Notification {
    const words = wordsFor(language);
    const about = [words.about, words.readers(readers), words.number(number)].join("\n");
    return {
      title: shows === "nothing" ? words.hidden : words.title,
      text: [words.until("18:00", true), shows === "all" && words.text, about]
        .filter(Boolean)
        .join("\n"),
    };
  }

  #note(items: Ending[], news: { seen: true } | { way: string; attempt: Attempt }): void {
    const all = this.own;
    for (const { uri, date } of items) {
      const entry = all[uri]?.end === date.end ? all[uri] : { end: date.end, said: {} };
      all[uri] =
        "seen" in news
          ? { ...entry, seen: true }
          : { ...entry, said: { ...entry.said, [news.way]: news.attempt } };
    }
    this.#store.db.setKv("notified", all);
    this.#onChange();
  }
}

const midnight = () => new Date(Date.now()).setHours(0, 0, 0, 0);
const arrived = (said: Map<string, Attempt>) => [...said.values()].some(({ error }) => !error);
/** As the ID of a type, which says nothing about the space. */
export const barePath = (uri: string): string => pathOf(uri).split("/").slice(1).join("/");
