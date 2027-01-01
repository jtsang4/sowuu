import { describe, expect, test } from "vite-plus/test";
import { compareDocuments, diffFile, formatPassages, isSmallEditLine } from "../src/diff.ts";

describe("small-edit vs notable classification", () => {
  test("classifies English spelling typos, spacing, and dynamic view counters as small edits", () => {
    expect(
      isSmallEditLine(
        "We should recieve confirmation soon.",
        "We should receive confirmation soon.",
      ),
    ).toBe(true);
    expect(isSmallEditLine("Check   the   spacing.", "Check the spacing.")).toBe(true);
    expect(isSmallEditLine("Last viewed 3 minutes ago", "Last viewed 9 minutes ago")).toBe(true);
    expect(isSmallEditLine("阅读量 42", "阅读量 58")).toBe(true);
  });

  test("never classifies numbers, dates, negations, names, tables, headings, or CJK flips as small", () => {
    // Numbers and units
    expect(isSmallEditLine("Timeout is 10s by default.", "Timeout is 30s by default.")).toBe(false);
    expect(isSmallEditLine("Fee is $50 per visit.", "Fee is $55 per visit.")).toBe(false);
    expect(isSmallEditLine("Limit 15% of traffic.", "Limit 50% of traffic.")).toBe(false);
    // Dates and days
    expect(isSmallEditLine("Valid until 2027-03-04.", "Valid until 2027-03-09.")).toBe(false);
    expect(isSmallEditLine("Release in march.", "Release in april.")).toBe(false);
    // Negations and modals
    expect(isSmallEditLine("Client must not retry.", "Client must now retry.")).toBe(false);
    expect(isSmallEditLine("Retries are allowed.", "Retries are denied.")).toBe(false);
    // Names (capitalized words)
    expect(isSmallEditLine("Approved by Alice yesterday.", "Approved by Alise yesterday.")).toBe(
      false,
    );
    expect(isSmallEditLine("Take Amlodipine each morning.", "Take Amiodarone each morning.")).toBe(
      false,
    );
    // Tables
    expect(isSmallEditLine("| Pro | recieve | 10s |", "| Pro | receive | 10s |")).toBe(false);
    // Headings
    expect(isSmallEditLine("## Recieve policy", "## Receive policy")).toBe(false);
    // CJK single-character flips
    expect(isSmallEditLine("报价不含税。", "报价已含税。")).toBe(false);
    expect(isSmallEditLine("允许重试三次。", "禁止重试三次。")).toBe(false);
  });

  test("preserves section heading and table column headers in changed passages", () => {
    const before = [
      "# Payment Retry Spec",
      "",
      "## 3.2 Rate limits",
      "",
      "| Tier | Requests/min | Burst | Timeout |",
      "| --- | --- | --- | --- |",
      "| Free | 60 | 10 | 5s |",
      "| Pro | 600 | 100 | 10s |",
      "",
      "We should recieve confirmation quickly.",
    ].join("\n");
    const after = before
      .replace("| Pro | 600 | 100 | 10s |", "| Pro | 300 | 100 | 10s |")
      .replace("recieve", "receive");

    const res = diffFile("index.md", before, after);
    expect(res.passages).toHaveLength(1);
    expect(res.smallEdits).toHaveLength(1);
    expect(res.passages[0]!.section).toBe("3.2 Rate limits");
    expect(res.passages[0]!.tableHeader).toEqual([
      "| Tier | Requests/min | Burst | Timeout |",
      "| --- | --- | --- | --- |",
    ]);

    const formatted = formatPassages(res.passages);
    expect(formatted.text).toContain("3.2 Rate limits");
    expect(formatted.text).toContain("| Tier | Requests/min | Burst | Timeout |");
    expect(formatted.text).toContain("- | Pro | 600 | 100 | 10s |");
    expect(formatted.text).toContain("+ | Pro | 300 | 100 | 10s |");
  });

  test("tracks comments.md changes independently even when index.md did not change", () => {
    const report = compareDocuments(
      { body: "# Spec\n\nMax retries: 3.", comments: "" },
      {
        body: "# Spec\n\nMax retries: 3.",
        comments: "### Lin · 2027-01-05 · resolved\n\nKeep retries at 3, do not retry 4xx.",
      },
      { fromVersion: "v1", toVersion: "v2", at: "2027-01-05T10:00:00.000Z" },
    );
    expect(report.passages).toHaveLength(1);
    expect(report.passages[0]!.file).toBe("comments.md");
    expect(report.smallEdits).toHaveLength(0);
  });
});
