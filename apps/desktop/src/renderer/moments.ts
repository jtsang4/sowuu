import { weekStart } from "@sowuu/core/dates";
import type { DateValue } from "@sowuu/ui/dates";
import { clockTime, localDateFormat, locale, monthName, now, t, yearName } from "@sowuu/ui";

const date = localDateFormat({ weekday: "short", month: "short", day: "numeric" });
const long = localDateFormat({ weekday: "long", month: "long", day: "numeric" });

export const today = (): string => long.format(now());

function dayOf(time: number): string {
  const day = new Date(time);
  if (day.toDateString() === new Date(now()).toDateString()) return t("today");
  const local = day.toLocaleDateString("sv");
  if (local === dayBefore(1)) return t("yesterday");
  if (local === dayBefore(-1)) return t("tomorrow");
  const midnight = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);
  if (Math.abs(Math.round((midnight(time) - midnight(now())) / 86_400_000)) >= 180)
    return day.toLocaleDateString(locale, { dateStyle: "medium" });
  // A weekday alone can be the one before or the one after.
  return date.format(time);
}

/** The day and the time. */
export const moment = (time: number): string =>
  t("{day}, {time}", { day: dayOf(time), time: clockTime(time) });

/** A whole day, month, or year needs no clock time. */
export const end = ({
  start,
  hasTime,
  precision,
}: Pick<DateValue, "start" | "hasTime" | "precision">): string =>
  hasTime
    ? moment(start)
    : precision === "month"
      ? monthName(start)
      : precision === "year"
        ? yearName(start)
        : dayOf(start);

/** The periods that lists and the Overview offer. Today is one of the days, so seven of them began six days ago. */
export const PERIODS = [
  { name: "Today", before: 0 },
  { name: "Past 7 days", before: 6 },
  { name: "Past 30 days", before: 29 },
  { name: "Past 90 days", before: 89 },
  { name: "Past year", before: 364 },
];
/** When the past seven days began. */
export const weekAgo = (): number => weekStart(now());

/** The local date some days ago, as `2027-01-31`. */
export function dayBefore(days: number): string {
  const day = new Date(now());
  day.setDate(day.getDate() - days);
  return day.toLocaleDateString("sv");
}
