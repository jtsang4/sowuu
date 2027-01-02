import type { Json, OverviewCondition, TypeDate, TypeDefinition, Values } from "@sowuu/sdk";
import { parseDate } from "@sowuu/ui/dates";
import type { DateValue } from "@sowuu/ui/dates";
export { parseDate };
import type { OverviewItem } from "./core.ts";
import { isWithin } from "./names.ts";

/** Where a resource stands by the date that its type names. */
export type Standing =
  /** It has passed, and the thing still has to be done. */
  | { state: "overdue"; date: DateValue }
  | { state: "ahead"; date: DateValue }
  /** There is none, or something that is no date. */
  | { state: "undated" }
  /** It has passed, and that is all. */
  | { state: "past"; date: DateValue }
  /** It does not count any more, for example because a task is done. */
  | { state: "closed" };

/** As in `when` of an action, a field that is not set rules nothing out. */
export function matches(meta: Values, when: Record<string, readonly Json[]>): boolean {
  return Object.entries(when).every(([field, values]) => {
    const value = meta[field];
    return value === undefined || values.includes(value);
  });
}

/** Normalize a single condition or list of conditions into an array of clauses. */
export function overviewConditions(
  condition: OverviewCondition,
): readonly Record<string, readonly Json[]>[] {
  return Array.isArray(condition)
    ? (condition as readonly Record<string, readonly Json[]>[])
    : [condition as Record<string, readonly Json[]>];
}

/** As in `overview`, an unset field does not match unless `null` is listed. */
export function matchesAmong(meta: Values, among: OverviewCondition): boolean {
  return overviewConditions(among).some((condition) =>
    Object.entries(condition).every(([field, values]) => {
      const value = meta[field];
      return value === undefined ? values.includes(null) : values.includes(value);
    }),
  );
}

/**
 * When an Overview item stops counting as in progress, or null when it waits now. `Infinity` means
 * no timeout. Missing or invalid `until` values count as waiting so stalled work is never hidden.
 */
export function inProgressUntil(
  meta: Values,
  inProgress: TypeDefinition["inProgress"],
  now: number = Date.now(),
): number | null {
  if (!inProgress || !matchesAmong(meta, inProgress.when)) return null;
  if (!inProgress.until) return Infinity;
  const date = parseDate(meta[inProgress.until]);
  return date && date.end > now ? date.end : null;
}

/** Whether something on the Overview is the person's turn. An answer that nobody went on from is, after a while. */
export const needsPerson = ({ inProgress, left }: Pick<OverviewItem, "inProgress" | "left">) =>
  !inProgress && (!left || left.isLate);

/** End of tomorrow in local time (midnight starting the day after tomorrow). */
export function endOfTomorrow(now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + 2);
  return d.getTime();
}

/** Local start of the day before `date` (when an item enters the today/tomorrow Overview window). */
export function shownFrom(date: DateValue): number {
  const d = new Date(date.hasTime ? date.end : date.end - 1);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - 1);
  return d.getTime();
}

export function standingOf(
  meta: Values,
  { field, overdue, open }: TypeDate,
  now: number = Date.now(),
): Standing {
  if (overdue ? !matches(meta, overdue) : open !== undefined && !matchesAmong(meta, open)) {
    return { state: "closed" };
  }
  const date = parseDate(meta[field]);
  if (!date) return { state: "undated" };
  if (date.end > now) return { state: "ahead", date };
  return { state: overdue ? "overdue" : "past", date };
}

/**
 * Overdue items come first (most recently overdue first), then what comes next (soonest first), then
 * what has no date, then open items whose date passed (latest first), and at the end what is closed
 * (in its incoming date order). Where no date decides, the present order stays.
 */
export function inOrder<T extends { meta: Values }>(items: T[], date: TypeDate): T[] {
  const now = Date.now();
  const placeOf = ({ meta }: T): [part: number, time: number] => {
    const standing = standingOf(meta, date, now);
    if (standing.state === "overdue") return [0, -standing.date.end];
    if (standing.state === "ahead") return [1, standing.date.end];
    if (standing.state === "undated") return [2, 0];
    if (standing.state === "past") return [3, -standing.date.end];
    return [4, 0];
  };
  return items
    .map((item) => ({ item, place: placeOf(item) }))
    .sort(({ place: a }, { place: b }) => a[0] - b[0] || a[1] - b[1])
    .map(({ item }) => item);
}

const two = (n: number) => String(n).padStart(2, "0");

/** The local day, as `2027-01-31`. */
export function localDay(time: number): string {
  const d = new Date(time);
  return `${String(d.getFullYear()).padStart(4, "0")}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

/** Local midnight six days ago: the start of the 7-day window shared by Overview and `sowuu status`. */
export function weekStart(now: number = Date.now()): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - 6);
  return d.getTime();
}

/** The local day and minute, as `2027-01-31 14:00`. */
export function localTime(time: number): string {
  const d = new Date(time);
  return `${localDay(time)} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** The local date at its own precision: `2027`, `2027-03`, `2027-03-05`, or `2027-03-05 14:00`. */
export function localDate({ start, precision }: DateValue): string {
  const d = new Date(start);
  const year = String(d.getFullYear()).padStart(4, "0");
  if (precision === "year") return year;
  if (precision === "month") return `${year}-${two(d.getMonth() + 1)}`;
  return precision === "time" ? localTime(start) : localDay(start);
}

/** The last moment that belongs to a date. What is due in March is due on the 31st. */
export const lastOf = ({ start, end }: DateValue): number => Math.max(start, end - 1);

/** The date that matters with the name of its field, for agents. What is there instead of a date is for them too. */
export function dateText(meta: Values, date: TypeDate | undefined): string | null {
  const value = date && meta[date.field];
  if (typeof value !== "string" || !value.trim()) return null;
  const standing = standingOf(meta, date!);
  if (standing.state === "closed") return null;
  if (standing.state === "undated") {
    return `${date!.field}: ${value.replace(/\s+/g, " ").trim().slice(0, 40)}`;
  }
  return `${date!.field}: ${localDate(standing.date)}`;
}

/** What the types say about the date that matters. */
export type TypeDates = { extension: string; id: string; date?: TypeDate }[];

/** The date for a type such as `agent-session/codex`. The most specific type counts. */
export function dateOfType(types: TypeDates | undefined, type: string): TypeDate | undefined {
  return typeOf(types, type)?.date;
}

/** The same for a place, where the space can be left out: `todo` or `personal/todo`. */
export function dateAt(types: TypeDates | undefined, prefix: string): TypeDate | undefined {
  const bare = prefix.split("/").slice(1).join("/");
  return (typeOf(types, prefix) ?? typeOf(types, bare))?.date;
}

const typeOf = (types: TypeDates = [], name: string) =>
  types.filter(({ id }) => isWithin(name, id)).sort((a, b) => b.id.length - a.id.length)[0];
