import { isUtf8 } from "node:buffer";
import type { Json, Values } from "@sowuu/sdk";
import { diff3Merge } from "node-diff3";
import { join, metaOf, sameJson, split } from "./document.ts";
import type { ConflictCopy, FileEntry, Revision, Snapshot } from "./model.ts";
import { sameSnapshot } from "./model.ts";
import { INDEX } from "./names.ts";

export interface MergeIo {
  /** Returns null when the content is no longer available. */
  read(entry: FileEntry): Buffer | null;
  put(path: string, content: Buffer): FileEntry;
}

export type MergeNote = "kept-both" | "delete-undone" | "edit-restored";

export interface MergeResult {
  snapshot: Snapshot;
  notes: MergeNote[];
}

const MAX_TEXT = 4 * 1024 * 1024;

/**
 * Three-way merge of a whole resource. `theirs` is already accepted by the server, `ours` is not.
 * `base` is the last server revision that `ours` builds on, or null when unknown.
 */
export function mergeRevisions(
  base: Snapshot | null,
  ours: Revision,
  theirs: Snapshot,
  oursDevice: string,
  io: MergeIo,
): MergeResult {
  if (sameSnapshot(ours, theirs)) return { snapshot: theirs, notes: [] };
  if (ours.deleted) return { snapshot: theirs, notes: ["delete-undone"] };
  if (theirs.deleted) return { snapshot: ours, notes: ["edit-restored"] };
  // Only one extension writes these, so the later write is a newer pull, not a second opinion.
  if (ours.kind === "synced" || ours.kind === "derived") return { snapshot: ours, notes: [] };

  const b = byPath(base?.files ?? []);
  const o = byPath(ours.files);
  const t = byPath(theirs.files);
  const files: FileEntry[] = [];
  const lost: FileEntry[] = [];
  const lostBase: FileEntry[] = [];
  for (const path of new Set([...t.keys(), ...o.keys()])) {
    const [inBase, inOurs, inTheirs] = [b.get(path), o.get(path), t.get(path)];
    if (inOurs?.hash === inTheirs?.hash || inOurs?.hash === inBase?.hash) {
      if (inTheirs) files.push(inTheirs);
    } else if (inTheirs?.hash === inBase?.hash) {
      if (inOurs) files.push(inOurs);
    } else if (!inOurs || !inTheirs) {
      // One side deleted the file, the other changed it: keep the change.
      files.push((inOurs ?? inTheirs) as FileEntry);
    } else {
      const merged = inBase ? mergeFile(inBase, inOurs, inTheirs, io) : null;
      files.push(merged ?? inTheirs);
      if (!merged) {
        lost.push(inOurs);
        if (inBase) lostBase.push(inBase);
      }
    }
  }

  // Two names that differ only by case cannot coexist on macOS and Windows.
  const seen = new Map<string, FileEntry>();
  for (const file of [...files].sort((x, y) => Number(t.has(y.path)) - Number(t.has(x.path)))) {
    const key = file.path.toLowerCase();
    if (seen.has(key)) lost.push(file);
    else seen.set(key, file);
  }

  const conflicts = mergeConflictSets(base?.conflicts ?? [], ours.conflicts, theirs.conflicts);
  if (lost.length > 0) {
    conflicts.push({ id: ours.id, device: oursDevice, files: lost, base: lostBase });
  }
  const snapshot: Snapshot = { ...theirs, files: sortFiles([...seen.values()]), conflicts };
  return { snapshot, notes: lost.length > 0 ? ["kept-both"] : [] };
}

export function sortFiles(files: FileEntry[]): FileEntry[] {
  return files.sort((x, y) => (x.path < y.path ? -1 : 1));
}

function byPath(files: readonly FileEntry[]): Map<string, FileEntry> {
  return new Map(files.map((f) => [f.path, f]));
}

/** A conflict disappears once either side has resolved it. */
function mergeConflictSets(base: ConflictCopy[], ours: ConflictCopy[], theirs: ConflictCopy[]) {
  const ids = (list: ConflictCopy[]) => new Set(list.map((c) => c.id));
  const [inBase, inOurs, inTheirs] = [ids(base), ids(ours), ids(theirs)];
  return [
    ...theirs.filter((c) => inOurs.has(c.id) || !inBase.has(c.id)),
    ...ours.filter((c) => !inTheirs.has(c.id) && !inBase.has(c.id)),
  ];
}

function mergeFile(
  base: FileEntry,
  ours: FileEntry,
  theirs: FileEntry,
  io: MergeIo,
): FileEntry | null {
  const texts = [base, ours, theirs].map((entry) => readText(entry, io));
  const [b, o, t] = texts;
  if (b == null || o == null || t == null) return null;
  const merged = ours.path === INDEX ? mergeDocument(b, o, t) : mergeText(b, o, t);
  return merged === null ? null : io.put(ours.path, Buffer.from(merged));
}

function readText(entry: FileEntry, io: MergeIo): string | null {
  if (entry.size > MAX_TEXT) return null;
  const content = io.read(entry);
  if (!content || content.includes(0) || !isUtf8(content)) return null;
  return content.toString("utf8");
}

/** Returns null when both sides changed the same or touching lines. */
export function mergeText(base: string, ours: string, theirs: string): string | null {
  if (ours === theirs || theirs === base) return ours;
  if (ours === base) return theirs;
  const lines = (text: string) => text.split("\n");
  const regions = diff3Merge(lines(ours), lines(base), lines(theirs), {
    excludeFalseConflicts: true,
  });
  const out: string[] = [];
  for (const region of regions) {
    if (!region.ok) return null;
    out.push(...region.ok);
  }
  return out.join("\n");
}

/** Frontmatter merges per field and never conflicts; the body merges as text. */
export function mergeDocument(base: string, ours: string, theirs: string): string | null {
  const [b, o, t] = [split(base), split(ours), split(theirs)];
  if (!b || !o || !t) return mergeText(base, ours, theirs);
  const body = mergeText(b.body, o.body, t.body);
  if (body === null) return null;
  const [inBase, inOurs, inTheirs] = [metaOf(b.yaml), metaOf(o.yaml), metaOf(t.yaml)];
  for (const key of new Set([...Object.keys(inBase), ...Object.keys(inOurs)])) {
    if (sameJson(inOurs[key], inBase[key])) continue;
    const value = mergeValue(key, inBase, inOurs, inTheirs);
    if (value === undefined) t.yaml.delete(key);
    else if (!sameJson(value, inTheirs[key])) t.yaml.set(key, value);
  }
  return join({ yaml: t.yaml, body });
}

/** Our change reaches the server last, so it wins. Lists such as tags keep both sides' additions. */
function mergeValue(key: string, base: Values, ours: Values, theirs: Values): Json | undefined {
  const [b, o, t] = [base[key] ?? [], ours[key], theirs[key]];
  if (!Array.isArray(b) || !Array.isArray(o) || !Array.isArray(t)) return o;
  const has = (list: Json[], item: Json) => list.some((x) => sameJson(x, item));
  return [
    ...t.filter((x) => has(o, x) || !has(b, x)),
    ...o.filter((x) => !has(t, x) && !has(b, x)),
  ];
}
