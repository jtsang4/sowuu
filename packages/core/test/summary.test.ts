import type { Values } from "@sowuu/sdk";
import { expect, test } from "vite-plus/test";
import { inEnglish, sentenceOf, summaryOf } from "../src/summary.ts";
import { startCore, tempDir } from "./helpers.ts";
import { install, publish } from "./mail.ts";

const SUMMARY = [
  "Feeds the cat {food} at {at} on {days}",
  "Feeds the cat at {at} on {days}",
  "Feeds the cat at {at}",
];

test("the first sentence whose parameters all have a value says what a source does", () => {
  const say = (params: Values) => {
    const summary = summaryOf(SUMMARY, params, (value) => (value === "note/1" ? "Tuna" : value));
    return summary && sentenceOf(summary, inEnglish);
  };
  expect(say({ at: "19:00" })).toBe("Feeds the cat at 19:00");
  expect(say({ at: "19:00", days: [], food: "" })).toBe("Feeds the cat at 19:00");
  expect(say({ at: "19:00", days: ["mon", "fri"] })).toBe("Feeds the cat at 19:00 on mon, fri");
  expect(say({ at: "19:00", days: ["mon"], food: "fish" })).toBe(
    "Feeds the cat fish at 19:00 on mon",
  );
  expect(say({ at: "19:00", days: ["mon"], food: "note/1" })).toBe(
    "Feeds the cat Tuna at 19:00 on mon",
  );
  expect(say({ food: "fish" })).toBeNull();
  expect(summaryOf(undefined, { at: "19:00" }, String)).toBeNull();
});

test("another language translates the sentence and the words of a list", () => {
  const words: Record<string, string> = {
    "Feeds the cat at {at} on {days}": "{days} {at} 喂猫",
    mon: "周一",
    fri: "周五",
    ", ": "、",
  };
  const t = (text: string, values?: Record<string, string>) =>
    inEnglish(words[text] ?? text, values);
  const summary = summaryOf(SUMMARY, { at: "19:00", days: ["mon", "fri"] }, String)!;
  expect(sentenceOf(summary, t)).toBe("周一、周五 19:00 喂猫");
});

test("a sentence that names no parameter of the source is refused with its name", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  const collector = `
import { defineCollector } from "@sowuu/sdk";
export default defineCollector((ctx) => ctx.source({
  id: "cat", title: "Cat", interval: 3600, relation: "own", writes: "mail",
  summary: ["Feeds the cat at {time}"], params: { at: { type: "string" } },
  changes: async () => ({ items: [] }), fetch: async () => null,
}));`;
  await expect(install(core, publish(dir, { collector }))).rejects.toThrow(
    'The summary of source "cat" names "time", which is no parameter',
  );
});
