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
