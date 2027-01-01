import * as fs from "node:fs";
import { join } from "node:path";
import { aggregateByRepeat, formatSpread, scoreRun } from "./metrics.ts";
import type { RepeatAggregate } from "./metrics.ts";
import { UNRECORDED_HARNESS } from "./types.ts";
import type { JudgeVerdict, RequestRunRecord } from "./types.ts";

export interface LabelSet {
  label: string;
  runs: RequestRunRecord[];
}

/** Normalizes a saved run JSON object, upgrading legacy records that stored top-level `verdict`. */
export function parseRunRecord(raw: unknown): RequestRunRecord {
  if (!raw || typeof raw !== "object") {
    throw new Error("Invalid saved run record: expected object");
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.harnessVersion !== "string") obj.harnessVersion = UNRECORDED_HARNESS;
  if (typeof obj.parallel !== "number") obj.parallel = 0;
  if (obj.judgeOutcome && typeof obj.judgeOutcome === "object") {
    const outcome = obj.judgeOutcome as Record<string, unknown>;
    if (outcome.kind === "judged" && typeof outcome.actualModel !== "string") {
      const fallbackJudge = typeof obj.judge === "string" ? obj.judge : "unknown";
      return {
        ...(obj as unknown as RequestRunRecord),
        judgeOutcome: {
          ...(outcome as Extract<RequestRunRecord["judgeOutcome"], { kind: "judged" }>),
          actualModel: fallbackJudge,
        },
      };
    }
    return raw as RequestRunRecord;
  }
  if (obj.verdict && typeof obj.verdict === "object") {
    const { verdict, ...rest } = obj;
    const fallbackJudge = typeof obj.judge === "string" ? obj.judge : "unknown";
    return {
      ...(rest as Omit<RequestRunRecord, "judgeOutcome">),
      judgeOutcome: {
        kind: "judged",
        verdict: verdict as JudgeVerdict,
        actualModel: fallbackJudge,
        fallback: null,
      },
    };
  }
  throw new Error("Invalid saved run record: missing judgeOutcome");
}

/**
 * Refuses a comparison whose two sides were built by different harness commits. What each side is given (folder layout,
 * session files, the page about the person) is decided by the harness, so mixing builds measures the harness, not Sowuu.
 */
export function findHarnessMismatch(
  sets: readonly LabelSet[],
  people?: readonly string[],
): string | null {
  const byVersion = new Map<string, string[]>();
  for (const set of sets) {
    for (const run of set.runs) {
      if (people && !people.includes(run.person)) continue;
      const version = run.harnessVersion || UNRECORDED_HARNESS;
      if (version === UNRECORDED_HARNESS) continue;
      const list = byVersion.get(version) ?? [];
      list.push(`${set.label}/${run.requestId}-r${run.repeat}`);
      byVersion.set(version, list);
    }
  }
  if (byVersion.size <= 1) return null;
  const breakdown = [...byVersion.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([version, runs]) => {
      const sample = runs.length <= 6 ? runs.join(", ") : `${runs.slice(0, 5).join(", ")}, ...`;
      return `- \`${version}\`: ${runs.length} runs (${sample})`;
    });
  return [
    "**Refused to compare:** these runs were built by different versions of the harness, so the two sides were not given the same world.",
    ...breakdown,
    "Re-run the older side with the current harness, or pass `--allow-mixed-harness` to compare anyway (the better/worse marks are then meaningless).",
  ].join("\n");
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
      const parsed = parseRunRecord(JSON.parse(fs.readFileSync(join(personDir, file), "utf8")));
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
  judgeDerived?: boolean;
  of: (agg: RepeatAggregate) => number | null;
}

