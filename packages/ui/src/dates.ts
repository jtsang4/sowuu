// What counts as a date in frontmatter. The core reads it here too, so that what a list calls overdue is the same everywhere.

export type DatePrecision = "year" | "month" | "day" | "time";

/** In milliseconds, on the clock of this device. */
export interface DateValue {
  start: number;
  /** When it has passed. A day, month, or year without a time lasts until its end. */
  end: number;
  hasTime: boolean;
  precision: DatePrecision;
}

const DAY = /^(\d{4}-\d\d-\d\d)(?:[T ](\d\d:\d\S*))?$/;
const MONTH = /^(\d{4})-(\d\d)$/;
const YEAR = /^(\d{4})$/;

/** Reads `2027`, `2027-03`, `2027-01-31`, or a day with a time, which is local unless it names a zone. Null for all else. */
export function parseDate(value: unknown): DateValue | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  const full = DAY.exec(trimmed);
  if (full) {
    const [, day, time] = full;
    const midnight = new Date(`${day}T00:00`);
    // `Date` makes a day in March of 30 February.
    if (midnight.getDate() !== Number(day!.slice(8))) return null;
    const start = time ? Date.parse(`${day}T${time}`) : midnight.getTime();
    if (Number.isNaN(start)) return null;
    return {
      start,
      end: time ? start : midnight.setHours(24),
      hasTime: time !== undefined,
      precision: time !== undefined ? "time" : "day",
    };
  }
  const ym = MONTH.exec(trimmed);
  if (ym) {
    const year = Number(ym[1]);
    const month = Number(ym[2]);
    if (month < 1 || month > 12) return null;
    const start = new Date(`${ym[1]}-${ym[2]}-01T00:00`).getTime();
    const next = new Date(start);
    next.setFullYear(year, month, 1);
    return { start, end: next.getTime(), hasTime: false, precision: "month" };
  }
  const y = YEAR.exec(trimmed);
  if (y) {
    const year = Number(y[1]);
    const start = new Date(`${y[1]}-01-01T00:00`).getTime();
    const next = new Date(start);
    next.setFullYear(year + 1, 0, 1);
    return { start, end: next.getTime(), hasTime: false, precision: "year" };
  }
  return null;
}

/** Relative text for both past and future times, falling back to a calendar date beyond 30 days. */
export function relativeTime(
  ms: number,
  now: number,
  relative: Intl.RelativeTimeFormat,
  justNow: string,
  fallback: (ms: number) => string,
): string {
  const minutes = Math.round((ms - now) / 60_000);
  const abs = Math.abs(minutes);
  if (abs < 1) return justNow;
  if (abs < 60) return relative.format(minutes, "minute");
  if (abs < 60 * 36) return relative.format(Math.round(minutes / 60), "hour");
  if (abs < 1440 * 30) return relative.format(Math.round(minutes / 1440), "day");
  return fallback(ms);
}
