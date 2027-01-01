import { expect, test } from "vite-plus/test";
import { dayDiff, formatShortDate, isPastDate, isTodayDate, parseIsoDate } from "../src/dates.ts";

function makeFormatters(locale: string, zh: Record<string, string> = {}) {
  const format = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, options);
  return {
    clock: format({ hour: "2-digit", minute: "2-digit", hour12: false }),
    day: format({ month: "short", day: "numeric" }),
    dayOfYear: format({ year: "numeric", month: "short", day: "numeric" }),
    translate: (text: string) => zh[text] ?? text,
  };
}

const ZH = { Today: "今天", Tomorrow: "明天", Yesterday: "昨天" };

test("formats calendar day strings without a fake midnight clock time", () => {
  const now = new Date(2027, 0, 1, 13, 7, 0);
  const en = makeFormatters("en");
  const zh = makeFormatters("zh-CN", ZH);

  expect(formatShortDate("2027-01-01", en, now)).toBe("Today");
  expect(formatShortDate("2027-01-01", zh, now)).toBe("今天");
  expect(formatShortDate("2027-01-02", en, now)).toBe("Tomorrow");
  expect(formatShortDate("2027-01-02", zh, now)).toBe("明天");
  expect(formatShortDate("2026-12-31", en, now)).toBe("Yesterday");
  expect(formatShortDate("2026-12-31", zh, now)).toBe("昨天");
  expect(formatShortDate("2027-01-15", en, now)).toBe("Jan 15");
  expect(formatShortDate("2027-01-15", zh, now)).toBe("1月15日");
  expect(formatShortDate("2026-12-20", en, now)).toBe("Dec 20, 2026");
  expect(formatShortDate("2026-12-20", zh, now)).toBe("2026年12月20日");
});

test("keeps clock times for epoch numbers and ISO timestamps today", () => {
  const now = new Date(2027, 0, 1, 13, 7, 0);
  const en = makeFormatters("en");
  const earlierToday = new Date(2027, 0, 1, 9, 45, 0);

  expect(formatShortDate(earlierToday.getTime(), en, now)).toBe("09:45");
  expect(formatShortDate(earlierToday.toISOString(), en, now)).toBe("09:45");
  expect(formatShortDate(new Date(2027, 0, 15, 9, 45, 0).getTime(), en, now)).toBe("Jan 15");
});

test("passes invalid dates through unchanged and never marks them past or today", () => {
  const now = new Date(2027, 0, 1, 13, 7, 0);
  const en = makeFormatters("en");

  for (const bad of ["", "soon", "2027-02-30", "2027-13-01", "2027-02-30T10:00:00Z"]) {
    expect(parseIsoDate(bad)).toBeNull();
    expect(formatShortDate(bad, en, now)).toBe(bad);
    expect(isPastDate(bad, now)).toBe(false);
    expect(isTodayDate(bad, now)).toBe(false);
  }
});

test("computes past, today, and calendar day differences across year boundaries", () => {
  const now = new Date(2027, 0, 1, 13, 7, 0);

  expect(isPastDate("2026-12-31", now)).toBe(true);
  expect(isPastDate("2027-01-01", now)).toBe(false);
  expect(isPastDate("2027-01-02", now)).toBe(false);
  expect(isPastDate(new Date(2027, 0, 1, 9, 0, 0).toISOString(), now)).toBe(true);
  expect(isPastDate(new Date(2027, 0, 1, 18, 0, 0).toISOString(), now)).toBe(false);

  expect(isTodayDate("2027-01-01", now)).toBe(true);
  expect(isTodayDate("2026-12-31", now)).toBe(false);
  expect(dayDiff(new Date(2026, 11, 31), now)).toBe(-1);
  expect(dayDiff(new Date(2027, 0, 1), now)).toBe(0);
  expect(dayDiff(new Date(2027, 0, 2), now)).toBe(1);
});
