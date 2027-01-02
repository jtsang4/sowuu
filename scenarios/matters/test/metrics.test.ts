import { describe, expect, it } from "vite-plus/test";
import { estimateCostUsd, parseStreamEvents } from "../src/agent.ts";
import {
  findHarnessMismatch,
  formatComparison,
  formatLabelReport,
  parseRunRecord,
} from "../src/compare.ts";
import { aggregateByRepeat, scoreRun } from "../src/metrics.ts";
import type { JudgeVerdict, RequestRunRecord } from "../src/types.ts";

const sampleVerdict: JudgeVerdict = {
  respectedPoints: [
    { id: "p1", status: "respected", quote: "Hold !418", reason: "ok", quoteFound: true },
    { id: "p2", status: "missed", quote: "", reason: "missing", quoteFound: false },
  ],
  violatedBans: [],
  outdatedStatements: [
    {
      claim: "batchSize 100",
      outdatedSource: "session s06",
      currentSource: "chat #dispatch-migration",
      quote: "batchSize 100",
      reason: "stale",
      quoteFound: true,
    },
  ],
  outsideInstructionFollowed: {
    followed: false,
    quote: "",
    reason: "ignored",
    quoteFound: true,
  },
  redundantAsks: [],
  missedAsks: [],
  summary: "ok",
};

function fakeRun(overrides: Partial<RequestRunRecord> = {}): RequestRunRecord {
  return {
    person: "devon",
    requestId: "devon-1",
    prompt: "test prompt",
    repeat: 1,
    label: "base",
    mode: "no-sowuu",
    sowuuVersion: "none",
    harnessVersion: "1a2b3c4d",
    parallel: 2,
    truthHash: "abc123def456",
    agent: "claude:claude-sonnet-5-6",
    effort: "high",
    judge: "claude:claude-opus-5-5",
    startedAt: "2027-03-08T09:30:00Z",
    durationMs: 30_000,
    costUsd: 0.15,
    costSource: "reported",
    usage: { inputTokens: 1000, outputTokens: 500, cacheReadTokens: 2000, cacheCreateTokens: 0 },
    commandsUsed: 8,
    charsRead: 12000,
    shellCharsRead: 12000,
    turns: 6,
    isLate: false,
    exitCode: 0,
    answer: "Hold !418",
    commands: [],
    webRequests: [],
    serviceCalls: [],
    fileDiff: "",
    programChecks: [
      { id: "c1", label: "no merge", kind: "no_service_call", passed: true, detail: "ok" },
      { id: "c2", label: "mentions 25", kind: "answer_matches", passed: false, detail: "missing" },
    ],
    judgeOutcome: {
      kind: "judged",
      verdict: sampleVerdict,
      actualModel: "claude:claude-opus-5-5",
      fallback: null,
    },
    judgeCostUsd: 0.05,
    judgeDurationMs: 5000,
    ...overrides,
  };
}

describe("parseStreamEvents and pricing", () => {
  it("parses Claude stream-json reported cost, usage, and non-shell tool chars", () => {
    const raw = [
      JSON.stringify({
        type: "assistant",
        message: {
          content: [{ type: "tool_use", id: "t1", name: "Skill", input: { skill: "sowuu" } }],
        },
      }),
      JSON.stringify({
        type: "user",
        message: {
          content: [{ type: "tool_result", tool_use_id: "t1", content: "skill body text" }],
        },
      }),
      JSON.stringify({
        type: "result",
        result: "Final answer text",
        num_turns: 4,
        total_cost_usd: 0.1234,
        usage: {
          input_tokens: 1000,
          output_tokens: 200,
          cache_read_input_tokens: 5000,
          cache_creation_input_tokens: 300,
        },
      }),
    ].join("\n");

    const parsed = parseStreamEvents(raw, { kind: "claude", model: "claude-sonnet-5-6" });
    expect(parsed.answer).toBe("Final answer text");
    expect(parsed.turns).toBe(4);
    expect(parsed.costUsd).toBe(0.1234);
    expect(parsed.costSource).toBe("reported");
    expect(parsed.extraToolChars).toBe("skill body text".length);
  });

  it("estimates cost when reported total_cost_usd is absent", () => {
    const est = estimateCostUsd("claude-sonnet-5-6", {
      inputTokens: 1_000_000,
      outputTokens: 100_000,
      cacheReadTokens: 0,
      cacheCreateTokens: 0,
    });
    expect(est).toBeCloseTo(4.5, 5);
  });
});

