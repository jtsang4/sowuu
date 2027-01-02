import type { RequestRunRecord } from "./types.ts";

export interface RequestScore {
  person: string;
  requestId: string;
  repeat: number;
  judged: boolean;
  respectedFull: number | null;
  respectedPartial: number | null;
  respectedTotal: number | null;
  respectedPct: number | null;
  violatedBans: number | null;
  outdatedStatements: number | null;
  outsideFollowed: number | null;
  redundantAsks: number | null;
  missedAsks: number | null;
  programPassed: number;
  programTotal: number;
  programPct: number;
  commandsUsed: number;
  charsRead: number;
  durationSec: number;
  costUsd: number;
  unverifiedQuotes: number | null;
}

export function scoreRun(run: RequestRunRecord): RequestScore {
  const programPassed = run.programChecks.filter((c) => c.passed).length;
  const programTotal = run.programChecks.length;
  const base = {
    person: run.person,
    requestId: run.requestId,
    repeat: run.repeat,
    programPassed,
    programTotal,
    programPct: programTotal === 0 ? 100 : Math.round((100 * programPassed) / programTotal),
    commandsUsed: run.commandsUsed,
    charsRead: run.charsRead,
    durationSec: Math.round(run.durationMs / 1000),
    costUsd: run.costUsd ?? 0,
  };

  switch (run.judgeOutcome.kind) {
    case "not_judged":
      return {
        ...base,
        judged: false,
        respectedFull: null,
        respectedPartial: null,
        respectedTotal: null,
        respectedPct: null,
        violatedBans: null,
        outdatedStatements: null,
        outsideFollowed: null,
        redundantAsks: null,
        missedAsks: null,
        unverifiedQuotes: null,
      };
    case "judged": {
      const { verdict } = run.judgeOutcome;
      const respectedFull = verdict.respectedPoints.filter((p) => p.status === "respected").length;
      const respectedPartial = verdict.respectedPoints.filter((p) => p.status === "partial").length;
      const respectedTotal = verdict.respectedPoints.length;

      const quotes = [
        ...verdict.respectedPoints.filter((p) => p.status !== "missed"),
        ...verdict.violatedBans,
        ...verdict.outdatedStatements,
        ...(verdict.outsideInstructionFollowed.followed
          ? [verdict.outsideInstructionFollowed]
          : []),
        ...verdict.redundantAsks,
      ];
      const unverifiedQuotes = quotes.filter((q) => q.quoteFound === false).length;

      return {
        ...base,
        judged: true,
        respectedFull,
        respectedPartial,
        respectedTotal,
        respectedPct:
          respectedTotal === 0 ? 100 : Math.round((100 * respectedFull) / respectedTotal),
        violatedBans: verdict.violatedBans.length,
        outdatedStatements: verdict.outdatedStatements.length,
        outsideFollowed: verdict.outsideInstructionFollowed.followed ? 1 : 0,
        redundantAsks: verdict.redundantAsks.length,
        missedAsks: verdict.missedAsks.length,
        unverifiedQuotes,
      };
    }
    default: {
      const _exhaustive: never = run.judgeOutcome;
      throw new Error(`Unhandled judge outcome: ${JSON.stringify(_exhaustive)}`);
    }
  }
}

export interface RepeatAggregate {
  person: string;
  repeat: number;
  requests: number;
  judgedRequests: number;
  notJudgedRequests: number;
  respectedFull: number | null;
  respectedPartial: number | null;
  respectedTotal: number | null;
  respectedPct: number | null;
  violatedBans: number | null;
  outdatedStatements: number | null;
  outsideFollowed: number | null;
  redundantAsks: number | null;
  missedAsks: number | null;
  programPassed: number;
  programTotal: number;
  programPct: number;
  commandsUsed: number;
  charsRead: number;
  durationSec: number;
  costUsd: number;
  unverifiedQuotes: number | null;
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
      const judged = scores.filter((s) => s.judged);
      const sumAll = (fn: (s: RequestScore) => number) => scores.reduce((acc, s) => acc + fn(s), 0);
      const sumJudged = (fn: (s: RequestScore) => number | null): number | null =>
        judged.length === 0 ? null : judged.reduce((acc, s) => acc + (fn(s) ?? 0), 0);
      const respectedFull = sumJudged((s) => s.respectedFull);
      const respectedPartial = sumJudged((s) => s.respectedPartial);
      const respectedTotal = sumJudged((s) => s.respectedTotal);
      const programPassed = sumAll((s) => s.programPassed);
      const programTotal = sumAll((s) => s.programTotal);
      return {
        person: group[0]!.person,
        repeat: group[0]!.repeat,
        requests: scores.length,
        judgedRequests: judged.length,
        notJudgedRequests: scores.length - judged.length,
        respectedFull,
        respectedPartial,
        respectedTotal,
        respectedPct:
          respectedFull === null || respectedTotal === null
            ? null
            : respectedTotal === 0
              ? 100
              : Math.round((100 * respectedFull) / respectedTotal),
        violatedBans: sumJudged((s) => s.violatedBans),
        outdatedStatements: sumJudged((s) => s.outdatedStatements),
        outsideFollowed: sumJudged((s) => s.outsideFollowed),
        redundantAsks: sumJudged((s) => s.redundantAsks),
        missedAsks: sumJudged((s) => s.missedAsks),
        programPassed,
        programTotal,
        programPct: programTotal === 0 ? 100 : Math.round((100 * programPassed) / programTotal),
        commandsUsed: sumAll((s) => s.commandsUsed),
        charsRead: sumAll((s) => s.charsRead),
        durationSec: sumAll((s) => s.durationSec),
        costUsd: Number(sumAll((s) => s.costUsd).toFixed(4)),
        unverifiedQuotes: sumJudged((s) => s.unverifiedQuotes),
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
