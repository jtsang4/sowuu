import { homedir } from "node:os";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { Resource, Values } from "@sowuu/sdk";

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
export const MINUTE = 60_000;
export const QUIET = 5 * MINUTE;
export const DAY = 24 * 60 * MINUTE;

export function schedule({ at, days, when, limit = 6 }: Values) {
  if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1)
    throw new Error("The daily limit must be a positive whole number");
  if (!!at === !!when) throw new Error("Choose either --at 19:00 or --when <path>");
  const on = Array.isArray(days) ? days.map((d) => (d as string).toLowerCase()) : [];
  if (on.some((d) => !DAYS.includes(d))) throw new Error("Use days such as mon,wed,fri");
  if (when) {
    if (on.length) throw new Error("--days goes with --at");
    const raw = when as string;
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
    const path = parts.join("/").normalize();
    const whenChanged = `personal/${path}`;
    return {
      limit,
      when: whenChanged,
      previous: (before: number) => before - DAY,
      chinese: `下次会在 ${whenChanged} 有变化且连续五分钟未再改动时检查。`,
      text: `after five minutes without further changes under ${whenChanged}`,
    };
  }
  if (typeof at !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(at))
    throw new Error("Give a local time such as --at 19:00");
  const [hour, minute] = at.split(":").map(Number);
  const next = (after: number) => {
    if (!Number.isFinite(after)) throw new Error("Invalid time");
    const date = new Date(after);
    for (;;) {
      date.setHours(hour!, minute!, 0, 0);
      if (date.getTime() > after && (!on.length || on.includes(DAYS[date.getDay()]!)))
        return date.getTime();
      date.setDate(date.getDate() + 1);
    }
  };
  const previous = (before: number) => {
    if (!Number.isFinite(before)) throw new Error("Invalid time");
    let time = before - DAY;
    while (next(time) > before) time -= DAY;
    return next(time);
  };
  const weekdays = on.map((d) => "日一二三四五六"[DAYS.indexOf(d)]).join("、");
  const chinese = `检查时间为${weekdays ? "每周" + weekdays : "每天"} ${at}。`;
  return {
    limit,
    next,
    previous,
    chinese,
    text: `at ${at} ${on.length ? "on " + on.join(", ") : "every day"}`,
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

const two = (n: number) => String(n).padStart(2, "0");
export function day(time: number) {
  const date = new Date(time);
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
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
