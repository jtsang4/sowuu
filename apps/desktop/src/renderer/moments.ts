import type { OverviewItem } from "@sowuu/core/core";
import { locale, t } from "@sowuu/ui";

const clock = new Intl.DateTimeFormat(locale, {
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
const date = new Intl.DateTimeFormat(locale, { weekday: "short", month: "short", day: "numeric" });
const long = new Intl.DateTimeFormat(locale, { weekday: "long", month: "long", day: "numeric" });

export const today = (): string => long.format(Date.now());

function dayOf(time: number): string {
  const day = new Date(time);
  if (day.toDateString() === new Date().toDateString()) return t("today");
  const local = day.toLocaleDateString("sv");
  if (local === dayBefore(1)) return t("yesterday");
  if (local === dayBefore(-1)) return t("tomorrow");
  if (day.getFullYear() !== new Date().getFullYear())
    return day.toLocaleDateString(locale, { dateStyle: "medium" });
  // A weekday alone can be the one before or the one after.
  return date.format(time);
}

/** The day and the time. */
export const moment = (time: number): string =>
  t("{day}, {time}", { day: dayOf(time), time: clock.format(time) });

/** A midnight timestamp belongs to the day it starts. A whole day needs no clock time. */
export function end({ time, wholeDay }: NonNullable<OverviewItem["date"]>): string {
  return wholeDay ? dayOf(time) : moment(time);
}

/** The local date some days ago, as `2027-01-31`. */
export function dayBefore(days: number): string {
  const day = new Date();
  day.setDate(day.getDate() - days);
  return day.toLocaleDateString("sv");
}
