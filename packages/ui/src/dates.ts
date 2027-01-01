/** Parsed ISO date value: either a whole calendar day or a timestamp with time of day. */
export interface ParsedIsoDate {
  kind: "day" | "time";
  /** Local calendar day as `YYYY-MM-DD`. */
  day: string;
  date: Date;
  ms: number;
  /** End of local day for `day` (23:59:59.999) or `ms` for `time`, for monotonic sorting. */
  sortMs: number;
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_PREFIX = /^(\d{4})-(\d{2})-(\d{2})T/;
const DAY_MS = 86_400_000;

const two = (n: number) => String(n).padStart(2, "0");

/** Local calendar day as `YYYY-MM-DD`. */
export function localDay(value: number | Date = new Date()): string {
  const date = value instanceof Date ? value : new Date(value);
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

function validCalendarDay(year: number, month: number, day: number): Date | null {
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null;
  }
  return date;
}

/** Parses an ISO date (`2027-01-31`) or timestamp (`2027-01-31T14:00:00Z`), or returns null. */
export function parseIsoDate(value: unknown): ParsedIsoDate | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  const dayMatch = DAY.exec(text);
  if (dayMatch) {
    const [, y, m, d] = dayMatch;
    const date = validCalendarDay(Number(y), Number(m), Number(d));
    if (!date) return null;
    const end = new Date(Number(y), Number(m) - 1, Number(d), 23, 59, 59, 999);
    return { kind: "day", day: text, date, ms: date.getTime(), sortMs: end.getTime() };
  }
  const timeMatch = DAY_PREFIX.exec(text);
  if (timeMatch) {
    const [, y, m, d] = timeMatch;
    if (!validCalendarDay(Number(y), Number(m), Number(d))) return null;
    const ms = Date.parse(text);
    if (Number.isNaN(ms)) return null;
    const date = new Date(ms);
    return { kind: "time", day: localDay(date), date, ms, sortMs: ms };
  }
  return null;
}

const utcDay = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());

/** Difference in whole local calendar days (`date` minus `now`). Immune to DST shifts. */
export function dayDiff(date: Date, now = new Date()): number {
  return Math.round((utcDay(date) - utcDay(now)) / DAY_MS);
}

/** Whether an ISO date or timestamp has already passed on the local clock. */
export function isPastDate(value: unknown, now = new Date()): boolean {
  const parsed = parseIsoDate(value);
  if (!parsed) return false;
  return parsed.kind === "day" ? parsed.day < localDay(now) : parsed.ms < now.getTime();
}

/** Whether an ISO date or timestamp falls on today's local calendar day. */
export function isTodayDate(value: unknown, now = new Date()): boolean {
  const parsed = parseIsoDate(value);
  return parsed !== null && parsed.day === localDay(now);
}

export interface ShortDateFormatters {
  clock: Intl.DateTimeFormat;
  day: Intl.DateTimeFormat;
  dayOfYear: Intl.DateTimeFormat;
  translate: (text: string) => string;
}

/**
 * Formats an epoch timestamp or ISO date string for compact lists and cards. Timestamps today show
 * their clock time; whole calendar days show Today, Tomorrow, Yesterday, or the short date without
 * a fake midnight time.
 */
export function formatShortDate(
  value: number | string,
  formatters: ShortDateFormatters,
  now = new Date(),
): string {
  const sameYear = (date: Date) => date.getFullYear() === now.getFullYear();
  const formatTimestamp = (ms: number) => {
    const date = new Date(ms);
    if (date.toDateString() === now.toDateString()) return formatters.clock.format(date);
    return (sameYear(date) ? formatters.day : formatters.dayOfYear).format(date);
  };
  if (typeof value === "number") return formatTimestamp(value);
  const parsed = parseIsoDate(value);
  if (!parsed) return value;
  if (parsed.kind === "time") return formatTimestamp(parsed.ms);
  const diff = dayDiff(parsed.date, now);
  if (diff === 0) return formatters.translate("Today");
  if (diff === 1) return formatters.translate("Tomorrow");
  if (diff === -1) return formatters.translate("Yesterday");
  return (sameYear(parsed.date) ? formatters.day : formatters.dayOfYear).format(parsed.date);
}
