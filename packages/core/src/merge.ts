import { isUtf8 } from "node:buffer";
import type { Json } from "@sowuu/sdk";
import { diff3Merge } from "node-diff3";
import type { Document } from "yaml";
import { isSeq } from "yaml";
import { canonical, commentsIn, join, sameJson, setField, split } from "./document.ts";
import type { ConflictCopy, FieldOwner, FileEntry, Revision, Snapshot } from "./model.ts";
import { digestOf, isHeld, isWanted, matchingFile, sameSnapshot, unknownFields } from "./model.ts";
import { INDEX, isPause, isSystemPath, NameSet, spell, spellingOf, typeOf } from "./names.ts";

export interface MergeIo {
  /** Returns null when the content is no longer available. */
  read(entry: FileEntry): Buffer | null;
  put(path: string, content: Buffer): FileEntry;
}

export type MergeNote = "kept-both" | "delete-undone" | "edit-restored";

export interface MergeResult {
  snapshot: Snapshot;
  notes: MergeNote[];
  /** An automatic version keeps the time it was written, even when the merge adds fields. */
  time?: number;
}

export const MAX_TEXT = 4 * 1024 * 1024;

/**
 * Three-way merge of a whole resource. `theirs` is already accepted by the server, `ours` is not.
 * `base` is the last server revision that `ours` builds on, or null when unknown.
 */
export function mergeRevisions(
  base: Snapshot | null,
  ours: Revision,
  theirs: Revision,
  oursDevice: string,
  io: MergeIo,
): MergeResult {
  if (sameSnapshot(ours, theirs)) return { snapshot: theirs, notes: [] };
  const { snapshot, notes, time } = mergeContent(base, ours, theirs, oursDevice, io);
  const result = mergeUnknown("revision", base, ours, theirs, snapshot);
  if (ours.deleted && theirs.deleted) {
    // Whoever deletes one item knows what they do not want, unlike whoever clears all of them. So only
    // a change of an earlier deletion lets it return against the other side.
    const wasHeld = base ? isHeld(base) : false;
    result.mayReturn = wasHeld
      ? !isHeld(ours) || !isHeld(theirs)
      : !isHeld(ours) && !isHeld(theirs);
    result.wanted = isWanted(ours) || isWanted(theirs);
  }
  if (result.deleted) {
    const [before, here, there] = [base && digestOf(base), digestOf(ours), digestOf(theirs)];
    const isLater = there === before || ours.time > theirs.time;
    result.content = here !== before && isLater ? here : there;
  }
  const origin = snapshot.origin ?? ours.origin ?? theirs.origin;
  if (origin)
    result.origin = mergeUnknown("origin", base?.origin, ours.origin, theirs.origin, origin);
  result.files = mergeEntries(base?.files, ours.files, theirs.files, snapshot.files);
  result.conflicts = snapshot.conflicts.map((copy) => {
    const find = (s: Snapshot) => s.conflicts.find((c) => c.id === copy.id);
    const [b, o, t] = [base && find(base), find(ours), find(theirs)];
    if (!o || !t) return copy;
    return {
      ...mergeUnknown("conflict", b, o, t, copy),
      files: mergeEntries(b?.files, o.files, t.files, copy.files),
      base: mergeEntries(b?.base, o.base, t.base, copy.base),
    };
  });
  return { snapshot: result, notes, time };
}

/** Each field is one JSON value. A tie must have the same answer whichever device merges. */
function mergeUnknown<T extends object>(
  kind: FieldOwner,
  base: object | null | undefined,
  ours: object | undefined,
  theirs: object | undefined,
  chosen: T,
): T {
  const b = unknownFields(kind, base);
  const o = unknownFields(kind, ours);
  const t = unknownFields(kind, theirs);
  const result = new Map<string, unknown>(Object.entries(chosen));
  for (const key of new Set([...o.keys(), ...t.keys()])) {
    const before = canonical(b.get(key));
    const mine = canonical(o.get(key));
    const other = canonical(t.get(key));
    const winner = other === before || (mine !== before && mine > other) ? o : t;
    if (winner.has(key)) result.set(key, winner.get(key));
    else result.delete(key);
  }
  return Object.fromEntries(result) as T;
}

/** Only a side with the same content can say anything about a file. */
function mergeEntries(
  base: FileEntry[] | undefined,
  ours: FileEntry[],
  theirs: FileEntry[],
  files: FileEntry[],
): FileEntry[] {
  const before = matchingFile(base ?? []);
  const mine = matchingFile(ours);
  const other = matchingFile(theirs);
  return files.map((file) => {
    const o = mine(file);
    const t = other(file);
    if (o && t) return mergeUnknown("file", before(file), o, t, file);
    return { ...Object.fromEntries(unknownFields("file", o ?? t)), ...file };
  });
}

