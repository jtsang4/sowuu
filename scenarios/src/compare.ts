import * as fs from "node:fs";
import { join } from "node:path";
import type { Facts } from "./facts.ts";
import type { Verdict } from "./judge.ts";
import { MEASURES } from "./measures.ts";
import { Records } from "./records.ts";
import type { RunState } from "./run.ts";

export interface RunResult {
  person: string;
  story: string;
  version: string;
  models?: string;
  facts: Facts;
  verdict: Verdict;
}

export function runsIn(out: string, label: string): Records[] {
  const dir = join(out, "runs", label);
  if (!fs.existsSync(dir)) throw new Error(`There is no set "${label}" in ${join(out, "runs")}`);
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .map((name) => new Records(join(dir, name)));
}

/** The runs of a set that are over. */
export function readSet(out: string, label: string): RunResult[] {
  return runsIn(out, label).flatMap((records) => {
    const run = records.read<RunState>("run.json");
    const facts = records.read<Facts>("facts.json");
    const verdict = records.read<Verdict>("verdict.json");
    if (run?.phase !== "judged" || !facts || !verdict) return [];
    return [
      {
        person: run.person,
        story: facts.checkedStory ?? run.story,
        version: run.version,
        models: [run.worker, run.player, run.judge, run.effort].join(" "),
        facts,
        verdict,
      },
    ];
  });
}

const middle = (sorted: number[]): number => {
  const at = (sorted.length - 1) / 2;
  return (sorted[Math.floor(at)]! + sorted[Math.ceil(at)]!) / 2;
};

/** The middle value and the whole spread: `2 (0–5)`. */
export function spread(values: number[]): string {
  if (values.length === 0) return "–";
  const sorted = values.toSorted((a, b) => a - b);
  const [low, high] = [sorted[0]!, sorted.at(-1)!];
  return low === high ? `${low}` : `${middle(sorted)} (${low}–${high})`;
}

/**
 * Whether two sets differ more than runs of one set do. They only count as different when not one value of the one
 * lies among those of the other, which says little with less than three runs each.
 */
function difference(before: number[], after: number[], better: "more" | "less" | null): string {
  if (!better || before.length === 0 || after.length === 0) return "";
  const isMore = Math.min(...after) > Math.max(...before);
  const isLess = Math.max(...after) < Math.min(...before);
  if (!isMore && !isLess) return "";
  const word = isMore === (better === "more") ? "better" : "worse";
  return Math.min(before.length, after.length) < 3 ? `${word}?` : word;
}

/** One table for all people together, and one for each of them. The first set is what the others are compared with. */
export function compare(sets: { label: string; runs: RunResult[] }[]): string {
  const [first] = sets;
  const differentModels =
    new Set(sets.flatMap(({ runs }) => runs.map((run) => run.models))).size > 1;
  const table = (title: string, of: (run: RunResult) => boolean) => {
    const chosen = sets.map(({ label, runs }) => ({ label, runs: runs.filter(of) }));
    const head = chosen.map(({ label, runs }) => `${label} (${runs.length})`);
    const refused = chosen.some(({ runs }) => runs.some(({ facts }) => facts.trouble?.length));
    const rows = MEASURES.map((measure) => {
      const values = chosen.map(({ runs }) =>
        runs.map(({ facts, verdict }) => measure.of(facts, verdict)),
      );
      const cells = values.map((list, n) => {
        const mark =
          n === 0 || refused || differentModels || changed.length > 0
            ? ""
            : difference(values[0]!, list, measure.better);
        return `${spread(list)}${mark && ` **${mark}**`}`;
      });
      return `| ${measure.name.replace(/^ +/, "– ")} | ${cells.join(" | ")} |`;
    });
    return [
      `## ${title}`,
      ...(refused ? ["**Not comparable:** the harness refused an agent call. See report.md."] : []),
      "",
      `| | ${head.join(" | ")} |`,
      `| --- |${" ---: |".repeat(head.length)}`,
      ...rows,
    ].join("\n");
  };
  const people = [...new Set(sets.flatMap(({ runs }) => runs.map(({ person }) => person)))].sort();
  const shared = people.filter((name) =>
    sets.every(({ runs }) => runs.some(({ person }) => person === name)),
  );
  const changed = people.filter((name) => {
    const runs = sets.flatMap((set) => set.runs.filter(({ person }) => person === name));
    return new Set(runs.map(({ story }) => story)).size > 1;
  });
  return [
    ...(differentModels ? ["**Not comparable:** the models or their effort differ."] : []),
    ...(changed.length > 0
      ? [`**Not comparable:** the files of ${changed.join(", ")} changed between these runs.`]
      : []),
    `Each value is the middle one, with the lowest and the highest. "better" and "worse" compare with ${first!.label}, ` +
      'and only if all runs lie on one side. "?" means fewer than three runs.',
    ...(shared.length > 1
      ? [table(`All ${shared.length} people in every set`, ({ person }) => shared.includes(person))]
      : []),
    ...people.map((name) => table(name, ({ person }) => person === name)),
  ].join("\n\n");
}
