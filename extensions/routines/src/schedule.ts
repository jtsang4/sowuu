import { homedir } from "node:os";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { Resource, Values } from "@sowuu/sdk";

export const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const DAY_BY_LOWER = new Map<string, (typeof DAYS)[number]>(
  DAYS.map((name) => [name.toLowerCase(), name]),
);
export const MINUTE = 60_000;
export const QUIET = 5 * MINUTE;
export const DAY = 24 * 60 * MINUTE;
export type Slot = { day: string; time: number };

const two = (n: number) => String(n).padStart(2, "0");
const formatDay = (y: number, m: number, d: number) => `${y}-${two(m + 1)}-${two(d)}`;
export const isDay = (value: unknown): value is string =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
const parseDay = (ymd: string): [number, number, number] => {
  const [y, m, d] = ymd.split("-").map(Number);
  return [y!, m! - 1, d!];
};
const shiftDay = (y: number, m: number, d: number, delta: number): [number, number, number] => {
  const u = new Date(Date.UTC(y, m, d + delta));
  return [u.getUTCFullYear(), u.getUTCMonth(), u.getUTCDate()];
};
/** Calendar days from `fromDay` to `toDay`, unaffected by summer time. */
export function daysBetween(fromDay: string, toDay: string): number {
  const [y1, m1, d1] = parseDay(fromDay);
  const [y2, m2, d2] = parseDay(toDay);
  return (Date.UTC(y2, m2, d2) - Date.UTC(y1, m1, d1)) / DAY;
}
/** Last millisecond of a local calendar day. */
export function endOfDay(ymd: string): number {
  const [y, m, d] = parseDay(ymd);
  return new Date(y, m, d, 23, 59, 59, 999).getTime();
}

/** The directory to watch, in one form for all the ways to name it. */
function pathOf(raw: string): string {
  const parts = raw.startsWith("sowuu://")
    ? raw
        .slice("sowuu://".length)
        .split("#")[0]!
        .split("/")
        .map((s) => decodeURIComponent(s))
    : raw.split("/");
  if (parts[0] === "personal") parts.shift();
  if (parts.at(-1) === "") parts.pop();
  if (
    !parts.length ||
    parts[0] === "system" ||
    parts.some((s) => !s || s === "." || s === ".." || /[\\/]/.test(s))
  )
    throw new Error("Give a type or a directory in your personal context for --when");
  return `personal/${parts.join("/").normalize()}`;
}

export function schedule({ at, days, when, limit = 6 }: Values) {
  if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1)
    throw new Error("The daily limit must be a positive whole number");
  if (!at && !when) throw new Error("Choose --at 19:00, --when <path> or both");
  const parsed = Array.isArray(days)
    ? days.map((d) => DAY_BY_LOWER.get(String(d).toLowerCase()))
    : [];
  if (parsed.some((d) => d === undefined)) throw new Error("Use days such as mon,wed,fri");
  const on = [...new Set(parsed as (typeof DAYS)[number][])];
  if (on.length && !at) throw new Error("--days goes with --at");
  const watched = when ? pathOf(when as string) : undefined;
  if (!at) {
    return {
      limit,
      when: watched,
      previous: (before: number) => before - DAY,
      chinese: `下次会在 ${watched} 有变化且连续五分钟未再改动时检查。`,
      text: `after five minutes without further changes under ${watched}`,
    };
  }
  if (typeof at !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(at))
    throw new Error("Give a local time such as --at 19:00");
  const [hour, minute] = at.split(":").map(Number);
  const ok = (y: number, m: number, d: number) =>
    !on.length || on.includes(DAYS[new Date(Date.UTC(y, m, d)).getUTCDay()]!);
  const atDay = (y: number, m: number, d: number): Slot => ({
    day: formatDay(y, m, d),
    time: new Date(y, m, d, hour!, minute!, 0, 0).getTime(),
  });
  const afterDay = (ymd: string): Slot => {
    let [y, m, d] = parseDay(ymd);
    for (;;) {
      [y, m, d] = shiftDay(y, m, d, 1);
      if (ok(y, m, d)) return atDay(y, m, d);
    }
  };
  const nextSlot = (after: number): Slot => {
    if (!Number.isFinite(after)) throw new Error("Invalid time");
    const dt = new Date(after);
    // Start a day earlier in case a spring-forward transition across midnight pushed yesterday's time into today.
    let [y, m, d] = shiftDay(dt.getFullYear(), dt.getMonth(), dt.getDate(), -1);
    for (;;) {
      if (ok(y, m, d)) {
        const hit = atDay(y, m, d);
        if (hit.time > after) return hit;
      }
      [y, m, d] = shiftDay(y, m, d, 1);
    }
  };
  const previousSlot = (before: number): Slot => {
    if (!Number.isFinite(before)) throw new Error("Invalid time");
    const dt = new Date(before);
    let [y, m, d] = shiftDay(dt.getFullYear(), dt.getMonth(), dt.getDate(), 1);
    for (;;) {
      if (ok(y, m, d)) {
        const hit = atDay(y, m, d);
        if (hit.time <= before) return hit;
      }
      [y, m, d] = shiftDay(y, m, d, -1);
    }
  };
  const next = (after: number) => nextSlot(after).time;
  const previous = (before: number) => previousSlot(before).time;
  const weekdays = on.map((d) => "日一二三四五六"[DAYS.indexOf(d)]).join("、");
  const chinese = `检查时间为${weekdays ? "每周" + weekdays : "每天"} ${at}${watched ? `，${watched} 有变化才启动 Agent` : ""}。`;
  const condition = watched ? `, if something has changed under ${watched}` : "";
  return {
    limit,
    days: on,
    when: watched,
    next,
    previous,
    nextSlot,
    previousSlot,
    afterDay,
    chinese,
    text: `at ${at} ${on.length ? "on " + on.join(", ") : "every day"}${condition}`,
  };
}

export function directory(root: string, path: string) {
  if (!isAbsolute(path) && !/^(~|\.\.?)([\\/]|$)/.test(path)) return path;
  const below = relative(root, resolve(path.replace(/^~(?=[\\/])/, homedir())));
  if (!below.startsWith("personal" + sep))
    throw new Error("Choose a directory in your personal context");
  return below
    .split(sep)
    .join("/")
    .replace(/\/index\.md$/, "");
}

export function day(time: number) {
  const date = new Date(time);
  return formatDay(date.getFullYear(), date.getMonth(), date.getDate());
}

export function local(time: number) {
  const date = new Date(time);
  return `${day(time)} ${two(date.getHours())}:${two(date.getMinutes())}`;
}

/** All that the agent gets as an instruction, as the person reads it. They approve this, and the subscription keeps it. */
export function wordsOf({ title, body }: Pick<Resource, "title" | "body">) {
  const text = body.trim();
  return text.replace(/^#+ +/, "").startsWith(title) ? text : `${title}\n\n${text}`.trim();
}

/** Lines can be broken in another way after the words went through a form or a command. */
export function isApproved(wish: Pick<Resource, "title" | "body">, { approved }: Values) {
  const plain = (text: string) => text.trim().split(/\s+/).join(" ");
  return typeof approved === "string" && plain(approved) === plain(wordsOf(wish));
}
