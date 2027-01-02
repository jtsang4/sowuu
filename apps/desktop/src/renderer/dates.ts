import { lastOf, standingOf } from "@sowuu/core/dates";
import type { DateRule } from "@sowuu/core/dates";
import type { ResourceSummary, Values } from "@sowuu/sdk";
import {
  fullDate,
  fullMonth,
  longDay,
  monthName,
  now,
  parseDate,
  shortDate,
  t,
  yearName,
  type DateValue,
} from "@sowuu/ui";

/** What the type of a resource calls a field, as in its translations. */
export const fieldName = (field: string): string =>
  field.toLowerCase() === "url" ? t("Address") : t(field.charAt(0).toUpperCase() + field.slice(1));

/** The start of a day, counted from today. */
const midnight = (days = 0) => new Date(now()).setHours(24 * days, 0, 0, 0);

const titleOf = ({ start, precision }: DateValue): string =>
  precision === "time"
    ? fullDate(start)
    : precision === "month"
      ? fullMonth(start)
      : precision === "year"
        ? yearName(start)
        : longDay(start);

export interface ShownDate {
  text: string;
  isOverdue: boolean;
  /** All of it, when `text` is shorter. */
  title?: string;
}

/**
 * The date beside a title: the one that its type names, such as "Due tomorrow", or else the last change. A list in
 * the order of the first kind leaves the last change out, because it would look like one more of them.
 */
export function shownDate(
  item: Pick<ResourceSummary, "meta" | "updated">,
  typeDate: DateRule | undefined,
  isInItsOrder = false,
): ShownDate | null {
  const value = typeDate && item.meta[typeDate.field];
  if (typeDate && typeof value === "string" && value.trim()) {
    const standing = standingOf(item.meta, typeDate, now());
    const isOverdue = standing.state === "overdue";
    if (standing.state !== "closed") {
      const text = `${fieldName(typeDate.field)} ${shortDate(value)}`;
      const { date } = "date" in standing ? standing : {};
      const title = date ? titleOf(date) : value;
      return { text: isOverdue ? `${t("Overdue")} · ${text}` : text, isOverdue, title };
    }
  }
  if (isInItsOrder) return null;
  const own = parseDate(item.meta.date);
  // "Today" for a day without a time, and not "00:00".
  if (own && !own.hasTime)
    return {
      text: shortDate(item.meta.date as string),
      isOverdue: false,
      title: titleOf(own),
    };
  return { text: shortDate(own?.start ?? item.updated), isOverdue: false };
}

/** The date that a page names itself can be ahead, such as that of an appointment. */
function periodOf(ms: number, today = t("Today")): string {
  if (ms >= midnight(1)) return ms < midnight(8) ? t("Next 7 days") : t("Later");
  if (ms >= midnight()) return today;
  if (ms >= midnight(-1)) return t("Yesterday");
  if (ms >= midnight(-6)) return t("Past week");
  return monthName(ms);
}

/** The heading above a resource in a list, which is in the order of the same date. */
export function sectionOf(
  { meta, updated }: { meta: Values; updated: number },
  typeDate: DateRule | undefined,
): string {
  if (!typeDate) return periodOf(parseDate(meta.date)?.start ?? updated);
  const standing = standingOf(meta, typeDate, now());
  if (standing.state === "overdue") return t("Overdue");
  if (standing.state === "undated") return t("No date");
  if (standing.state === "closed") return t("Closed");
  return periodOf(
    lastOf(standing.date),
    standing.state === "past" ? t("Earlier today") : undefined,
  );
}
