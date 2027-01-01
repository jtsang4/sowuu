import { createSubscriber } from "svelte/reactivity";
import { parseDate, relativeTime } from "./dates.ts";

/** What the user chose, or the language of the system. It stays the same while the page is there. */
export const locale: string =
  globalThis.document?.documentElement.lang || globalThis.navigator.language;
const chinese = locale.toLowerCase().startsWith("zh");
let dictionary = $state.raw<Record<string, string>>(
  chinese
    ? {
        Add: "添加",
        Cancel: "取消",
        Close: "关闭",
        Copied: "已复制",
        Copy: "复制",
        Active: "活跃",
        Archived: "已归档",
        Canceled: "已取消",
        Done: "已完成",
        "In progress": "进行中",
        Open: "待办",
        Overdue: "已逾期",
        "Show the rest ({n} characters)": "显示其余 {n} 个字符",
        Undo: "撤销",
        "just now": "刚刚",
        "not found": "找不到",
      }
    : {},
);

/** English text is its own key. What is there already stays, so an extension cannot rename the app. */
export function addTranslations(languages: Record<string, Record<string, string>>): void {
  if (chinese && languages.zh) dictionary = { ...languages.zh, ...dictionary };
}

/** Missing translations fall back to English. */
export function t(text: string, values: Record<string, string | number> = {}): string {
  const template = dictionary[text] ?? text;
  return template.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name] ?? ""));
}

const watchZone = createSubscriber((update) => {
  const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
  let last = zone();
  const check = () => {
    const next = zone();
    if (next === last) return;
    last = next;
    update();
  };
  const events = ["focus", "pointerdown", "keydown"];
  for (const event of events) window.addEventListener(event, check);
  return () => {
    for (const event of events) window.removeEventListener(event, check);
  };
});

/** Intl remembers the zone at creation. Keep a formatter until the person travels. */
export function localDateFormat(options: Intl.DateTimeFormatOptions) {
  const formatter = $derived.by(() => {
    watchZone();
    return new Intl.DateTimeFormat(locale, options);
  });
  return { format: (date: Date | number) => formatter.format(date) };
}

const day = localDateFormat({ month: "short", day: "numeric" });
const dayOfYear = localDateFormat({ year: "numeric", month: "short", day: "numeric" });
const clock = localDateFormat({ hour: "2-digit", minute: "2-digit", hour12: false });
const second = localDateFormat({
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});
const full = localDateFormat({ dateStyle: "medium", timeStyle: "short" });
const month = localDateFormat({ month: "long" });
const monthOfYear = localDateFormat({ year: "numeric", month: "long" });
const yearOnly = localDateFormat({ year: "numeric" });
const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });

const everyMinute = createSubscriber((update) => {
  const timer = setInterval(update, 60_000);
  return () => clearInterval(timer);
});
/** The present time. What shows it is shown again each minute, so that "today" is right after midnight too. */
export function now(): number {
  watchZone();
  everyMinute();
  return Date.now();
}
const thisYear = (date: Date) => date.getFullYear() === new Date(now()).getFullYear();
const today = (date: Date) => date.toDateString() === new Date(now()).toDateString();
const isLocalMidnight = (date: Date) =>
  date.getHours() === 0 &&
  date.getMinutes() === 0 &&
  date.getSeconds() === 0 &&
  date.getMilliseconds() === 0;

/**
 * Time for today, date for anything older. A date from frontmatter, such as `2027-01-31`, can also be "today",
 * "tomorrow", or "yesterday". Text that is no date stays as it is.
 */
export function shortDate(value: number | string): string {
  const read =
    typeof value === "string"
      ? parseDate(value)
      : { start: value, hasTime: true, precision: "time" as const };
  if (!read) return String(value);
  const date = new Date(read.start);
  if (typeof value === "number" && today(date) && isLocalMidnight(date))
    return relative.format(0, "day");
  if (read.precision === "year") return yearOnly.format(date);
  if (read.precision === "month") return monthName(read.start);
  if (read.hasTime && today(date)) return clock.format(date);
  if (typeof value === "string") {
    const midnight = (time: number) => new Date(time).setHours(0, 0, 0, 0);
    const days = Math.round((midnight(read.start) - midnight(now())) / 86_400_000);
    if (Math.abs(days) <= 1) return relative.format(days, "day");
    // Last December is clear without its year in January.
    if (Math.abs(days) < 180) return day.format(date);
  }
  return (thisYear(date) ? day : dayOfYear).format(date);
}

/** Tells versions apart that were made within a minute. */
export function exactTime(ms: number): string {
  const date = new Date(ms);
  return (today(date) ? second : full).format(date);
}

export const fullDate = (ms: number): string => full.format(ms);
export const longDay = (ms: number): string => dayOfYear.format(ms);
export const fullMonth = (ms: number): string => monthOfYear.format(ms);
export const yearName = (ms: number): string => yearOnly.format(ms);
export const monthName = (ms: number): string =>
  (thisYear(new Date(ms)) ? month : monthOfYear).format(ms);

export function ago(ms: number): string {
  return relativeTime(ms, now(), relative, t("just now"), shortDate);
}

export const count = (n: number): string => n.toLocaleString(locale);

export function fileSize(bytes: number): string {
  const units = ["B", "KB", "MB", "GB"];
  let unit = 0;
  let size = bytes;
  while (size >= 1000 && unit < 3) {
    size /= 1000;
    unit++;
  }
  return `${unit > 0 && size < 10 ? size.toFixed(1) : Math.round(size)} ${units[unit]}`;
}
