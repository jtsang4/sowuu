/** The dates of a story. They are written relative to its first day, so that a story has no fixed date. */

const DAY = 86_400_000;
const MARK = /\{\{\s*day\s*([+-]\s*\d+)?\s*(?::\s*(\w+)\s*)?\}\}/g;

/** The first day of every story: a Monday. */
export const FIRST_DAY = "2027-03-01";

export const dateOf = (day: number): string =>
  new Date(Date.parse(`${FIRST_DAY}T00:00Z`) + day * DAY).toISOString().slice(0, 10);

/** The time in a story as milliseconds. Everything in a story happens in UTC, which the programs get as their time zone. */
export const timeOf = (day: number, time: string): number =>
  Date.parse(`${dateOf(day)}T${time.padStart(5, "0")}Z`);

/** As people write it in files: `2027-03-01T07:40`. */
export const stamp = (time: number): string => new Date(time).toISOString().slice(0, 16);

export const weekday = (date: string, language: string): string =>
  new Intl.DateTimeFormat(language, { weekday: "long", timeZone: "UTC" }).format(
    Date.parse(`${date}T00:00Z`),
  );

/** Puts dates in the place of `{{day+3}}` and `{{day+3:weekday}}`. */
export function fillDates(text: string, language: string): string {
  return text.replace(MARK, (mark, days: string | undefined, form: string | undefined) => {
    const date = dateOf(Number((days ?? "0").replaceAll(" ", "")));
    if (!form) return date;
    if (form === "weekday") return weekday(date, language);
    throw new Error(`${mark}: there is only ":weekday"`);
  });
}
