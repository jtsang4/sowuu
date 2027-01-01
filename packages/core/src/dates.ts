import type { Json, TypeDate, Values } from "@sowuu/sdk";
import { parseDate } from "@sowuu/ui/dates";
import type { DateValue } from "@sowuu/ui/dates";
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

export function standingOf(
  meta: Values,
  { field, overdue }: TypeDate,
  now: number = Date.now(),
): Standing {
  if (overdue && !matches(meta, overdue)) return { state: "closed" };
  const date = parseDate(meta[field]);
  if (!date) return { state: "undated" };
  if (date.end > now) return { state: "ahead", date };
  return { state: overdue ? "overdue" : "past", date };
}

/**
 * What is overdue or comes next, the earliest first. Then what has no date, and at the end what has passed, the
 * latest first, or is closed. Where no date decides, the present order stays.
 */
export function inOrder<T extends { meta: Values }>(items: T[], date: TypeDate): T[] {
  const now = Date.now();
  const placeOf = ({ meta }: T): [part: number, time: number] => {
    const standing = standingOf(meta, date, now);
    if (standing.state === "undated") return [1, 0];
    if (standing.state === "closed") return [2, 0];
    const { end } = standing.date;
    return standing.state === "past" ? [2, -end] : [0, end];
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
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

/** The date that matters with the name of its field, for agents. What is there instead of a date is for them too. */
export function dateText(meta: Values, date: TypeDate | undefined): string | null {
  const value = date && meta[date.field];
  if (typeof value !== "string" || !value.trim()) return null;
  const standing = standingOf(meta, date!);
  if (standing.state === "closed") return null;
  if (standing.state === "undated") {
    return `${date!.field}: ${value.replace(/\s+/g, " ").trim().slice(0, 40)}`;
  }
  const { start, hasTime } = standing.date;
  const d = new Date(start);
  const time = hasTime ? ` ${two(d.getHours())}:${two(d.getMinutes())}` : "";
  return `${date!.field}: ${localDay(start)}${time}`;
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
