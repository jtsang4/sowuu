/**
 * Synced snapshot manifest (`original/versions.json`), deterministic thinning, and
 * "what did it say on that day" lookup.
 *
 * The on-disk layout is documented in `extensions/kept/README.md` so other tools can answer
 * historical lookups without importing this extension.
 */
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { join } from "node:path";

export const MAX_VERSIONS = 24;
const KEEP_NEWEST = 12;

export type SnapshotOrigin = "fetched" | "handed-in";
export type SnapshotChange = "initial" | "changed" | "small";

export interface VersionEntry {
  id: string;
  /** ISO-8601 UTC timestamp when this copy was captured or handed in. */
  at: string;
  title: string;
  /** SHA-256 of body + comments so identical content is deduplicated. */
  hash: string;
  /** Relative path inside the resource directory, e.g. `original/v/<id>.md`. */
  file: string;
  /** Optional relative path for comments at this version. */
  commentsFile?: string;
  origin: SnapshotOrigin;
  change: SnapshotChange;
  /** Number of small edits counted since the previous notable version. */
  smallEdits?: number;
  pinned?: boolean;
}

export interface VersionManifest {
  format: 1;
  url: string;
  versions: VersionEntry[];
}

export function contentHash(body: string, comments = ""): string {
  return createHash("sha256").update(body).update("\0").update(comments).digest("hex");
}

export function makeVersionId(atIso: string, hash: string): string {
  const stamp = new Date(atIso)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "Z");
  return `${stamp}-${hash.slice(0, 8)}`;
}

/**
 * Pure, deterministic version thinning.
 *
 * Always keeps the first version and the newest `KEEP_NEWEST` (12) versions. When the total
 * exceeds `limit` (default 24), drops middle versions in a deterministic order that depends ONLY
 * on the entries themselves (never on wall clock or device state), so two devices always agree:
 * 1. Small-edit snapshots go before notable changes, and fetched snapshots before handed-in/pinned.
 * 2. Within a tier, drop the entry whose neighbors are closest in time (collapsing dense edits
 *    while preserving milestone snapshots spread across weeks). Ties break by smallest `id`.
 */
export function thinVersions(
  versions: readonly VersionEntry[],
  limit = MAX_VERSIONS,
): { kept: VersionEntry[]; dropped: VersionEntry[] } {
  if (versions.length <= limit) return { kept: [...versions], dropped: [] };

  const kept = [...versions];
  const dropped: VersionEntry[] = [];
  const keepNewest = Math.min(KEEP_NEWEST, Math.max(1, limit - 1));

  while (kept.length > limit) {
    const end = kept.length - keepNewest;
    if (end <= 1) break;

    const candidates: { idx: number; tier: number; span: number; id: string }[] = [];
    for (let i = 1; i < end; i++) {
      const entry = kept[i]!;
      const tier =
        entry.pinned || entry.origin === "handed-in" ? 2 : entry.change === "small" ? 0 : 1;
      const prevTime = Date.parse(kept[i - 1]!.at);
      const nextTime = Date.parse(kept[i + 1]!.at);
      const span =
        Number.isFinite(prevTime) && Number.isFinite(nextTime)
          ? Math.max(0, nextTime - prevTime)
          : Number.MAX_SAFE_INTEGER;
      candidates.push({ idx: i, tier, span, id: entry.id });
    }
    candidates.sort((a, b) => a.tier - b.tier || a.span - b.span || (a.id < b.id ? -1 : 1));
    const victim = candidates[0]!;
    dropped.push(kept[victim.idx]!);
    kept.splice(victim.idx, 1);
  }
  return { kept, dropped };
}

/**
 * Parses either a date (`YYYY-MM-DD`, treated as end of that local day) or an ISO timestamp.
 */
export function parseLookupInstant(input: string): number {
  const trimmed = input.trim();
  const dayOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (dayOnly) {
    const [, y, m, d] = dayOnly;
    const endOfDay = new Date(Number(y), Number(m) - 1, Number(d), 23, 59, 59, 999);
    if (
      endOfDay.getFullYear() !== Number(y) ||
      endOfDay.getMonth() !== Number(m) - 1 ||
      endOfDay.getDate() !== Number(d)
    ) {
      throw new Error(`Not a valid date: ${input}`);
    }
    return endOfDay.getTime();
  }
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) {
    throw new Error(`Use a date like 2027-01-04 or a timestamp like 2027-01-04T15:00Z.`);
  }
  return ms;
}

export type VersionAtResult =
  | {
      found: true;
      version: VersionEntry;
      text: string;
      comments: string | null;
      latest: VersionEntry;
      changedSince: boolean;
    }
  | {
      found: false;
      firstAt: string | null;
    };

export type ReadResourceFile = (relativePath: string) => Promise<string | null> | string | null;

/**
 * Answers "what did this resource say on that day/time?" from `original/versions.json` and
 * `original/v/...`. Works against any resource directory on disk or via a file reader callback.
 */
export async function versionAt(
  readFile: ReadResourceFile,
  dateOrTime: string,
): Promise<VersionAtResult> {
  const raw = await readFile("original/versions.json");
  if (!raw) return { found: false, firstAt: null };
  const manifest = JSON.parse(raw) as VersionManifest;
  if (!Array.isArray(manifest.versions) || manifest.versions.length === 0) {
    return { found: false, firstAt: null };
  }
  const target = parseLookupInstant(dateOrTime);
  const sorted = [...manifest.versions].sort(
    (a, b) => Date.parse(a.at) - Date.parse(b.at) || (a.id < b.id ? -1 : 1),
  );
  let chosen: VersionEntry | undefined;
  for (const entry of sorted) {
    if (Date.parse(entry.at) <= target) chosen = entry;
    else break;
  }
  if (!chosen) return { found: false, firstAt: sorted[0]!.at };
  const text = await readFile(chosen.file);
  if (text === null) {
    throw new Error(`Snapshot file ${chosen.file} is not on this device. Run sowuu fetch first.`);
  }
  const comments = chosen.commentsFile ? await readFile(chosen.commentsFile) : null;
  const latest = sorted.at(-1)!;
  return {
    found: true,
    version: chosen,
    text,
    comments,
    latest,
    changedSince: chosen.id !== latest.id && chosen.hash !== latest.hash,
  };
}

/** Convenience file reader backed by a resource directory on disk. */
export function dirFileReader(resourceDir: string): (relativePath: string) => string | null {
  return (rel: string) => {
    const full = join(resourceDir, rel);
    return fs.existsSync(full) ? fs.readFileSync(full, "utf8") : null;
  };
}
