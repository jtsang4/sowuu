import zh from "./zh.ts";

const chinese = navigator.language.toLowerCase().startsWith("zh");

/** English text is its own key. Missing translations fall back to it. */
export function t(text: string, values: Record<string, string | number> = {}): string {
  const template = (chinese && (zh as Record<string, string>)[text]) || text;
  return template.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name] ?? ""));
}

const locale = navigator.language;
const sameYear = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" });
const otherYear = new Intl.DateTimeFormat(locale, {
  year: "numeric",
  month: "short",
  day: "numeric",
});
const time = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" });
const full = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });

/** Time for today, date for anything older. */
export function shortDate(ms: number): string {
  const [date, now] = [new Date(ms), new Date()];
  if (date.toDateString() === now.toDateString()) return time.format(date);
  return (date.getFullYear() === now.getFullYear() ? sameYear : otherYear).format(date);
}

export const fullDate = (ms: number): string => full.format(ms);

export function ago(ms: number): string {
  const minutes = Math.round((ms - Date.now()) / 60_000);
  if (minutes > -1) return t("just now");
  if (minutes > -60) return relative.format(minutes, "minute");
  if (minutes > -60 * 36) return relative.format(Math.round(minutes / 60), "hour");
  return relative.format(Math.round(minutes / 1440), "day");
}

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
