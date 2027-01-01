import { diffIndices } from "node-diff3";
import { expect, test } from "vite-plus/test";
import { differences } from "../src/lines.ts";

/** Random numbers that are the same in each run. */
function randomFrom(seed: number): (below: number) => number {
  let x = seed;
  return (below) => (x = (x * 48271) % 2147483647) % below;
}

/** The old text with the differences applied to it. */
function applied(old: string[], now: string[]): string[] {
  const found: string[] = [];
  let done = 0;
  for (const {
    old: [from, to],
    now: [start, end],
  } of differences(old, now)) {
    found.push(...old.slice(done, from), ...now.slice(start, end));
    done = to;
  }
  return [...found, ...old.slice(done)];
}

const size = (old: string[], now: string[]) =>
  differences(old, now).reduce((sum, d) => sum + d.old[1] - d.old[0] + d.now[1] - d.now[0], 0);

test("differences lead from one text to the other, and are as few as possible", () => {
  const random = randomFrom(7);
  const text = () => Array.from({ length: random(14) }, () => "abcd"[random(4)]!);
  for (let n = 0; n < 3000; n++) {
    const [old, now] = [text(), text()];
    expect(applied(old, now)).toEqual(now);
    const fewest = diffIndices(old, now).reduce((sum, d) => sum + d.buffer1[1] + d.buffer2[1], 0);
    expect(size(old, now)).toBe(fewest);
  }
});

test("a long text with the same lines again and again does not take long", () => {
  const random = randomFrom(11);
  const values = () => Array.from({ length: 200_000 }, () => String(200 + random(60)));
  // Headings are in both, with other values below each.
  const headed = (lines: string[]) => lines.flatMap((l, i) => (i % 500 ? [l] : [`# ${i}`, l]));
  const [old, now] = [values(), values()];
  const few = old.with(10, "x").with(30_000, "y").with(199_000, "z");
  const started = process.cpuUsage();
  const changed = differences(old, few);
  const all = differences(old, now);
  const between = differences(headed(old), headed(now));
  // In all about half a second. A way that compares each line with all that are equal takes more than a minute.
  expect(process.cpuUsage(started).user / 1e6).toBeLessThan(10);
  expect(changed.map(({ old }) => old[0])).toEqual([10, 30_000, 199_000]);
  expect(all.length).toBeGreaterThan(0);
  expect(between.length).toBeGreaterThan(399);
  expect(applied(headed(old), headed(now)).join("\n") === headed(now).join("\n")).toBe(true);
});
