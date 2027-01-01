import type { Json, TypeDate, Values } from "@sowuu/sdk";

const within = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`);

/** A frontmatter date value parsed either as a calendar day or as a timestamp with a time of day. */
export interface ParsedDate {
  kind: "day" | "time";
  /** Calendar day in the local time zone, as `YYYY-MM-DD`. */
  day: string;
  /** Local midnight for `day`, or epoch milliseconds for `time`. */
  ms: number;
  /** End of local day for `day` (23:59:59.999) or `ms` for `time`, so overdue stays monotonic. */
  sortMs: number;
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_PREFIX = /^(\d{4})-(\d{2})-(\d{2})T/;

/** Local calendar day as `YYYY-MM-DD`. */
export function localDay(value: number | Date = new Date()): string {
  const date = value instanceof Date ? value : new Date(value);
  const two = (n: number) => String(n).padStart(2, "0");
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
export function parseDate(value: unknown): ParsedDate | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  const dayMatch = DAY.exec(text);
  if (dayMatch) {
    const [, y, m, d] = dayMatch;
    const date = validCalendarDay(Number(y), Number(m), Number(d));
    if (!date) return null;
    const end = new Date(Number(y), Number(m) - 1, Number(d), 23, 59, 59, 999);
    return { kind: "day", day: text, ms: date.getTime(), sortMs: end.getTime() };
  }
  const timeMatch = DAY_PREFIX.exec(text);
  if (timeMatch) {
    const [, y, m, d] = timeMatch;
    if (!validCalendarDay(Number(y), Number(m), Number(d))) return null;
    const ms = Date.parse(text);
    return Number.isNaN(ms) ? null : { kind: "time", day: localDay(ms), ms, sortMs: ms };
  }
  return null;
}

/** Matches a `when` map against frontmatter. A field that is not set rules nothing out. */
export function matchesCondition(meta: Values, when: Record<string, readonly Json[]>): boolean {
  return Object.entries(when).every(([field, values]) => {
    const value = meta[field];
    return value === undefined || values.includes(value);
  });
}

/** Whether a parsed date has already passed on the local clock. */
export function isPast(parsed: ParsedDate, now = new Date()): boolean {
  return parsed.kind === "day" ? parsed.day < localDay(now) : parsed.ms < now.getTime();
}

/** Whether a parsed date falls on today's local calendar day. */
export function isToday(parsed: ParsedDate, now = new Date()): boolean {
  return parsed.day === localDay(now);
}

/** Whether a resource still participates in date ordering and overdue checks. */
export function isActiveForDate(meta: Values, date: TypeDate): boolean {
  return date.overdue === undefined || matchesCondition(meta, date.overdue);
}

/** Reads and parses the declared date field of a resource, if present and valid. */
export function dateOf(meta: Values, date: TypeDate | undefined): ParsedDate | null {
  return date ? parseDate(meta[date.field]) : null;
}

/** Whether a resource's declared date field is past while its `overdue` condition holds. */
export function isOverdue(meta: Values, date: TypeDate | undefined, now = new Date()): boolean {
  if (!date?.overdue || !matchesCondition(meta, date.overdue)) return false;
  const parsed = parseDate(meta[date.field]);
  return parsed !== null && isPast(parsed, now);
}

/**
 * Orders resources of one type by its declared date field. Active dated items come first in the
 * declared direction, then active undated items by last change, then inactive items by last change.
 */
export function compareByTypeDate(
  a: { meta: Values; updated: number; path: string },
  b: { meta: Values; updated: number; path: string },
  date: TypeDate,
): number {
  const rankOf = (item: { meta: Values }) => {
    if (!isActiveForDate(item.meta, date)) return { rank: 2, parsed: null as ParsedDate | null };
    const parsed = parseDate(item.meta[date.field]);
    return { rank: parsed ? 0 : 1, parsed };
  };
  const left = rankOf(a);
  const right = rankOf(b);
  if (left.rank !== right.rank) return left.rank - right.rank;
  if (left.parsed && right.parsed) {
    const diff =
      date.order === "asc"
        ? left.parsed.sortMs - right.parsed.sortMs
        : right.parsed.sortMs - left.parsed.sortMs;
    if (diff !== 0) return diff;
  }
  if (b.updated !== a.updated) return b.updated - a.updated;
  return a.path.localeCompare(b.path);
}

/** Finds the most specific type matching a bare resource type such as `agent-session/codex`. */
export function typeForName<T extends { id: string }>(
  types: readonly T[] | undefined,
  name: string,
): T | undefined {
  if (!types || !name) return undefined;
  return types.filter(({ id }) => within(name, id)).sort((a, b) => b.id.length - a.id.length)[0];
}

/** Finds the most specific type matching a bare type or `<space>/<type>` prefix. */
export function typeForPrefix<T extends { id: string }>(
  types: readonly T[] | undefined,
  prefix: string,
): T | undefined {
  if (!types || !prefix) return undefined;
  return typeForName(types, prefix) ?? typeForName(types, prefix.split("/").slice(1).join("/"));
}
