import { afterEach, expect, test } from "vite-plus/test";
import { parseDate } from "../src/dates.ts";

const zone = process.env.TZ;
afterEach(() => {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});
const utc = (ms: number) => new Date(ms).toISOString().slice(0, 16);

test("a day lasts until midnight where the person is, and a time that names a zone is the same moment everywhere", () => {
  const ends = ["Asia/Shanghai", "America/Los_Angeles", "Pacific/Kiritimati"].map((name) => {
    process.env.TZ = name;
    expect(utc(parseDate("2027-01-31T18:00+01:00")!.end)).toBe("2027-01-31T17:00");
    return utc(parseDate("2027-01-31")!.end);
  });
  expect(ends).toEqual(["2027-01-31T16:00", "2027-02-01T08:00", "2027-01-31T10:00"]);
  process.env.TZ = "Europe/Berlin";
  // The clocks change on this day, so it has 23 hours.
  const { start, end } = parseDate("2027-03-28")!;
  expect((end - start) / 3_600_000).toBe(23);
  expect(utc(parseDate("2027-03-28T18:00")!.start)).toBe("2027-03-28T16:00");
  expect(parseDate("2027-03-28 18:00")).toEqual(parseDate("2027-03-28T18:00"));
});

test("what is no date is none, and no other day either", () => {
  for (const value of [
    "",
    "soon",
    "2027-02-30",
    "2027-13-01",
    "2027-1-5",
    "2027-02-30T10:00",
    "2027-01-31T25:00",
    "2027-01-31 or later",
    2027,
    null,
    ["2027-01-31"],
  ]) {
    expect(parseDate(value), String(value)).toBeNull();
  }
});
