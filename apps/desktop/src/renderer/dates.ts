import { dateOf, isActiveForDate, isOverdue, isPast, isToday, localDay } from "@sowuu/core/dates";
import type { ResourceSummary, TypeDate, Values } from "@sowuu/sdk";
import { fullDate, longDay, monthName, shortDate, t } from "@sowuu/ui";

export interface ShownDate {
  /** Compact date text for lists and search results. */
  text: string;
  /** Whether the date is overdue (renders in danger colour together with a word). */
  overdue: boolean;
  /** Full date tooltip with field name, when shown from a type's declared date field. */
  title?: string;
}

/** Formats the date that matters for a resource row in lists or search results. */
export function shownDateOf(
  item: Pick<ResourceSummary, "meta" | "updated">,
  typeDate: TypeDate | undefined,
  fieldLabel?: string,
): ShownDate {
  const parsed = dateOf(item.meta, typeDate);
  if (!parsed || !typeDate) return { text: shortDate(item.updated), overdue: false };
  const raw = item.meta[typeDate.field] as string;
  const full = parsed.kind === "day" ? longDay(parsed.ms) : fullDate(parsed.ms);
  const label = fieldLabel ?? typeDate.field.charAt(0).toUpperCase() + typeDate.field.slice(1);
  return {
    text: shortDate(raw),
    overdue: isOverdue(item.meta, typeDate),
    title: `${t(label)}: ${full}`,
  };
}

/** Section heading for a list item, monotonic with the list's sort order. */
export function sectionOf(
  item: { meta: Values; updated: number },
  typeDate: TypeDate | undefined,
  now = new Date(),
): string {
  const [y, m, d] = [now.getFullYear(), now.getMonth(), now.getDate()];
  const dayStart = (offset: number) => new Date(y, m, d + offset).getTime();
  const midnight = dayStart(0);
  const tomorrow = dayStart(1);
  const yesterday = dayStart(-1);
  const pastWeek = dayStart(-6);
  const descending = (ms: number) => {
    if (ms >= tomorrow) return t("Upcoming");
    if (ms >= midnight) return t("Today");
    if (ms >= yesterday) return t("Yesterday");
    if (ms >= pastWeek) return t("Past week");
    return monthName(ms);
  };
  if (!typeDate) return descending(item.updated);
  if (!isActiveForDate(item.meta, typeDate)) return t("Closed");
  const parsed = dateOf(item.meta, typeDate);
  if (!parsed) return t("No date");
  if (typeDate.order !== "asc") return descending(parsed.sortMs);
  if (isPast(parsed, now)) return typeDate.overdue ? t("Overdue") : t("Earlier");
  if (isToday(parsed, now)) return t("Today");
  return parsed.day <= localDay(new Date(y, m, d + 7)) ? t("Next 7 days") : t("Later");
}
