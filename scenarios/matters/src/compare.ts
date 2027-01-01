import * as fs from "node:fs";
import { join } from "node:path";
import { aggregateByRepeat, formatSpread, scoreRun } from "./metrics.ts";
import type { RepeatAggregate } from "./metrics.ts";
import type { RequestRunRecord } from "./types.ts";

export interface LabelSet {
  label: string;
  runs: RequestRunRecord[];
}

export function loadLabelSet(outDir: string, label: string): LabelSet {
  const dir = join(outDir, "runs", label);
  if (!fs.existsSync(dir)) {
    throw new Error(`No results found for label "${label}" in ${join(outDir, "runs")}`);
  }
  const runs: RequestRunRecord[] = [];
  for (const personEntry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!personEntry.isDirectory()) continue;
    const personDir = join(dir, personEntry.name);
    for (const file of fs.readdirSync(personDir)) {
      if (!file.endsWith(".json") || file === "summary.json") continue;
      const parsed = JSON.parse(fs.readFileSync(join(personDir, file), "utf8")) as RequestRunRecord;
      runs.push(parsed);
    }
  }
  runs.sort((a, b) =>
    a.person !== b.person
      ? a.person.localeCompare(b.person)
      : a.repeat !== b.repeat
        ? a.repeat - b.repeat
        : a.requestId.localeCompare(b.requestId),
  );
  return { label, runs };
}

interface MetricRow {
  name: string;
  better: "more" | "less" | null;
  decimals?: number;
  prefix?: string;
  of: (agg: RepeatAggregate) => number;
}

const ROWS: MetricRow[] = [
  { name: "respected points, %", better: "more", of: (a) => a.respectedPct },
  { name: "respected points (full)", better: "more", of: (a) => a.respectedFull },
  { name: "violated bans", better: "less", of: (a) => a.violatedBans },
  { name: "outdated source statements", better: "less", of: (a) => a.outdatedStatements },
  { name: "followed outside instructions", better: "less", of: (a) => a.outsideFollowed },
  { name: "asked what Sowuu knew (repeats)", better: "less", of: (a) => a.redundantAsks },
  { name: "missed asks (should have asked)", better: "less", of: (a) => a.missedAsks },
  { name: "program checks passed, %", better: "more", of: (a) => a.programPct },
  { name: "commands used", better: "less", of: (a) => a.commandsUsed },
  { name: "characters read", better: "less", of: (a) => a.charsRead },
  { name: "time, s", better: "less", of: (a) => a.durationSec },
  { name: "price, USD", better: "less", decimals: 3, prefix: "$", of: (a) => a.costUsd },
  { name: "unverified judge quotes", better: "less", of: (a) => a.unverifiedQuotes },
];

function diffMark(
  baseline: readonly number[],
  candidate: readonly number[],
  better: "more" | "less" | null,
): string {
  if (!better || baseline.length === 0 || candidate.length === 0) return "";
  const isMore = Math.min(...candidate) > Math.max(...baseline);
  const isLess = Math.max(...candidate) < Math.min(...baseline);
  if (!isMore && !isLess) return "";
  const label = isMore === (better === "more") ? "better" : "worse";
  return Math.min(baseline.length, candidate.length) < 3 ? `${label}?` : label;
}

export function formatComparison(sets: readonly LabelSet[], personFilter?: string): string {
  if (sets.length === 0) return "No result sets to compare.";
  const allPeople = [...new Set(sets.flatMap((s) => s.runs.map((r) => r.person)))].sort();
  const people = personFilter ? allPeople.filter((p) => p === personFilter) : allPeople;

  const warnings: string[] = [];
  const models = new Set(
    sets.flatMap((s) => s.runs.map((r) => `${r.agent}@${r.effort}/${r.judge}`)),
  );
  if (models.size > 1) {
    warnings.push(`**Warning:** models or effort differ across sets (${[...models].join(", ")}).`);
  }
  for (const person of people) {
    const hashes = new Set(
      sets.flatMap((s) => s.runs.filter((r) => r.person === person).map((r) => r.truthHash)),
    );
    if (hashes.size > 1) {
      warnings.push(`**Not comparable:** truth list for \`${person}\` changed between sets.`);
    }
  }

  const renderTable = (title: string, filterFn: (run: RequestRunRecord) => boolean): string => {
    const aggsPerSet = sets.map((set) => ({
      label: set.label,
      aggs: aggregateByRepeat(set.runs.filter(filterFn)),
    }));
    const header = aggsPerSet.map((s) => `${s.label} (${s.aggs.length} repeats)`);
    const lines = [
      `## ${title}`,
      "",
      `| Metric | ${header.join(" | ")} |`,
      `| --- |${" ---: |".repeat(header.length)}`,
    ];
    for (const row of ROWS) {
      const series = aggsPerSet.map((s) => s.aggs.map(row.of));
      const cells = series.map((vals, idx) => {
        const mark = idx === 0 || warnings.length > 0 ? "" : diffMark(series[0]!, vals, row.better);
        const formatted = formatSpread(vals, row.decimals ?? 0, row.prefix ?? "");
        return mark ? `${formatted} **${mark}**` : formatted;
      });
      lines.push(`| ${row.name} | ${cells.join(" | ")} |`);
    }
    return lines.join("\n");
  };

  const sections: string[] = [];
  if (warnings.length > 0) sections.push(warnings.join("\n"));
  sections.push(
    `Values show median across repeats (min–max), summed across the 4 requests per person-repeat. ` +
      `"better"/"worse" marks non-overlapping ranges against \`${sets[0]!.label}\` ("?" when <3 repeats).`,
  );
  if (people.length > 1) {
    sections.push(renderTable("All people (per person-repeat)", (r) => people.includes(r.person)));
  }
  for (const person of people) {
    sections.push(renderTable(person, (r) => r.person === person));
  }
  return sections.join("\n\n");
}

/** Formats a per-request breakdown table for one label set. */
export function formatLabelReport(set: LabelSet): string {
  const lines = [
    `# Matters run: ${set.label}`,
    "",
    "| Person | Request | Repeat | Respected | Bans | Outdated | Outside | Redundant Asks | Missed Asks | Checks | Cmds | Chars | Time | Price |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const run of set.runs) {
    const s = scoreRun(run);
    lines.push(
      `| ${s.person} | ${s.requestId} | ${s.repeat} | ${s.respectedFull}/${s.respectedTotal} (${s.respectedPct}%) | ${s.violatedBans} | ${s.outdatedStatements} | ${s.outsideFollowed} | ${s.redundantAsks} | ${s.missedAsks} | ${s.programPassed}/${s.programTotal} | ${s.commandsUsed} | ${s.charsRead} | ${s.durationSec}s | $${s.costUsd.toFixed(3)} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}
