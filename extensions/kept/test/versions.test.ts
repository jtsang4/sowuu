import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, onTestFinished, test } from "vite-plus/test";
import {
  contentHash,
  dirFileReader,
  makeVersionId,
  MAX_VERSIONS,
  thinVersions,
  versionAt,
} from "../src/versions.ts";
import type { VersionEntry, VersionManifest } from "../src/versions.ts";

function makeEntry(index: number, iso: string, extra: Partial<VersionEntry> = {}): VersionEntry {
  const hash = contentHash(`body-${index}`);
  const id = makeVersionId(iso, hash);
  return {
    id,
    at: iso,
    title: `Spec v${index}`,
    hash,
    file: `original/v/${id}.md`,
    origin: "fetched",
    change: index === 0 ? "initial" : "changed",
    ...extra,
  };
}

describe("deterministic version thinning", () => {
  test("always keeps first and newest 12, drops small edits before notable ones, and collapses dense clusters", () => {
    const entries: VersionEntry[] = [];
    // First version on Day 1
    entries.push(makeEntry(0, "2027-01-01T09:00:00.000Z", { change: "initial" }));
    // Milestone on Day 7
    entries.push(makeEntry(1, "2027-01-07T09:00:00.000Z", { change: "changed" }));
    // Dense cluster of 10 edits on Day 10 (5 minutes apart), including 2 small edits
    for (let i = 0; i < 10; i++) {
      const minute = String(i * 5).padStart(2, "0");
      entries.push(
        makeEntry(2 + i, `2027-01-10T10:${minute}:00.000Z`, {
          change: i < 2 ? "small" : "changed",
        }),
      );
    }
    // Handed-in version on Day 12 (should survive thinning)
    const handedIn = makeEntry(12, "2027-01-12T10:00:00.000Z", { origin: "handed-in" });
    entries.push(handedIn);
    // Milestone on Day 20
    const milestone20 = makeEntry(13, "2027-01-20T09:00:00.000Z", { change: "changed" });
    entries.push(milestone20);
    // 14 newest versions across Days 21..34 (total = 28 > MAX_VERSIONS=24)
    for (let i = 0; i < 14; i++) {
      const day = String(21 + i).padStart(2, "0");
      const iso = i < 11 ? `2027-01-${day}T09:00:00.000Z` : `2027-02-0${i - 10}T09:00:00.000Z`;
      entries.push(makeEntry(14 + i, iso));
    }

    const first = thinVersions(entries, MAX_VERSIONS);
    const second = thinVersions([...entries], MAX_VERSIONS);
    // Exact determinism across devices (no clock or local state involved)
    expect(first.kept.map((e) => e.id)).toEqual(second.kept.map((e) => e.id));
    expect(first.kept).toHaveLength(MAX_VERSIONS);
    // First version kept
    expect(first.kept[0]!.id).toBe(entries[0]!.id);
    // Newest 12 kept
    expect(first.kept.slice(-12).map((e) => e.id)).toEqual(entries.slice(-12).map((e) => e.id));
    // Handed-in version and Day-7 / Day-20 milestones survived while small/dense cluster dropped
    const keptIds = new Set(first.kept.map((e) => e.id));
    expect(keptIds.has(entries[1]!.id)).toBe(true);
    expect(keptIds.has(handedIn.id)).toBe(true);
    expect(keptIds.has(milestone20.id)).toBe(true);
    // Both small edits in the middle were dropped first
    expect(keptIds.has(entries[2]!.id)).toBe(false);
    expect(keptIds.has(entries[3]!.id)).toBe(false);
  });
});

describe("what did it say on that day (versionAt)", () => {
  test("returns the exact version in force at a given date or timestamp", async () => {
    const dir = fs.mkdtempSync(join(tmpdir(), "kept-versions-"));
    onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.mkdirSync(join(dir, "original/v"), { recursive: true });

    const v1 = makeEntry(1, "2027-01-02T08:00:00.000Z", { change: "initial" });
    const v2 = makeEntry(2, "2027-01-05T14:00:00.000Z", { change: "changed" });
    const v3 = makeEntry(3, "2027-01-09T11:00:00.000Z", { origin: "handed-in", change: "changed" });
    const manifest: VersionManifest = {
      format: 1,
      url: "https://acme.feishu.cn/docx/dox123",
      versions: [v1, v2, v3],
    };
    fs.writeFileSync(join(dir, "original/versions.json"), JSON.stringify(manifest));
    fs.writeFileSync(join(dir, v1.file), "# Spec\n\nRetries: 5.");
    fs.writeFileSync(join(dir, v2.file), "# Spec\n\nRetries: 3.");
    fs.writeFileSync(join(dir, v3.file), "# Spec\n\nRetries: 2.");

    const read = dirFileReader(dir);
    const before = await versionAt(read, "2027-01-01");
    expect(before).toEqual({ found: false, firstAt: v1.at });

    const onDay4 = await versionAt(read, "2027-01-04");
    expect(onDay4.found).toBe(true);
    if (onDay4.found) {
      expect(onDay4.version.id).toBe(v1.id);
      expect(onDay4.text).toContain("Retries: 5.");
      expect(onDay4.changedSince).toBe(true);
    }

    const beforeV2Hour = await versionAt(read, "2027-01-05T12:00:00.000Z");
    expect(beforeV2Hour.found && beforeV2Hour.version.id).toBe(v1.id);

    const afterV2Hour = await versionAt(read, "2027-01-05T15:00:00.000Z");
    expect(afterV2Hour.found && afterV2Hour.version.id).toBe(v2.id);

    const onDay10 = await versionAt(read, "2027-01-10");
    expect(onDay10.found).toBe(true);
    if (onDay10.found) {
      expect(onDay10.version.id).toBe(v3.id);
      expect(onDay10.version.origin).toBe("handed-in");
      expect(onDay10.changedSince).toBe(false);
    }
  });
});
