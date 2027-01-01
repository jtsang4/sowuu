import { afterEach, expect, test } from "vite-plus/test";
import { parseDate, relativeTime } from "../src/dates.ts";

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

test("a month or year without a day stays that month or year in every time zone", () => {
  for (const name of ["Asia/Shanghai", "UTC", "America/Los_Angeles"]) {
    process.env.TZ = name;
    const march = parseDate("2027-03")!;
    expect(march, name).toMatchObject({ hasTime: false, precision: "month" });
    expect(new Date(march.start).getFullYear(), name).toBe(2027);
    expect(new Date(march.start).getMonth(), name).toBe(2);
    expect(new Date(march.start).getDate(), name).toBe(1);
    expect(new Date(march.end).getMonth(), name).toBe(3);
    expect(new Date(march.end).getDate(), name).toBe(1);

    const dec = parseDate("2027-12")!;
    expect(new Date(dec.end).getFullYear(), name).toBe(2028);
    expect(new Date(dec.end).getMonth(), name).toBe(0);

    const year = parseDate("2027")!;
    expect(year, name).toMatchObject({ hasTime: false, precision: "year" });
    expect(new Date(year.start).getFullYear(), name).toBe(2027);
    expect(new Date(year.start).getMonth(), name).toBe(0);
    expect(new Date(year.start).getDate(), name).toBe(1);
    expect(new Date(year.end).getFullYear(), name).toBe(2028);
    expect(new Date(year.end).getMonth(), name).toBe(0);
    expect(new Date(year.end).getDate(), name).toBe(1);
  }
});

test("what is no date is none, and no other day either", () => {
  for (const value of [
    "",
    "soon",
    "2027-00",
    "2027-13",
    "2027-3",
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

test("future times are shown as ahead rather than just now, in English and Chinese", () => {
  const origin = Date.UTC(2027, 0, 1, 12, 0);
  const MINUTE = 60_000;
  const HOUR = 60 * MINUTE;
  const DAY = 24 * HOUR;
  const format = (locale: string, justNow: string, delta: number) =>
    relativeTime(
      origin + delta,
      origin,
      new Intl.RelativeTimeFormat(locale, { numeric: "auto" }),
      justNow,
      (ms) => new Date(ms).toISOString().slice(0, 10),
    );
  expect(format("en", "just now", 0)).toBe("just now");
  expect(format("en", "just now", 20_000)).toBe("just now");
  expect(format("en", "just now", -5 * MINUTE)).toBe("5 minutes ago");
  expect(format("en", "just now", 5 * MINUTE)).toBe("in 5 minutes");
  expect(format("en", "just now", 2 * HOUR)).toBe("in 2 hours");
  expect(format("en", "just now", 2 * DAY)).toBe("in 2 days");
  expect(format("en", "just now", 45 * DAY)).toBe("2027-02-15");
  expect(format("zh-CN", "刚刚", -5 * MINUTE)).toBe("5分钟前");
  expect(format("zh-CN", "刚刚", 5 * MINUTE)).toBe("5分钟后");
  expect(format("zh-CN", "刚刚", 2 * HOUR)).toBe("2小时后");
  expect(format("zh-CN", "刚刚", 2 * DAY)).toBe("后天");
  expect(format("zh-CN", "刚刚", 45 * DAY)).toBe("2027-02-15");
});