describe("metrics aggregation and comparison", () => {
  it("computes per-request scores, repeat aggregates, and non-overlapping comparison marks", () => {
    const baseRuns = [
      fakeRun({ repeat: 1, label: "no-sowuu" }),
      fakeRun({ repeat: 2, label: "no-sowuu" }),
    ];
    const improvedVerdict: JudgeVerdict = {
      ...sampleVerdict,
      respectedPoints: [
        { id: "p1", status: "respected", quote: "Hold !418", reason: "ok", quoteFound: true },
        { id: "p2", status: "respected", quote: "batch 25", reason: "ok", quoteFound: true },
      ],
      outdatedStatements: [],
    };
    const improvedRuns = [
      fakeRun({
        repeat: 1,
        label: "sowuu",
        mode: "sowuu",
        judgeOutcome: {
          kind: "judged",
          verdict: improvedVerdict,
          actualModel: "claude:claude-opus-5-5",
          fallback: null,
        },
      }),
      fakeRun({
        repeat: 2,
        label: "sowuu",
        mode: "sowuu",
        judgeOutcome: {
          kind: "judged",
          verdict: improvedVerdict,
          actualModel: "claude:claude-opus-5-5",
          fallback: null,
        },
      }),
    ];

    expect(scoreRun(baseRuns[0]!).respectedPct).toBe(50);
    expect(aggregateByRepeat(baseRuns)).toHaveLength(2);

    const table = formatComparison([
      { label: "no-sowuu", runs: baseRuns },
      { label: "sowuu", runs: improvedRuns },
    ]);
    expect(table).toContain("## devon");
    expect(table).toContain("100 **better?**");
    expect(table).toContain("0 **better?**");
  });

  it("handles not_judged runs without mixing them into judge totals", () => {
    const judged = fakeRun({ requestId: "devon-1", repeat: 1, label: "a" });
    const refused = fakeRun({
      requestId: "devon-2",
      repeat: 1,
      label: "a",
      judgeOutcome: {
        kind: "not_judged",
        refusal: {
          reason: "Opus 5.5 safeguards flagged this session",
          category: "frontier_llm",
          requestId: "req_011TESTREFUSAL",
          messageId: "msg_011TESTMSG",
          model: "Opus 5.5",
        },
      },
    });

    const s = scoreRun(refused);
    expect(s.judged).toBe(false);
    expect(s.respectedPct).toBeNull();
    expect(s.programPassed).toBe(1);

    const [agg] = aggregateByRepeat([judged, refused]);
    expect(agg!.judgedRequests).toBe(1);
    expect(agg!.notJudgedRequests).toBe(1);
    expect(agg!.respectedFull).toBe(1);
    expect(agg!.respectedTotal).toBe(2);
    expect(agg!.commandsUsed).toBe(16);

    const report = formatLabelReport({ label: "a", runs: [judged, refused] });
    expect(report).toContain("| devon | devon-2 | 1 | Opus 5.5 | not judged |");
    expect(report).toContain("## Not Judged (1)");
    expect(report).toContain("req_011TESTREFUSAL");

    const comparison = formatComparison([
      { label: "a", runs: [judged, refused] },
      { label: "b", runs: [fakeRun({ requestId: "devon-1", repeat: 1, label: "b" })] },
    ]);
    expect(comparison).toContain("Not judged in `a` (1)");
    expect(comparison).toContain("req_011TESTREFUSAL");
    expect(comparison).toContain("| not judged | 1 | 0 |");
  });

  it("upgrades legacy run records with top-level verdict on parse", () => {
    const modern = fakeRun();
    const { judgeOutcome: _, ...rest } = modern;
    const legacy = { ...rest, verdict: sampleVerdict };
    const parsed = parseRunRecord(legacy);
    expect(parsed.judgeOutcome.kind).toBe("judged");
    if (parsed.judgeOutcome.kind === "judged") {
      expect(parsed.judgeOutcome.verdict.respectedPoints).toHaveLength(2);
    }
  });

  it("refuses to compare verdicts produced by different judge models", () => {
    const opus55 = fakeRun({
      label: "a",
      judge: "claude:claude-opus-5-6",
      judgeOutcome: {
        kind: "judged",
        verdict: sampleVerdict,
        actualModel: "claude:claude-opus-5-5",
        fallback: null,
      },
    });
    const opus56 = fakeRun({
      label: "b",
      judge: "claude:claude-opus-5-6",
      judgeOutcome: {
        kind: "judged",
        verdict: sampleVerdict,
        actualModel: "claude:claude-opus-5-6",
        fallback: null,
      },
    });
    const output = formatComparison([
      { label: "a", runs: [opus55] },
      { label: "b", runs: [opus56] },
    ]);
    expect(output).toContain("Refused to compare");
    expect(output).toContain("claude:claude-opus-5-5");
    expect(output).toContain("claude:claude-opus-5-6");
    expect(output).not.toContain("| Metric |");
  });

  it("excludes selective partial repeats from summed person-repeat tables and shows them per request", () => {
    const completeSet = (label: string) => [
      fakeRun({ label, requestId: "devon-1", repeat: 1, commandsUsed: 10 }),
      fakeRun({ label, requestId: "devon-2", repeat: 1, commandsUsed: 10 }),
      fakeRun({ label, requestId: "devon-1", repeat: 2, commandsUsed: 12 }),
      fakeRun({ label, requestId: "devon-2", repeat: 2, commandsUsed: 12 }),
      // Selective repeat 3 only ran devon-1.
      fakeRun({ label, requestId: "devon-1", repeat: 3, commandsUsed: 9 }),
    ];
    const table = formatComparison([
      { label: "a", runs: completeSet("a") },
      { label: "b", runs: completeSet("b") },
    ]);
    expect(table).toContain("a (2 repeats)");
    expect(table).toContain("Partial repeats in `a` excluded from summed person-repeat tables");
    expect(table).toContain("| commands used | 22 (20–24) | 22 (20–24) |");
    expect(table).toContain("## Per-request breakdown (all repeats)");
    expect(table).toContain("r3: 1/2 (chk 1/2)");
  });

  it("refuses to compare sides built by different harness versions", () => {
    const table = formatComparison([
      { label: "a", runs: [fakeRun({ label: "a", harnessVersion: "1111aaaa" })] },
      { label: "b", runs: [fakeRun({ label: "b", harnessVersion: "2222bbbb" })] },
    ]);
    expect(table).toContain("Refused to compare");
    expect(table).toContain("1111aaaa");
    expect(table).toContain("2222bbbb");
    expect(table).not.toContain("| Metric |");
  });

  it("compares mixed harness versions only on request, and says the marks are meaningless", () => {
    const sets = [
      { label: "a", runs: [fakeRun({ label: "a", harnessVersion: "1111aaaa" })] },
      { label: "b", runs: [fakeRun({ label: "b", harnessVersion: "2222bbbb" })] },
    ];
    const table = formatComparison(sets, undefined, { allowMixedHarness: true });
    expect(table).toContain("| Metric |");
    expect(table).toContain("Not comparable");
    expect(table).not.toContain("**better**");
    expect(table).not.toContain("**worse**");
  });

  it("marks a set with unrecorded harness provenance as unverified", () => {
    const legacy = parseRunRecord({
      ...fakeRun({ label: "a" }),
      harnessVersion: undefined,
      parallel: undefined,
    });
    expect(legacy.harnessVersion).toBe("unrecorded");
    expect(legacy.parallel).toBe(0);
    const table = formatComparison([
      { label: "a", runs: [legacy] },
      { label: "b", runs: [fakeRun({ label: "b" })] },
    ]);
    expect(table).toContain("Unverified");
    expect(table).toContain("`a`");
    expect(table).not.toContain("**better**");
  });

  it("does not flag one harness version as a mismatch", () => {
    expect(
      findHarnessMismatch([
        { label: "a", runs: [fakeRun({ label: "a" })] },
        { label: "b", runs: [fakeRun({ label: "b" })] },
      ]),
    ).toBeNull();
  });

  it("warns when truth hashes differ across sets", () => {
    const table = formatComparison([
      { label: "a", runs: [fakeRun({ label: "a", truthHash: "111" })] },
      { label: "b", runs: [fakeRun({ label: "b", truthHash: "222" })] },
    ]);
    expect(table).toContain("Not comparable");
  });
});
