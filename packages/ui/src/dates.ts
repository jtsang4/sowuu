// What counts as a date in frontmatter. The core reads it here too, so that what a list calls overdue is the same everywhere.

/** In milliseconds, on the clock of this device. */
export interface DateValue {
  start: number;
  /** When it has passed. A day without a time lasts until midnight. */
  end: number;
  hasTime: boolean;
}

/** Reads `2027-01-31`, or the same with a time, which is local unless it names a zone. Null for all else. */
export function parseDate(value: unknown): DateValue | null {
  if (typeof value !== "string") return null;
  const [, day, time] = /^(\d{4}-\d\d-\d\d)(?:[T ](\d\d:\d\S*))?$/.exec(value.trim()) ?? [];
  if (!day) return null;
  const midnight = new Date(`${day}T00:00`);
  // `Date` makes a day in March of 30 February.
  if (midnight.getDate() !== Number(day.slice(8))) return null;
  const start = time ? Date.parse(`${day}T${time}`) : midnight.getTime();
  if (Number.isNaN(start)) return null;
  return { start, end: time ? start : midnight.setHours(24), hasTime: time !== undefined };
}

const ZONED = /(?:[Zz]|[+-]\d\d:?\d\d)$/;

/** A valid calendar day without a time, such as `2027-03-05`. Null for all else. */
export function calendarDay(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  const parsed = parseDate(trimmed);
  return parsed && !parsed.hasTime ? trimmed : null;
}

/** Local epoch start for a date or time without a time zone, read in the current zone. */
export function zonelessStart(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (ZONED.test(trimmed)) return null;
  return parseDate(trimmed)?.start ?? null;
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
