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
