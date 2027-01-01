import { locale, t } from "@sowuu/ui";

const DAY = 24 * 3_600_000;
const clock = new Intl.DateTimeFormat(locale, {
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
const date = new Intl.DateTimeFormat(locale, { weekday: "short", month: "short", day: "numeric" });
const long = new Intl.DateTimeFormat(locale, { weekday: "long", month: "long", day: "numeric" });

export const today = (): string => long.format(Date.now());

function dayOf(time: number): string {
  const name = (ms: number) => new Date(ms).toDateString();
  if (name(time) === name(Date.now())) return t("today");
  if (name(time) === name(Date.now() - DAY)) return t("yesterday");
  if (name(time) === name(Date.now() + DAY)) return t("tomorrow");
  // A weekday alone can be the one before or the one after.
  return date.format(time);
}

/** The day and the time. */
export const moment = (time: number): string =>
  t("{day}, {time}", { day: dayOf(time), time: clock.format(time) });

/** The same for an end. That of a whole day is at midnight, and nobody means the next day by that. */
export function end(time: number): string {
  const at = new Date(time);
  const isDay = at.getHours() === 0 && at.getMinutes() === 0;
  return isDay ? dayOf(time - 1) : moment(time);
}

/** The local date some days ago, as `2027-01-31`. */
export function dayBefore(days: number): string {
  const day = new Date();
  day.setDate(day.getDate() - days);
  return day.toLocaleDateString("sv");
}
