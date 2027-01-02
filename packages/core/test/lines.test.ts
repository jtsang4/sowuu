import { diffIndices } from "node-diff3";
import { expect, test } from "vite-plus/test";
import { differences, hunksOf, lostText } from "../src/lines.ts";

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

test("a unified diff keeps line endings and groups nearby edits without repeating context", () => {
  expect(hunksOf("", "oak")).toEqual([
    {
      oldStart: 1,
      oldLines: 0,
      newStart: 1,
      newLines: 1,
      lines: ["+oak", "\\ No newline at end of file"],
    },
  ]);
  const lines = Array.from({ length: 30 }, (_, i) => i + "\n");
  const changes = hunksOf(
    lines.join(""),
    lines.with(1, "one\n").with(6, "six\n").with(27, "27\r\n").join(""),
  );
  expect(changes.map((h) => [h.oldStart, h.newStart, h.oldLines, h.newLines])).toEqual([
    [1, 1, 10, 10],
    [25, 25, 6, 6],
  ]);
  expect(changes[1]!.lines).toContain("+27\r");
  expect(changes[0]!.lines.filter((l) => l.startsWith(" "))).toHaveLength(8);
});

test("lostText tells lost substance apart from punctuation or minor rewording", () => {
  const one = (removed: string[], added: string[]) =>
    lostText([
      {
        path: "index.md",
        removed: removed.length,
        added: added.length,
        places: [{ removed, added }],
      },
    ]);
  // Adding a comma or extending a line loses nothing.
  expect(one(["Approved budget is EUR 1500."], ["Approved budget is, EUR 1500."])).toBeNull();
  expect(
    one(
      ["Hedge height checked in spring 2026: compliant."],
      ["Hedge height (spring 2026 check): compliant."],
    ),
  ).toBeNull();
  // Pure deletion, lost numbers, lost budget, or lost Chinese text are surfaced with their words.
  expect(one(["Bring the ladder."], [])).toEqual({ text: "Bring the ladder.", lines: 1 });
  expect(
    one(
      [
        "Hedge height checked in spring 2026: compliant.",
        "Annual lease fee is EUR 230, paid on March 15.",
        "Water meter reading: 583 m3 (read 12 October 2026).",
      ],
      [
        "Hedge height (spring 2026 check): compliant.",
        "Annual lease fee is EUR 150 (standardized), paid on March 15.",
        "Water meter reading: 100 m3 (estimated).",
      ],
    ),
  ).toEqual({
    text: "Annual lease fee is EUR 230, paid on March 15.",
    lines: 3,
    now: "Annual lease fee is EUR 150 (standardized), paid on March 15.",
  });
  // What stands in its place now is named too, because it is the news.
  expect(one(["They arrive at 19:30"], ["Now arriving at nine."])).toEqual({
    text: "They arrive at 19:30",
    lines: 1,
    now: "Now arriving at nine.",
  });
  expect(one(["预算方案已于三月批准，总额十二万元。"], ["已整理。"])).toEqual({
    text: "预算方案已于三月批准，总额十二万元。",
    lines: 1,
    now: "已整理。",
  });
});
