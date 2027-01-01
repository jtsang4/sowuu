import { expect, test } from "vite-plus/test";
import { fit } from "../src/fit.ts";
import type { Passage } from "../src/fit.ts";

const day = (n: number) => `2026-12-${String(n).padStart(2, "0")}T10:00:00.000Z`;
const written = (...passages: [number, string][]): { passages: Passage[] } => ({
  passages: passages.map(([n, text]) => ({ text, at: day(n) })),
});
const timeOf = ({ at }: Passage) => Date.parse(at!);
const length = (places: { passages: Passage[] }[]) =>
  places.flatMap(({ passages }) => passages).reduce((sum, { text }) => sum + text.length, 0);

test("a long passage gives way before a short one, and keeps its beginning and its end", () => {
  const ban = "The export must never contain prices.";
  const long = `Look at this. ${"lorem ".repeat(2000)}Keep the old format.`;
  const { places, left, shortened } = fit([written([1, ban], [2, long])], 1000, timeOf);
  expect(left).toBeNull();
  expect(shortened).toBe(1);
  const [first, second] = places[0]!.passages;
  expect(first!.text).toBe(ban);
  expect(second!.text).toMatch(/^Look at this\. .* … .*Keep the old format\.$/);
  expect(length(places)).toBe(1000);
  const shown = second!.text.length - " … ".length;
  expect(second!.missing).toBe(long.length - shown);
});

test("repeats come once, and then the oldest go, which the answer says", () => {
  const many = Array.from({ length: 20 }, (_, i): [number, string] => [
    i + 1,
    String.fromCharCode(97 + i).repeat(100),
  ]);
  const old = written(...many.slice(0, 10), [10, "go on"], [10, "go  on"]);
  const { places, left } = fit([written(...many.slice(10)), old], 500, timeOf);
  expect(left).toEqual({ passages: 17, latest: Date.parse(day(15)) });
  expect(places).toHaveLength(1);
  expect(places[0]!.passages.map(({ at }) => at)).toEqual([16, 17, 18, 19, 20].map(day));
  const [only] = fit([old], 10_000, timeOf).places;
  expect(only!.passages.at(-1)).toEqual({ text: "go on", at: day(10), times: 2 });
});

test("what has the word that somebody asked for goes last", () => {
  const many = Array.from({ length: 20 }, (_, i): [number, string] => [i + 2, `${i}`.repeat(160)]);
  const place = written([1, "never show prices"], ...many);
  const { places } = fit([place], 500, timeOf, (text) => text.includes("prices"));
  expect(places[0]!.passages[0]!.text).toBe("never show prices");
  expect(places[0]!.passages.length).toBeGreaterThan(1);
});

test("higher priority places are kept before lower ones, and per-place overhead bounds hundreds of places", () => {
  const user = { ...written([1, "Never ship without tests"]), isUser: true };
  const unknown = Array.from({ length: 10 }, (_, i) => ({
    ...written([i + 2, "x".repeat(200)]),
    isUser: false,
  }));
  const { places } = fit([user, ...unknown], 800, timeOf, () => true, {
    priority: (p) => (p.isUser ? 1 : 0),
  });
  expect(places.some((p) => p.isUser)).toBe(true);

  const many = Array.from({ length: 300 }, (_, i) => written([1, `see https://x.example/${i}`]));
  const capped = fit(many, 6000, timeOf, () => true, { placeCost: 80, passageCost: 10 });
  expect(capped.places.length).toBeLessThan(80);
  expect(capped.left?.passages).toBe(300 - capped.places.length);
});
