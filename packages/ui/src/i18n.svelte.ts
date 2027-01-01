import { formatShortDate } from "./dates.ts";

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
        Today: "今天",
        Tomorrow: "明天",
        Undo: "撤销",
        Yesterday: "昨天",
        "just now": "刚刚",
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

const format = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, options);
const day = format({ month: "short", day: "numeric" });
const dayOfYear = format({ year: "numeric", month: "short", day: "numeric" });
const clock = format({ hour: "2-digit", minute: "2-digit", hour12: false });
const second = format({
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});
const full = format({ dateStyle: "medium", timeStyle: "short" });
const month = format({ month: "long" });
const monthOfYear = format({ year: "numeric", month: "long" });
const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });

const thisYear = (date: Date) => date.getFullYear() === new Date().getFullYear();
const today = (date: Date) => date.toDateString() === new Date().toDateString();

/** Time for today on timestamps; Today / Tomorrow / Yesterday or date for calendar day strings. */
export function shortDate(value: number | string): string {
  return formatShortDate(value, { clock, day, dayOfYear, translate: t });
}

/** Tells versions apart that were made within a minute. */
export function exactTime(ms: number): string {
  const date = new Date(ms);
  return (today(date) ? second : full).format(date);
}

export const fullDate = (ms: number): string => full.format(ms);
export const longDay = (ms: number): string => dayOfYear.format(ms);
export const monthName = (ms: number): string =>
  (thisYear(new Date(ms)) ? month : monthOfYear).format(ms);

export function ago(ms: number): string {
  const minutes = Math.round((ms - Date.now()) / 60_000);
  if (minutes > -1) return t("just now");
  if (minutes > -60) return relative.format(minutes, "minute");
  if (minutes > -60 * 36) return relative.format(Math.round(minutes / 60), "hour");
  if (minutes > -1440 * 30) return relative.format(Math.round(minutes / 1440), "day");
  return shortDate(ms);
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
