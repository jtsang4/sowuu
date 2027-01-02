import { describe, expect, it } from "vite-plus/test";
import { extractJudgeRefusal, extractJudgeStreamMeta } from "../src/judge.ts";

describe("judge refusal and fallback parsing", () => {
  it("extracts request ID, message ID, category, and model from Claude safeguard refusals", () => {
    const errorText = [
      "API Error: Opus 5.5's safeguards flagged this session.",
      "",
      "Details: `[frontier_llm]`",
      "",
      "Request ID: req_011Cibh6jZo9mWD27i3GrTy9",
      "",
      "Message ID: msg_011Cibh6jsu998qef3MmUmFY",
    ].join("\n");

    const refusal = extractJudgeRefusal(
      {
        answer: errorText,
        rawOut: JSON.stringify({ type: "result", is_error: true, result: errorText }),
        rawLog: "",
      },
      "claude-opus-5-6",
    );
    expect(refusal).not.toBeNull();
    expect(refusal!.requestId).toBe("req_011Cibh6jZo9mWD27i3GrTy9");
    expect(refusal!.messageId).toBe("msg_011Cibh6jsu998qef3MmUmFY");
    expect(refusal!.category).toBe("frontier_llm");
    expect(refusal!.model).toBe("Opus 5.5");
    expect(refusal!.reason).toContain("safeguards flagged this session");
  });

  it("returns null for non-refusal failures", () => {
    const refusal = extractJudgeRefusal(
      { answer: "Connection reset by peer", rawOut: "", rawLog: "ECONNRESET" },
      "claude-opus-5-6",
    );
    expect(refusal).toBeNull();
  });

  it("extracts Claude Code model_refusal_fallback metadata from stream logs", () => {
    const rawOut = [
      JSON.stringify({
        type: "system",
        subtype: "model_refusal_fallback",
        original_model: "claude-opus-5-6",
        fallback_model: "claude-opus-5-5",
        request_id: "req_011CibeNkpJLwoBokKMXMnCU",
        api_refusal_category: "frontier_llm",
        api_refusal_explanation: "Blocked by safety classifiers.",
      }),
      JSON.stringify({
        type: "assistant",
        message: { model: "claude-opus-5-5", content: [{ type: "tool_use" }] },
      }),
    ].join("\n");

    const meta = extractJudgeStreamMeta(rawOut, { kind: "claude", model: "claude-opus-5-6" });
    expect(meta.actualModel).toBe("claude:claude-opus-5-5");
    expect(meta.fallback).toEqual({
      originalModel: "claude:claude-opus-5-6",
      fallbackModel: "claude:claude-opus-5-5",
      category: "frontier_llm",
      requestId: "req_011CibeNkpJLwoBokKMXMnCU",
      reason: "Blocked by safety classifiers.",
    });
  });
});