function mergeContent(
  base: Snapshot | null,
  ours: Revision,
  theirs: Revision,
  oursDevice: string,
  io: MergeIo,
): MergeResult {
  if (isAutomatic(ours) && isAutomatic(theirs)) {
    // What the user deleted does not come back because the service has a newer version.
    const deletion = ours.kind === "synced" && ours.deleted !== theirs.deleted;
    const isBack = base !== null && isHeld(base) && !isHeld(ours) && !isHeld(theirs);
    if (deletion && (isBack || isWanted(ours) || isWanted(theirs))) {
      // Both want it back, or one does, and the other has it.
      return { snapshot: ours.deleted ? theirs : ours, notes: [] };
    }
    // Nobody wrote either version by hand. A device that was away for days must not bring back what it
    // had pulled before.
    const useOurs = deletion ? ours.deleted : ours.time >= theirs.time;
    const snapshot = useOurs ? ours : theirs;
    return { snapshot, notes: [], time: snapshot.time };
  }
  if (ours.deleted && theirs.deleted) return { snapshot: theirs, notes: [] };
  // Nobody edits a pause, so a device that still has it has only not heard of its end.
  if (isPause(ours.path) && (ours.deleted || theirs.deleted))
    return { snapshot: ours.deleted ? ours : theirs, notes: [] };
  if (ours.deleted) return { snapshot: theirs, notes: ["delete-undone"] };
  if (theirs.deleted) return { snapshot: ours, notes: ["edit-restored"] };

  const files: FileEntry[] = [];
  const lost: FileEntry[] = [];
  const lostBase: FileEntry[] = [];
  const respell = commonSpelling(base?.files ?? [], ours.files, theirs.files);
  /** A second file under the same name comes from a store that could still tell their case apart. */
  const byPath = (list: readonly FileEntry[], twins: FileEntry[]) => {
    const map = new Map<string, FileEntry>();
    for (const file of list) {
      const path = respell(file.path);
      if (map.has(path)) twins.push(file);
      else map.set(path, { ...file, path });
    }
    return map;
  };
  const b = byPath(base?.files ?? [], lostBase);
  const o = byPath(ours.files, lost);
  const t = byPath(theirs.files, lost);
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
      const merged = inBase
        ? mergeFile(inBase, inOurs, inTheirs, io)
        : // Two devices made the same settings before they knew each other. Nobody can settle a conflict
          // there, so each side adds what the other lacks, and what the server has already wins.
          isSystemPath(ours.path) && path === INDEX
          ? mergeFile(null, inTheirs, inOurs, io)
          : null;
      files.push(merged ?? inTheirs);
      if (!merged) {
        lost.push(inOurs);
        if (inBase) lostBase.push(inBase);
      }
    }
  }

  // One side may have made a directory where the other made a file.
  const names = new NameSet();
  const possible = [...files]
    .sort((x, y) => Number(t.has(y.path)) - Number(t.has(x.path)))
    .filter((file) => names.add(file.path) === null || !lost.push(file));

  const conflicts = mergeConflictSets(base?.conflicts ?? [], ours.conflicts, theirs.conflicts);
  if (lost.length > 0) {
    conflicts.push({ id: ours.id, device: oursDevice, files: lost, base: lostBase });
  }
  const snapshot: Snapshot = { ...theirs, files: sortFiles(possible), conflicts };
  return { snapshot, notes: lost.length > 0 ? ["kept-both"] : [] };
}

/** Written by an extension and not by a person or an agent. */
export function isPulled({ kind }: Pick<Snapshot, "kind">): boolean {
  return kind === "synced" || kind === "derived";
}

/** Nobody edits it, and each version replaces the whole one before. So the last one counts. */
export function isAutomatic(revision: Pick<Revision, "kind" | "path">): boolean {
  // Only the device itself writes its report.
  return isPulled(revision) || typeOf(revision.path) === "system/device";
}

export function sortFiles(files: FileEntry[]): FileEntry[] {
  return files.sort((x, y) => (x.path < y.path ? -1 : 1));
}

/** Pair a vanished path with a new one only when the same nonempty content identifies both uniquely.
 * Callers with a list of changes can omit all paths present in both versions. */
export function fileMoves(
  before: readonly FileEntry[],
  after: readonly FileEntry[],
): Map<string, string> {
  const unique = (files: readonly FileEntry[], other: readonly FileEntry[]) => {
    const present = new Set(other.map((f) => f.path));
    const paths = new Map<string, string | null>();
    for (const { path, hash, size } of files) {
      if (!size || path.toLowerCase() === INDEX || present.has(path)) continue;
      paths.set(hash, paths.has(hash) ? null : path);
    }
    return paths;
  };
  const added = unique(after, before);
  const moves = new Map<string, string>();
  for (const [hash, from] of unique(before, after)) {
    const to = added.get(hash);
    if (from && to) moves.set(from, to);
  }
  return moves;
}

/** Renaming `Docs` to `docs` is a change like any other: the side that did it decides. */
function commonSpelling(...sides: (readonly FileEntry[])[]): (path: string) => string {
  const [base, ours, theirs] = sides.map((files) => spellingOf(files.map((f) => f.path)));
  return (path) =>
    spell(path, (key, name) => {
      const [before, mine, other] = [base!.get(key), ours!.get(key), theirs!.get(key)];
      return (other === before ? mine : other) ?? other ?? mine ?? name;
    });
}

