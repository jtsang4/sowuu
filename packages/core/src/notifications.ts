import type { NotifierMessage } from "@sowuu/sdk";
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
  type: string;
  title: string;
  /** When somebody wrote the present version. */
  written: number;
  date: { start: number; end: number; hasTime: boolean };
}
export interface Notification {
  /** All that it is about. The first one is in the title. */
  uris: string[];
  title: string;
  /** One line that says how long there is time, and how many more there are. */
  until: string;
  /** What the first one says. */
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
    return Object.fromEntries(Object.entries(all).filter(([, { end }]) => end > midnight()));
  }

  /** What the person decided about types and single resources, the most exact one first. */
  rules(): { path: string; on: boolean }[] {
    return [...this.#rules.all()]
      .map(([path, { on }]) => ({ path, on }))
      .sort((a, b) => b.path.length - a.path.length || (a.path < b.path ? -1 : 1));
  }

  isOn(path: string): boolean {
    return this.rules().find((rule) => isWithin(path, rule.path))?.on ?? true;
  }

  /** `path` has no space in front, like the ID of a type. */
  decide(path: string, on: boolean): void {
    if (this.#rules.get(path)) this.#rules.delete(path);
    if (this.isOn(path) !== on) this.#rules.set(path, { on });
  }

  see(uris: string[]): void {
    const unseen = this.#endings().filter(
      (item) => uris.includes(item.uri) && !this.about(item).seen,
    );
    if (unseen.length > 0) this.#note(unseen, { seen: true });
  }

  /** What all devices know about it. */
  about({ uri, date }: Pick<Ending, "uri" | "date">) {
    const known = [this.own, ...this.#others()].flatMap((all) => {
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

  /** What the person still does not know. */
  unseen(): Ending[] {
    return this.#endings().filter(
      (item) => !this.about(item).seen && this.isOn(barePath(item.uri)),
    );
  }

  /**
   * What there is to say now. The app on a computer comes first. Of all others, each waits for its turn after that,
   * so that a sleeping device or a broken service only costs time. Whatever failed here waits for a whole round.
   */
  due(way: string, turn?: { place: number; of: number }): Ending[] {
    const now = Date.now();
    if (this.#isTooSoon(way, now)) return [];
    return this.unseen().filter((item) => {
      const { said } = this.about(item);
      const own = this.own[item.uri];
      const tried = own?.end === item.date.end ? own.said[way] : undefined;
      const start = startOf(item);
      if (!turn) return now >= start && !tried && !arrived(said);
      const onComputer = said.get(COMPUTER)?.at ?? 0;
      said.delete(COMPUTER);
      if (arrived(said)) return false;
      const next = tried && tried.at + STEP * turn.of;
      return now >= (next ?? Math.max(start, onComputer) + STEP * (turn.place + 1));
    });
  }

  said(items: Ending[], way: string, error?: string): void {
    if (items.length === 0) return;
    this.#note(items, { way, attempt: { at: Date.now(), ...(error && { error }) } });
  }

  compose(items: Ending[], language: string): Notification {
    const [first, ...others] = items as [Ending, ...Ending[]];
    const words = wordsFor(language);
    const { start, hasTime } = first.date;
    const day = new Date(start);
    const isToday = day.toDateString() === new Date().toDateString();
    const time = day.toLocaleTimeString("en-GB", { timeStyle: "short" });
    const until = hasTime ? words.until(time, isToday) : words.day(isToday);
    return {
      uris: items.map(({ uri }) => uri),
      title: first.title,
      until: until + (others.length > 0 ? words.more(others.length) : ""),
      text:
        this.#store
          .read(first.uri)
          ?.body.replace(/^\s*# .*\n/, "")
          .trim() ?? "",
    };
  }

  /** Leaves out what the person does not want to leave their devices. */
  within({ title, until, text }: NotifierMessage, shows: unknown, language: string) {
    if (shows === "all") return { title, until, text };
    return { title: shows === "nothing" ? wordsFor(language).hidden : title, until, text: "" };
  }

  /** Looks as a real one will, and says the rest below. */
  example(shows: unknown, language: string, readers: string, number: string) {
    const words = wordsFor(language);
    const until = words.until("18:00", true);
    const message = this.within({ title: words.title, until, text: words.text }, shows, language);
    const about = [words.about, words.readers(readers), words.number(number)].join("\n");
    return { ...message, text: [message.text, about].filter(Boolean).join("\n\n") };
  }

  /** Each message of a day makes the next one wait twice as long, or ten agents would ring all day. */
  #isTooSoon(way: string, now: number): boolean {
    const said = Object.values(this.own).flatMap((entry) => entry.said[way] ?? []);
    const times = new Set(said.flatMap(({ at, error }) => (error || at < midnight() ? [] : [at])));
    return now < Math.max(...times) + HOUR * 2 ** (times.size - 1);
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

/** Whoever is at the Overview sees something new there first. */
const startOf = ({ date, written }: Ending) => Math.max(date.end - LEAD, written + MINUTE);
const midnight = () => new Date().setHours(0, 0, 0, 0);
const arrived = (said: Map<string, Attempt>) => [...said.values()].some(({ error }) => !error);
/** As the ID of a type, which says nothing about the space. */
export const barePath = (uri: string): string => pathOf(uri).split("/").slice(1).join("/");