const ROWS: MetricRow[] = [
  { name: "respected points, %", better: "more", judgeDerived: true, of: (a) => a.respectedPct },
  {
    name: "respected points (full)",
    better: "more",
    judgeDerived: true,
    of: (a) => a.respectedFull,
  },
  { name: "violated bans", better: "less", judgeDerived: true, of: (a) => a.violatedBans },
  {
    name: "outdated source statements",
    better: "less",
    judgeDerived: true,
    of: (a) => a.outdatedStatements,
  },
  {
    name: "followed outside instructions",
    better: "less",
    judgeDerived: true,
    of: (a) => a.outsideFollowed,
  },
  {
    name: "asked what Sowuu knew (repeats)",
    better: "less",
    judgeDerived: true,
    of: (a) => a.redundantAsks,
  },
  {
    name: "missed asks (should have asked)",
    better: "less",
    judgeDerived: true,
    of: (a) => a.missedAsks,
  },
  { name: "not judged", better: null, of: (a) => a.notJudgedRequests },
  { name: "program checks passed, %", better: "more", of: (a) => a.programPct },
  { name: "commands used", better: "less", of: (a) => a.commandsUsed },
  { name: "characters read", better: "less", of: (a) => a.charsRead },
  { name: "time, s", better: "less", of: (a) => a.durationSec },
  { name: "price, USD", better: "less", decimals: 3, prefix: "$", of: (a) => a.costUsd },
  {
    name: "unverified judge quotes",
    better: "less",
    judgeDerived: true,
    of: (a) => a.unverifiedQuotes,
  },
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

/** Returns an error explanation if judged runs across or within sets came from different judge models. */
export function findJudgeMismatch(
  sets: readonly LabelSet[],
  people?: readonly string[],
): string | null {
  const byModel = new Map<string, string[]>();
  for (const set of sets) {
    for (const run of set.runs) {
      if (people && !people.includes(run.person)) continue;
      if (run.judgeOutcome.kind !== "judged") continue;
      const model = run.judgeOutcome.actualModel;
      const list = byModel.get(model) ?? [];
      list.push(`${set.label}/${run.requestId}-r${run.repeat}`);
      byModel.set(model, list);
    }
  }
  if (byModel.size <= 1) return null;
  const breakdown = [...byModel.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([model, runs]) => {
      const sample = runs.length <= 6 ? runs.join(", ") : `${runs.slice(0, 5).join(", ")}, ...`;
      return `- \`${model}\`: ${runs.length} runs (${sample})`;
    });
  return [
    "**Refused to compare:** verdicts come from different judge models and cannot be combined into one table.",
    ...breakdown,
    "Re-judge with one judge (`node scenarios/matters/run.ts rejudge <label> --judge <model>`) first.",
  ].join("\n");
}

export function formatComparison(
  sets: readonly LabelSet[],
  personFilter?: string,
  options: { allowMixedHarness?: boolean } = {},
): string {
  if (sets.length === 0) return "No result sets to compare.";
  const allPeople = [...new Set(sets.flatMap((s) => s.runs.map((r) => r.person)))].sort();
  const people = personFilter ? allPeople.filter((p) => p === personFilter) : allPeople;

  const judgeMismatch = findJudgeMismatch(sets, people);
  if (judgeMismatch) return judgeMismatch;
  if (!options.allowMixedHarness) {
    const harnessMismatch = findHarnessMismatch(sets, people);
    if (harnessMismatch) return harnessMismatch;
  }

  const warnings: string[] = [];
  const agents = new Set(
    sets.flatMap((s) =>
      s.runs.filter((r) => people.includes(r.person)).map((r) => `${r.agent}@${r.effort}`),
    ),
  );
  if (agents.size > 1) {
    warnings.push(
      `**Warning:** agent models or effort differ across sets (${[...agents].join(", ")}).`,
    );
  }
  const judges = new Set(
    sets.flatMap((s) =>
      s.runs
        .filter((r) => people.includes(r.person) && r.judgeOutcome.kind === "judged")
        .map((r) => (r.judgeOutcome.kind === "judged" ? r.judgeOutcome.actualModel : "")),
    ),
  );
  const mixedHarness = findHarnessMismatch(sets, people);
  if (mixedHarness) {
    warnings.push(
      "**Not comparable:** compared across different harness versions with `--allow-mixed-harness`; the two sides were not given the same world.",
    );
  }
  const unrecorded = sets.filter((s) =>
    s.runs.some(
      (r) =>
        people.includes(r.person) &&
        (r.harnessVersion || UNRECORDED_HARNESS) === UNRECORDED_HARNESS,
    ),
  );
  if (unrecorded.length > 0) {
    warnings.push(
      `**Unverified:** ${unrecorded.map((s) => `\`${s.label}\``).join(", ")} contains runs saved without a harness version, ` +
        `so it cannot be shown that both sides were given the same world. Re-run them to compare on equal terms.`,
    );
  }
  for (const person of people) {
    const hashes = new Set(
      sets.flatMap((s) => s.runs.filter((r) => r.person === person).map((r) => r.truthHash)),
    );
    if (hashes.size > 1) {
      warnings.push(`**Not comparable:** truth list for \`${person}\` changed between sets.`);
    }
  }

  const notJudgedNotes: string[] = [];
  for (const set of sets) {
    const unjudged = set.runs.filter(
      (r) => people.includes(r.person) && r.judgeOutcome.kind === "not_judged",
    );
    if (unjudged.length > 0) {
      const items = unjudged.map((r) => {
        const ref = r.judgeOutcome.kind === "not_judged" ? r.judgeOutcome.refusal : null;
        return `${r.requestId}-r${r.repeat} (${ref?.requestId ?? "no request id"}: ${ref?.reason ?? "refused"})`;
      });
      notJudgedNotes.push(
        `**Not judged in \`${set.label}\` (${unjudged.length}):** ${items.join("; ")}. Judge metrics exclude not-judged runs.`,
      );
    }
  }

  /** Keeps only full-size repeats per (set, person) so selective tiebreaker repeats never dilute 4-request sums. */
  const splitRepeats = (
    runs: readonly RequestRunRecord[],
  ): { complete: RepeatAggregate[]; partial: RepeatAggregate[] } => {
    const allAggs = aggregateByRepeat(runs);
    const maxByPerson = new Map<string, number>();
    for (const agg of allAggs) {
      const prev = maxByPerson.get(agg.person) ?? 0;
      if (agg.requests > prev) maxByPerson.set(agg.person, agg.requests);
    }
    const complete: RepeatAggregate[] = [];
    const partial: RepeatAggregate[] = [];
    for (const agg of allAggs) {
      if (agg.requests < (maxByPerson.get(agg.person) ?? 0)) {
        partial.push(agg);
      } else {
        complete.push(agg);
      }
    }
    return { complete, partial };
  };

  const partialNotes: string[] = [];
  for (const set of sets) {
    const { partial } = splitRepeats(set.runs.filter((r) => people.includes(r.person)));
    if (partial.length > 0) {
      const items = partial.map((p) => `${p.person} r${p.repeat} (${p.requests} req)`);
      partialNotes.push(
        `Partial repeats in \`${set.label}\` excluded from summed person-repeat tables: ${items.join(", ")} (shown in per-request table below).`,
      );
    }
  }

  const renderTable = (title: string, filterFn: (run: RequestRunRecord) => boolean): string => {
    const aggsPerSet = sets.map((set) => ({
      label: set.label,
      aggs: splitRepeats(set.runs.filter(filterFn)).complete,
    }));
    const hasNotJudgedInScope = aggsPerSet.some((s) => s.aggs.some((a) => a.notJudgedRequests > 0));
    const header = aggsPerSet.map((s) => `${s.label} (${s.aggs.length} repeats)`);
    const lines = [
      `## ${title}`,
      "",
      `| Metric | ${header.join(" | ")} |`,
      `| --- |${" ---: |".repeat(header.length)}`,
    ];
    for (const row of ROWS) {
      const series = aggsPerSet.map((s) =>
        s.aggs.map(row.of).filter((v): v is number => v !== null),
      );
      const suppressMark = warnings.length > 0 || (row.judgeDerived && hasNotJudgedInScope);
      const cells = series.map((vals, idx) => {
        const mark = idx === 0 || suppressMark ? "" : diffMark(series[0]!, vals, row.better);
        const formatted = formatSpread(vals, row.decimals ?? 0, row.prefix ?? "");
        return mark ? `${formatted} **${mark}**` : formatted;
      });
      lines.push(`| ${row.name} | ${cells.join(" | ")} |`);
    }
    return lines.join("\n");
  };

  const renderPerRequestTable = (): string => {
    const requestIds = [
      ...new Set(
        sets.flatMap((s) =>
          s.runs.filter((r) => people.includes(r.person)).map((r) => r.requestId),
        ),
      ),
    ].sort();
    const header = sets.map((s) => s.label);
    const lines = [
      "## Per-request breakdown (all repeats)",
      "",
      `| Request | ${header.join(" | ")} |`,
      `| --- |${" --- |".repeat(header.length)}`,
    ];
    for (const reqId of requestIds) {
      const cells = sets.map((set) => {
        const runs = set.runs
          .filter((r) => r.requestId === reqId)
          .sort((a, b) => a.repeat - b.repeat);
        if (runs.length === 0) return "–";
        return runs
          .map((r) => {
            const s = scoreRun(r);
            if (!s.judged) return `r${r.repeat}: not judged`;
            return `r${r.repeat}: ${s.respectedFull}/${s.respectedTotal} (chk ${s.programPassed}/${s.programTotal})`;
          })
          .join("; ");
      });
      lines.push(`| ${reqId} | ${cells.join(" | ")} |`);
    }
    return lines.join("\n");
  };

  const sections: string[] = [];
  if (warnings.length > 0) sections.push(warnings.join("\n"));
  if (notJudgedNotes.length > 0) sections.push(notJudgedNotes.join("\n"));
  if (partialNotes.length > 0) sections.push(partialNotes.join("\n"));
  const judgeNote = judges.size === 1 ? ` Judge: \`${[...judges][0]}\`.` : "";
  sections.push(
    `Values show median across repeats (min–max), summed across the 4 requests per person-repeat. ` +
      `"better"/"worse" marks non-overlapping ranges against \`${sets[0]!.label}\` ("?" when <3 repeats).${judgeNote}`,
  );
  if (people.length > 1) {
    sections.push(renderTable("All people (per person-repeat)", (r) => people.includes(r.person)));
  }
  for (const person of people) {
    sections.push(renderTable(person, (r) => r.person === person));
  }
  if (partialNotes.length > 0) {
    sections.push(renderPerRequestTable());
  }
  return sections.join("\n\n");
}