/** A conflict can be resolved one file at a time on a device that could only show part of it. */
export function remainingCopy(copy: ConflictCopy, files: FileEntry[]): ConflictCopy[] {
  if (files.length === copy.files.length) return [copy];
  if (!files.length) return [];
  const paths = new Set(files.map((f) => f.path));
  return [{ ...copy, files, base: copy.base.filter((f) => paths.has(f.path)) }];
}

/** A file disappears once either side has resolved it. */
function mergeConflictSets(base: ConflictCopy[], ours: ConflictCopy[], theirs: ConflictCopy[]) {
  const ids = (list: ConflictCopy[]) => new Set(list.map((c) => c.id));
  const [inBase, inTheirs] = [ids(base), ids(theirs)];
  const inOurs = new Map(ours.map((copy) => [copy.id, copy]));
  return [
    ...theirs.flatMap((copy) => {
      if (!inBase.has(copy.id)) return [copy];
      const mine = inOurs.get(copy.id);
      if (!mine) return [];
      const open = new Set(mine.files.map((f) => f.path));
      return remainingCopy(
        copy,
        copy.files.filter((f) => open.has(f.path)),
      );
    }),
    ...ours.filter((c) => !inTheirs.has(c.id) && !inBase.has(c.id)),
  ];
}

function mergeFile(
  base: FileEntry | null,
  ours: FileEntry,
  theirs: FileEntry,
  io: MergeIo,
): FileEntry | null {
  const texts = [base, ours, theirs].map((entry) => (entry ? readText(entry, io) : ""));
  const [b, o, t] = texts;
  if (b == null || o == null || t == null) return null;
  const merged = ours.path === INDEX ? mergeDocument(b, o, t) : mergeText(b, o, t);
  return merged === null ? null : io.put(ours.path, Buffer.from(merged));
}

function readText(entry: FileEntry, io: MergeIo): string | null {
  if (entry.size > MAX_TEXT) return null;
  const content = io.read(entry);
  return content && isText(content) ? content.toString("utf8") : null;
}

export const isText = (content: Buffer): boolean => !content.includes(0) && isUtf8(content);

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
  try {
    return mergeFields(base, ours, theirs);
  } catch {
    // Valid YAML can still refer to parts that only one side has.
    return mergeText(base, ours, theirs);
  }
}

function mergeFields(base: string, ours: string, theirs: string): string | null {
  const [b, o, t] = [split(base), split(ours), split(theirs)];
  if (!b || !o || !t) return mergeText(base, ours, theirs);
  const body = mergeText(b.body, o.body, t.body);
  if (body === null) return null;
  const head = (text: string, part: { body: string }) =>
    text.slice(0, -part.body.length || undefined);
  if (head(ours, o) === head(base, b)) return head(theirs, t) + body;
  if (head(theirs, t) === head(base, b)) return head(ours, o) + body;
  const [inBase, inOurs, inTheirs] = [fields(b.yaml), fields(o.yaml), fields(t.yaml)];
  for (const key of new Set([...inBase.keys(), ...inOurs.keys()])) {
    if (sameJson(inOurs.get(key), inBase.get(key))) continue;
    if (!inOurs.has(key)) t.yaml.delete(key);
    else if (!sameJson(inOurs.get(key), inTheirs.get(key))) {
      const isOurs = sameJson(inTheirs.get(key), inBase.get(key));
      setField(
        t.yaml,
        key,
        isOurs ? o.yaml.get(key, true) : mergeField(key, b.yaml, o.yaml, t.yaml),
      );
    }
  }
  const merged = join({ yaml: t.yaml, body });
  // A comment belongs to no field, so none of the rules above saves it.
  const kept = new Set([...commentsIn(base), ...commentsIn(merged)]);
  const added = [ours, theirs].flatMap(commentsIn).filter((comment) => !kept.has(comment));
  if (added.length === 0) return merged;
  const text = [t.yaml.comment, ...added.map((comment) => comment.slice(1))];
  t.yaml.comment = text.filter((part) => part != null).join("\n");
  return join({ yaml: t.yaml, body });
}

function fields(yaml: Document): Map<string, Json> {
  return new Map(Object.entries((yaml.toJS() ?? {}) as Record<string, Json>));
}

/** Our change reaches the server last, so it wins. Lists such as tags keep both sides' additions. */
function mergeField(key: string, base: Document, ours: Document, theirs: Document): unknown {
  const [b, o, t] = [base, ours, theirs].map((yaml) => yaml.get(key, true));
  if (!isSeq(o) || !isSeq(t) || (b !== undefined && !isSeq(b))) return o;
  const has = (list: Json[], item: Json) => list.some((x) => sameJson(x, item));
  const [inBase, inOurs, inTheirs] = [b?.toJSON() ?? [], o.toJSON(), t.toJSON()] as Json[][];
  o.items = [
    ...t.items.filter((_, i) => has(inOurs!, inTheirs![i]!) || !has(inBase!, inTheirs![i]!)),
    ...o.items.filter((_, i) => !has(inTheirs!, inOurs![i]!) && !has(inBase!, inOurs![i]!)),
  ];
  return o;
}
