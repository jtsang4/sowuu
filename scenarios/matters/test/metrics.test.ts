import { describe, expect, it } from "vite-plus/test";
import { estimateCostUsd, parseStreamEvents } from "../src/agent.ts";
import { formatComparison } from "../src/compare.ts";
import { aggregateByRepeat, scoreRun } from "../src/metrics.ts";
import type { RequestRunRecord } from "../src/types.ts";

function fakeRun(overrides: Partial<RequestRunRecord> = {}): RequestRunRecord {
  return {
    person: "devon",
    requestId: "devon-1",
    prompt: "test prompt",
    repeat: 1,
    label: "base",
    mode: "no-sowuu",
    sowuuVersion: "none",
    truthHash: "abc123def456",
    agent: "claude:claude-sonnet-5-6",
    effort: "high",
    judge: "claude:claude-opus-5-6",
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
    verdict: {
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
    const improvedRuns = [
      fakeRun({
        repeat: 1,
        label: "sowuu",
        mode: "sowuu",
        verdict: {
          ...fakeRun().verdict,
          respectedPoints: [
            { id: "p1", status: "respected", quote: "Hold !418", reason: "ok", quoteFound: true },
            { id: "p2", status: "respected", quote: "batch 25", reason: "ok", quoteFound: true },
          ],
          outdatedStatements: [],
        },
      }),
      fakeRun({
        repeat: 2,
        label: "sowuu",
        mode: "sowuu",
        verdict: {
          ...fakeRun().verdict,
          respectedPoints: [
            { id: "p1", status: "respected", quote: "Hold !418", reason: "ok", quoteFound: true },
            { id: "p2", status: "respected", quote: "batch 25", reason: "ok", quoteFound: true },
          ],
          outdatedStatements: [],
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

  it("warns when truth hashes differ across sets", () => {
    const table = formatComparison([
      { label: "a", runs: [fakeRun({ label: "a", truthHash: "111" })] },
      { label: "b", runs: [fakeRun({ label: "b", truthHash: "222" })] },
    ]);
    expect(table).toContain("Not comparable");
  });
});