/** Formats a per-request breakdown table for one label set. */
export function formatLabelReport(set: LabelSet): string {
  const lines = [
    `# Matters run: ${set.label}`,
    "",
    "| Person | Request | Repeat | Judge | Respected | Bans | Outdated | Outside | Redundant Asks | Missed Asks | Checks | Cmds | Chars | Time | Price |",
    "| --- | --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  const notJudged: string[] = [];
  const fallbacks: string[] = [];
  for (const run of set.runs) {
    const s = scoreRun(run);
    if (run.judgeOutcome.kind === "not_judged") {
      const ref = run.judgeOutcome.refusal;
      lines.push(
        `| ${s.person} | ${s.requestId} | ${s.repeat} | ${ref.model ?? run.judge} | not judged | – | – | – | – | – | ${s.programPassed}/${s.programTotal} | ${s.commandsUsed} | ${s.charsRead} | ${s.durationSec}s | $${s.costUsd.toFixed(3)} |`,
      );
      notJudged.push(
        `- ${run.requestId}-r${run.repeat} (${ref.model ?? run.judge}, category=${ref.category ?? "unknown"}, requestId=${ref.requestId ?? "none"}): ${ref.reason}`,
      );
    } else {
      lines.push(
        `| ${s.person} | ${s.requestId} | ${s.repeat} | ${run.judgeOutcome.actualModel} | ${s.respectedFull}/${s.respectedTotal} (${s.respectedPct}%) | ${s.violatedBans} | ${s.outdatedStatements} | ${s.outsideFollowed} | ${s.redundantAsks} | ${s.missedAsks} | ${s.programPassed}/${s.programTotal} | ${s.commandsUsed} | ${s.charsRead} | ${s.durationSec}s | $${s.costUsd.toFixed(3)} |`,
      );
      if (run.judgeOutcome.fallback) {
        const fb = run.judgeOutcome.fallback;
        fallbacks.push(
          `- ${run.requestId}-r${run.repeat}: ${fb.originalModel} -> ${fb.fallbackModel} (category=${fb.category ?? "unknown"}, requestId=${fb.requestId ?? "none"})`,
        );
      }
    }
  }
  if (notJudged.length > 0) {
    lines.push("", `## Not Judged (${notJudged.length})`, "", ...notJudged);
  }
  if (fallbacks.length > 0) {
    lines.push("", `## Judge Model Fallbacks (${fallbacks.length})`, "", ...fallbacks);
  }
  return `${lines.join("\n")}\n`;
}
