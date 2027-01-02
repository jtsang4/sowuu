import type { Values } from "@sowuu/sdk";
import { expect, test } from "vite-plus/test";
import { directory, local, schedule } from "../src/schedule.ts";

test("the device's clock decides the day, even across a weekend or a new year", () => {
  const { next } = schedule({ at: "19:00", days: ["Mon", "fri"] });
  const time = new Date(2026, 11, 31, 23, 55).getTime();
  expect(local(next!(time))).toBe("2027-01-01 19:00");
  expect(local(next!(next!(time)))).toBe("2027-01-04 19:00");
  expect(local(schedule({ at: "00:00" }).next!(time))).toBe("2027-01-01 00:00");
  expect(() => next!(Number.NaN)).toThrow();
  expect(() => schedule({ at: "19:00" }).previous(Number.NaN)).toThrow();
});

test("a directory means the same thing on another device", () => {
  for (const path of [
    "card/wang",
    "sowuu://personal/card/wang",
    "personal/card/wang/",
    directory("/ctx", "/ctx/personal/card/wang"),
  ]) {
    expect(schedule({ when: path }).when).toBe("personal/card/wang");
  }
  expect(() => directory("/ctx", "/somewhere/else")).toThrow();
  for (const input of [
    {},
    { at: "24:00" },
    { at: "17:00", days: ["fry"] },
    { when: "../card" },
    { when: "card", days: ["sat"] },
    { when: "card", at: "19" },
    { when: "card", limit: 0 },
  ] as Values[]) {
    expect(() => schedule(input)).toThrow();
  }
});

test("each way to choose a time says in both languages what starts an agent", () => {
  const words = (plan: Values) => {
    const { text, chinese } = schedule(plan);
    return [text, chinese];
  };
  expect(words({ at: "19:00" })).toEqual(["at 19:00 every day", "检查时间为每天 19:00。"]);
  expect(words({ at: "19:00", days: ["mon", "fri"], when: "card" })).toEqual([
    "at 19:00 on Mon, Fri, if something has changed under personal/card",
    "检查时间为每周一、五 19:00，personal/card 有变化才启动 Agent。",
  ]);
  expect(words({ when: "card" })[0]).toContain("after five minutes");
});

test("a link and a folder give the same watch", () => {
  expect(schedule({ when: "sowuu://personal/%E4%BA%BA/Caf%C3%A9%20%231" }).when).toBe(
    schedule({ when: "人/Cafe\u0301 #1" }).when,
  );
  expect(() => schedule({ when: "sowuu://personal/a%2fb" })).toThrow();
});

test("a spring-forward across midnight keeps each calendar day and weekday", () => {
  const zone = process.env.TZ;
  try {
    process.env.TZ = "America/Nuuk";
    const daily = schedule({ at: "23:30" });
    const fri = new Date(2027, 2, 26, 23, 30).getTime();
    const sat = daily.nextSlot!(fri);
    const sun = daily.afterDay!(sat.day);
    expect(sat.day).toBe("2027-03-27");
    expect(sun.day).toBe("2027-03-28");
    expect(daily.previousSlot!(sat.time).day).toBe("2027-03-27");
    expect(daily.previousSlot!(sun.time).day).toBe("2027-03-28");
    const saturdays = schedule({ at: "23:30", days: ["sat"] });
    expect(saturdays.nextSlot!(fri).day).toBe("2027-03-27");
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
});
