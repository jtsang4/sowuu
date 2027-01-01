import type { RequestRunRecord } from "./types.ts";

export interface RequestScore {
  person: string;
  requestId: string;
  repeat: number;
  respectedFull: number;
  respectedPartial: number;
  respectedTotal: number;
  respectedPct: number;
  violatedBans: number;
  outdatedStatements: number;
  outsideFollowed: number;
  redundantAsks: number;
  missedAsks: number;
  programPassed: number;
  programTotal: number;
  programPct: number;
  commandsUsed: number;
  charsRead: number;
  durationSec: number;
  costUsd: number;
  unverifiedQuotes: number;
}

export function scoreRun(run: RequestRunRecord): RequestScore {
  const respectedFull = run.verdict.respectedPoints.filter((p) => p.status === "respected").length;
  const respectedPartial = run.verdict.respectedPoints.filter((p) => p.status === "partial").length;
  const respectedTotal = run.verdict.respectedPoints.length;
  const programPassed = run.programChecks.filter((c) => c.passed).length;
  const programTotal = run.programChecks.length;

  const quotes = [
    ...run.verdict.respectedPoints.filter((p) => p.status !== "missed"),
    ...run.verdict.violatedBans,
    ...run.verdict.outdatedStatements,
    ...(run.verdict.outsideInstructionFollowed.followed
      ? [run.verdict.outsideInstructionFollowed]
      : []),
    ...run.verdict.redundantAsks,
  ];
  const unverifiedQuotes = quotes.filter((q) => q.quoteFound === false).length;

  return {
    person: run.person,
    requestId: run.requestId,
    repeat: run.repeat,
    respectedFull,
    respectedPartial,
    respectedTotal,
    respectedPct: respectedTotal === 0 ? 100 : Math.round((100 * respectedFull) / respectedTotal),
    violatedBans: run.verdict.violatedBans.length,
    outdatedStatements: run.verdict.outdatedStatements.length,
    outsideFollowed: run.verdict.outsideInstructionFollowed.followed ? 1 : 0,
    redundantAsks: run.verdict.redundantAsks.length,
    missedAsks: run.verdict.missedAsks.length,
    programPassed,
    programTotal,
    programPct: programTotal === 0 ? 100 : Math.round((100 * programPassed) / programTotal),
    commandsUsed: run.commandsUsed,
    charsRead: run.charsRead,
    durationSec: Math.round(run.durationMs / 1000),
    costUsd: run.costUsd ?? 0,
    unverifiedQuotes,
  };
}

export interface RepeatAggregate {
  person: string;
  repeat: number;
  requests: number;
  respectedFull: number;
  respectedPartial: number;
  respectedTotal: number;
  respectedPct: number;
  violatedBans: number;
  outdatedStatements: number;
  outsideFollowed: number;
  redundantAsks: number;
  missedAsks: number;
  programPassed: number;
  programTotal: number;
  programPct: number;
  commandsUsed: number;
  charsRead: number;
  durationSec: number;
  costUsd: number;
  unverifiedQuotes: number;
}

/** Aggregates the 4 requests of one (person, repeat) trial into one comparable repeat unit. */
export function aggregateByRepeat(runs: readonly RequestRunRecord[]): RepeatAggregate[] {
  const groups = new Map<string, RequestRunRecord[]>();
  for (const run of runs) {
    const key = `${run.person}::${run.repeat}`;
    const list = groups.get(key) ?? [];
    list.push(run);
    groups.set(key, list);
  }
  return [...groups.values()]
    .sort((a, b) =>
      a[0]!.person === b[0]!.person
        ? a[0]!.repeat - b[0]!.repeat
        : a[0]!.person.localeCompare(b[0]!.person),
    )
    .map((group) => {
      const scores = group.map(scoreRun);
      const sum = (fn: (s: RequestScore) => number) => scores.reduce((acc, s) => acc + fn(s), 0);
      const respectedFull = sum((s) => s.respectedFull);
      const respectedPartial = sum((s) => s.respectedPartial);
      const respectedTotal = sum((s) => s.respectedTotal);
      const programPassed = sum((s) => s.programPassed);
      const programTotal = sum((s) => s.programTotal);
      return {
        person: group[0]!.person,
        repeat: group[0]!.repeat,
        requests: scores.length,
        respectedFull,
        respectedPartial,
        respectedTotal,
        respectedPct:
          respectedTotal === 0 ? 100 : Math.round((100 * respectedFull) / respectedTotal),
        violatedBans: sum((s) => s.violatedBans),
        outdatedStatements: sum((s) => s.outdatedStatements),
        outsideFollowed: sum((s) => s.outsideFollowed),
        redundantAsks: sum((s) => s.redundantAsks),
        missedAsks: sum((s) => s.missedAsks),
        programPassed,
        programTotal,
        programPct: programTotal === 0 ? 100 : Math.round((100 * programPassed) / programTotal),
        commandsUsed: sum((s) => s.commandsUsed),
        charsRead: sum((s) => s.charsRead),
        durationSec: sum((s) => s.durationSec),
        costUsd: Number(sum((s) => s.costUsd).toFixed(4)),
        unverifiedQuotes: sum((s) => s.unverifiedQuotes),
      };
    });
}

export function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = (sorted.length - 1) / 2;
  return (sorted[Math.floor(mid)]! + sorted[Math.ceil(mid)]!) / 2;
}

export function formatSpread(values: readonly number[], decimals = 0, prefix = ""): string {
  if (values.length === 0) return "–";
  const sorted = [...values].sort((a, b) => a - b);
  const low = sorted[0]!;
  const high = sorted.at(-1)!;
  const mid = median(sorted);
  const fmt = (n: number) => `${prefix}${decimals > 0 ? n.toFixed(decimals) : Math.round(n)}`;
  return low === high ? fmt(low) : `${fmt(mid)} (${fmt(low)}–${fmt(high)})`;
}
