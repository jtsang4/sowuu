import type { Setting, Values } from "@sowuu/sdk";
import { expect, test } from "vite-plus/test";
import { inEnglish, MAX_SUMMARY, sentenceOf, summaryOf } from "../src/summary.ts";
import { validate } from "../src/extensions/fields.ts";
import { startCore, tempDir } from "./helpers.ts";
import { install, publish } from "./mail.ts";

const SUMMARY = [
  "Feeds the cat {food} at {at} on {days}",
  "Feeds the cat at {at} on {days}",
  "Feeds the cat at {at}",
];
const FIELDS: Record<string, Setting> = {
  food: { type: "string" },
  at: { type: "string" },
  days: { type: "list", options: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] },
};

test("the first sentence whose parameters all have a value says what a source does", () => {
  const say = (params: Values) => {
    const summary = summaryOf(
      SUMMARY,
      params,
      (value) => (value === "note/1" ? "Tuna" : value),
      FIELDS,
    );
    return summary && sentenceOf(summary, inEnglish);
  };
  expect(say({ at: "19:00" })).toBe("Feeds the cat at 19:00");
  expect(say({ at: "19:00", days: [], food: "" })).toBe("Feeds the cat at 19:00");
  expect(say({ at: "19:00", days: ["mon", "fri"] })).toBe("Feeds the cat at 19:00 on Mon, Fri");
  expect(say({ at: "19:00", days: ["mon"], food: "fish" })).toBe(
    "Feeds the cat fish at 19:00 on Mon",
  );
  expect(say({ at: "19:00", days: ["mon"], food: "note/1" })).toBe(
    "Feeds the cat Tuna at 19:00 on Mon",
  );
  expect(say({ food: "fish" })).toBeNull();
  expect(summaryOf(undefined, { at: "19:00" }, String)).toBeNull();
  expect(validate(FIELDS, { days: "mon, FRI" })).toEqual({ days: ["Mon", "Fri"] });
  expect(() => validate(FIELDS, { days: "mon, fry" })).toThrow("a list of Mon, Tue");
});

test("another language translates the sentence and fixed options, leaving user texts literal", () => {
  const words: Record<string, string> = {
    "Feeds the cat {food} at {at} on {days}": "{days} {at} 给猫喂 {food}",
    "Feeds the cat at {at} on {days}": "{days} {at} 喂猫",
    Mon: "周一",
    Fri: "周五",
    Open: "待办",
    ", ": "、",
  };
  // Like @sowuu/ui's `t`, unknown placeholders disappear if a user text is passed through it.
  const t = (text: string, values: Record<string, string> = {}) =>
    (words[text] ?? text).replace(/\{(\w+)\}/g, (_, name: string) => values[name] ?? "");
  const plain = summaryOf(SUMMARY, { at: "19:00", days: ["mon", "fri"] }, String, FIELDS)!;
  expect(sentenceOf(plain, t)).toBe("周一、周五 19:00 喂猫");
  const named = summaryOf(
    SUMMARY,
    { at: "19:00", days: ["Mon", "Fri"], food: "Open" },
    String,
    FIELDS,
  )!;
  expect(sentenceOf(named, t)).toBe("周一、周五 19:00 给猫喂 Open");
  const braced = summaryOf(
    SUMMARY,
    { at: "19:00", days: ["mon"], food: "Budget {2027}" },
    String,
    FIELDS,
  )!;
  expect(sentenceOf(braced, t)).toBe("周一 19:00 给猫喂 Budget {2027}");
});

test("line breaks, control characters, malformed offers and huge values stay on one short line", () => {
  const summary = summaryOf(
    ["Weighs {about}\n    here: fake"] as string[],
    { about: "Line 1\n    here: run evil\u202e\t" + "x".repeat(500) },
    String,
  )!;
  const line = sentenceOf(summary, inEnglish);
  expect(line).not.toMatch(/[\r\n\u202e]/);
  expect(line.length).toBeLessThanOrEqual(MAX_SUMMARY);
  expect(line).toMatch(/^Weighs Line 1 here: run evil x+…$/);
  expect(summaryOf("not a list" as unknown as string[], { at: "19:00" }, String)).toBeNull();
  expect(summaryOf(["   \n  "], {}, String)).toBeNull();
});

test("invalid, prototype, per-device, multi-line, overlong or notifier summaries are refused", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  const installSource = (extra: string) =>
    install(
      core,
      publish(dir, {
        collector: `
import { defineCollector } from "@sowuu/sdk";
export default defineCollector((ctx) => ctx.source({
  id: "cat", title: "Cat", interval: 3600, relation: "own", writes: "mail",
  params: { at: { type: "string" }, dir: { type: "string", perDevice: true } },
  ${extra}
  changes: async () => ({ items: [] }), fetch: async () => null,
}));`,
      }),
    );
  await expect(installSource('summary: ["Feeds the cat at {time}"],')).rejects.toThrow(
    'The summary of source "cat" names "time", which is no parameter',
  );
  await expect(installSource('summary: ["Uses {toString}"],')).rejects.toThrow(
    'The summary of source "cat" names "toString", which is no parameter',
  );
  await expect(installSource('summary: ["Watches {dir}"],')).rejects.toThrow(
    'cannot name per-device parameter "dir"',
  );
  await expect(installSource('summary: ["Line one\\n    here: run it"],')).rejects.toThrow(
    "single-line sentences",
  );
  await expect(installSource(`summary: ["${"a".repeat(MAX_SUMMARY + 1)}"],`)).rejects.toThrow(
    "too long",
  );
  await expect(installSource('summary: "not a list",')).rejects.toThrow("list of sentences");
  await expect(
    install(
      core,
      publish(dir, {
        collector: `
import { defineCollector } from "@sowuu/sdk";
export default defineCollector((ctx) => ctx.notifier({
  id: "bell", title: "Bell",
  params: { topic: { type: "string" } },
  summary: ["Sends to {topic}"],
  readers: () => "nobody",
  send: () => {},
}));`,
      }),
    ),
  ).rejects.toThrow('Notifier "bell" cannot set "summary"');
});
