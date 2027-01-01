import { isUtf8 } from "node:buffer";
import type { Json } from "@sowuu/sdk";
import { diff3Merge } from "node-diff3";
import type { Document } from "yaml";
import { isSeq } from "yaml";
import { differences } from "./lines.ts";
import { canonical, commentsIn, join, sameJson, setField, split } from "./document.ts";
import type { ConflictCopy, FieldOwner, FileEntry, Revision, Snapshot } from "./model.ts";
import { digestOf, isHeld, isWanted, matchingFile, sameSnapshot, unknownFields } from "./model.ts";
import { fold, INDEX, isPause, isSystemPath, NameSet, spell, spellingOf, typeOf } from "./names.ts";

export interface MergeIo {
  /** A common server revision, a first write here, or neither (including interrupted disk writes). */
  from?: "shared" | "empty" | "disk";
  /** Returns null when the content is no longer available. */
  read(entry: FileEntry): Buffer | null;
  put(path: string, content: Buffer): FileEntry;
}

export type MergeNote =
  | "kept-both"
  | "delete-undone"
  | "edit-restored"
  | {
      kind:
        | "delete-undone"
        | "edit-restored"
        | "both-added"
        | "move-apart"
        | "move-delete"
        | "move-taken"
        | "move-folder";
      file: string;
    };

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
  const notes: MergeNote[] = [];
  const authored = ours.kind === "authored" && theirs.kind === "authored";
  const singlePage = (r: Revision) =>
    r.files.length === 1 && r.files[0]?.path === INDEX && !r.conflicts.length && !r.origin;
  const shared = authored && io.from !== "disk" && base?.kind === "authored" && !base.deleted;
  const bothNew = authored && io.from === "empty" && singlePage(ours) && singlePage(theirs);
  // Even an ambiguous move (two copies of a file) is not a first write at its destination.
  const vanished = new Set<string>();
  // Both may have moved and edited it. Its lines would count as new, and one that was replaced would return.
  let goneFromBoth = false;
  if (shared) {
    for (const [path, file] of b) {
      if (!o.has(path) || !t.has(path)) vanished.add(file.hash);
      goneFromBoth ||= !o.has(path) && !t.has(path);
    }
    if (vanished.size) followMoves(b, o, t, notes);
  }
  for (const path of new Set([...t.keys(), ...o.keys()])) {
    const [inBase, inOurs, inTheirs] = [b.get(path), o.get(path), t.get(path)];
    if (inOurs?.hash === inTheirs?.hash || inOurs?.hash === inBase?.hash) {
      if (inTheirs) files.push(inTheirs);
    } else if (inTheirs?.hash === inBase?.hash) {
      if (inOurs) files.push(inOurs);
    } else if (!inOurs || !inTheirs) {
      // One side deleted the file, the other changed it: keep the change.
      files.push((inOurs ?? inTheirs) as FileEntry);
      if (authored) notes.push({ kind: inOurs ? "edit-restored" : "delete-undone", file: path });
    } else {
      let merged = null;
      if (
        inBase ||
        bothNew ||
        (shared && !goneFromBoth && !vanished.has(inOurs.hash) && !vanished.has(inTheirs.hash))
      ) {
        const onBothAdded = () => void notes.push({ kind: "both-added", file: path });
        merged = mergeFile(inBase ?? null, inOurs, inTheirs, io, authored && onBothAdded);
      } else if (isSystemPath(ours.path) && path === INDEX) {
        // Nobody can settle a conflict in settings. The side already on the server wins ties.
        merged = mergeFile(null, inTheirs, inOurs, io, false);
      }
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
    notes.push("kept-both");
  }
  const snapshot: Snapshot = { ...theirs, files: sortFiles(possible), conflicts };
  return { snapshot, notes };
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

/** Use the new name for the base and the opposite edit. No inference can replace another entry. */
function followMoves(
  base: Map<string, FileEntry>,
  ours: Map<string, FileEntry>,
  theirs: Map<string, FileEntry>,
  notes: MergeNote[],
): void {
  const before = [...base.values()];
  const mine = fileMoves(before, [...ours.values()]);
  const other = fileMoves(before, [...theirs.values()]);
  const follow = (
    moves: Map<string, string>,
    moved: Map<string, FileEntry>,
    opposite: Map<string, FileEntry>,
    oppositeMoves: Map<string, string>,
  ) => {
    if (!moves.size) return;
    const names = new NameSet();
    const oldNames = spellingOf(moves.keys());
    const newNames = spellingOf(moved.keys());
    for (const path of opposite.keys()) {
      names.add(path);
      // A file just added under the old directory has no counterpart to follow.
      if (base.has(path) || moved.has(path)) continue;
      for (let i = path.indexOf("/"); i >= 0; i = path.indexOf("/", i + 1)) {
        const dir = fold(path.slice(0, i));
        if (oldNames.has(dir) && !newNames.has(dir)) {
          notes.push({ kind: "move-folder", file: path });
          break;
        }
      }
    }
    for (const [from, to] of moves) {
      const there = oppositeMoves.get(from);
      if (there) {
        if (there !== to) notes.push({ kind: "move-apart", file: to });
        continue;
      }
      const file = opposite.get(from);
      if (!file) {
        // With another file at the same destination, the two become versions of it.
        if (!opposite.has(to)) notes.push({ kind: "move-delete", file: to });
        continue;
      }
      if (names.add(to)) {
        notes.push({ kind: "move-taken", file: to });
        continue;
      }
      const original = base.get(from)!;
      base.delete(from);
      opposite.delete(from);
      base.set(to, { ...original, path: to });
      opposite.set(to, { ...file, path: to });
    }
  };
  follow(mine, ours, theirs, other);
  follow(other, theirs, ours, mine);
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
  additions: Additions,
): FileEntry | null {
  const texts = [base, ours, theirs].map((entry) => (entry ? readText(entry, io) : ""));
  const [b, o, t] = texts;
  if (b == null || o == null || t == null) return null;
  const isMarkdown = !!additions && MARKDOWN.test(ours.path);
  const merged =
    !base && additions
      ? mergeAdditions("", o, t, additions, isMarkdown)
      : ours.path === INDEX
        ? mergeDocument(b, o, t, additions)
        : mergeText(b, o, t, additions, isMarkdown);
  return merged == null ? null : io.put(ours.path, Buffer.from(merged));
}

function readText(entry: FileEntry, io: MergeIo): string | null {
  if (entry.size > MAX_TEXT) return null;
  const content = io.read(entry);
  return content && isText(content) ? content.toString("utf8") : null;
}

export const isText = (content: Buffer): boolean => !content.includes(0) && isUtf8(content);

const isBlank = (line: string) => line.trim() === "";
// Keep line endings with their lines. Extending the last word is an edit, not an insertion.
const wholeLines = (s: string) => (s ? s.split(/(?<=\n)/) : []);
/** Of a list or a table, which a blank line would divide. */
const isRow = (line: string) => /^\s*([-*+]\s|\d+[.)]\s|\|)/.test(line);
/**
 * Positions of the base lines when there is exactly one way to keep them all in order.
 * Blank lines stay in the gap between the others, so they cannot split an added passage.
 */
function anchors(base: string[], lines: string[]): number[] | null {
  const positions: number[] = [];
  let at = 0;
  for (const line of base) {
    at = lines.indexOf(line, at);
    if (at < 0) return null;
    positions.push(at++);
  }
  at = lines.length;
  for (let i = base.length - 1; i >= 0; i--) {
    at = lines.lastIndexOf(base[i]!, at - 1);
    if (positions[i] !== at && !isBlank(base[i]!)) return null;
  }
  return positions;
}

const MARKDOWN = /\.(md|markdown|mdx)$/i;
const opensHeader = /^\uFEFF?---[ \t]*\r?\n/;
const headerEnd = (lines: string[]) =>
  lines.findIndex((line, i) => i > 0 && /^---[ \t]*\r?\n?$/.test(line));

/** A block (0), heading (1–6) or list item (7 plus indentation) that a line belongs to. */
interface Above {
  level: number;
  line: string;
}
/** A line that could be a heading, a fence, or the end of a header. */
const isMark = (line: string) => /^[> \t\uFEFF]*(#|`{3}|~{3}|(-+|=+)\s*$)/.test(line);
const isItem = (line: string) => /^[ \t]*(?:[-*+]|\d+[.)])\s/.test(line);

/** For each line of a Markdown text, the headings above it and the block around it. */
function placesIn(lines: string[], nested: boolean): Above[][] {
  const places: Above[][] = [];
  const isEnd = (line: string) => /^---\s*$/.test(line);
  let headings: Above[] = [];
  /** Inside a block, nothing is a heading. */
  let block: { place: Above[]; end: RegExp } | null = null;
  const open = (line: string, end: RegExp) => ({ place: [...headings, { level: 0, line }], end });
  for (const [i, line] of lines.entries()) {
    const text = line.replace(/^[> \t\uFEFF]*/, "").trimEnd();
    if (block) {
      places.push(block.place);
      if (block.end.test(text)) block = null;
      continue;
    }
    if (nested && text) {
      const level = 7 + line.search(/\S/);
      if ((headings.at(-1)?.level ?? 0) >= level)
        headings = headings.filter((h) => h.level < level);
      if (isItem(line)) headings = [...headings, { level, line }];
    }
    const fence = /^(`{3,})[^`]*$|^(~{3,})/.exec(text);
    if (fence) {
      const mark = (fence[1] ?? fence[2])!;
      block = open(line, new RegExp(`^${mark[0]}{${mark.length},}$`));
    } else if (i === 0 && isEnd(text) && lines.slice(1).some(isEnd)) block = open(line, /^---$/);
    if (block) {
      places.push(block.place);
      continue;
    }
    const before = lines[i - 1] ?? "";
    const isUnderline = /^(-+|=+)$/.test(text) && !isBlank(before) && !isRow(before);
    const level = isUnderline
      ? text.startsWith("=")
        ? 1
        : 2
      : /^#{1,6}(?=\s|$)/.exec(text)?.[0].length;
    if (level) {
      headings = headings.filter((heading) => heading.level < level);
      headings.push({ level, line: isUnderline ? before : line });
      // It makes a heading of the whole paragraph above it.
      for (let n = i - 1; isUnderline && n >= 0 && !isBlank(lines[n]!) && !isMark(lines[n]!); n--)
        places[n] = headings;
    }
    places.push(headings);
  }
  return places;
}

/**
 * Whether what each device wrote still belongs to what it was written under. A heading or a fence from the other device
 * could have come in between. That a heading got another name, or is gone, changes nothing for the lines below it.
 */
function staysInPlace(base: string, ours: string, theirs: string, merged: string): boolean {
  const b = base.split("\n");
  const o = ours.split("\n");
  const t = theirs.split("\n");
  const nested = [ours, theirs].some((text) => /^[ \t]+\S/m.test(text));
  const markers = nested ? [isMark, isItem] : [isMark];
  if (!markers.some((is) => [b, o, t].some((lines) => lines.some(is)))) return true;
  // The same sequence of headings or fences can enclose different lines. Look for marks
  // in the edits, including a closing fence removed here and inserted further down.
  const inspect = (lines: string[]) => {
    const edits = differences(b, lines);
    let changesMarks = false;
    const newMarks: number[] = [];
    for (const { old, now } of edits) {
      for (const is of markers) {
        const before = b.slice(...old).filter(is).length;
        const after = lines.slice(...now).filter(is).length;
        if (before || after) changesMarks = true;
        if (after <= before) continue;
        for (let i = now[0]; i < now[1]; i++) if (is(lines[i]!)) newMarks.push(i);
      }
    }
    return { lines, edits, changesMarks, newMarks };
  };
  const left = inspect(o);
  const right = inspect(t);
  if (!left.changesMarks && !right.changesMarks) return true;
  const m = merged.split("\n");
  const inMerged = placesIn(m, nested);
  const without = (list: Above[], others: Above[]) =>
    list.filter((a) => !others.some(({ level, line }) => level === a.level && line === a.line));

  const stays = ({ lines: side, edits }: typeof left, other: typeof left) => {
    if (!other.changesMarks) return true;
    const places = placesIn(side, nested);
    const inOther = placesIn(other.lines, nested);
    /** Headings and fences that did not only get another name. */
    const fresh = new Set(other.newMarks.map((n) => inOther[n]!.at(-1)?.line));
    const isMoved = (was: Above[], now: Above[]) => {
      const gone = new Set(without(was, now).map(({ level }) => level));
      if (gone.has(0) && !now.some(({ level }) => level === 0)) return true;
      return without(now, was).some(({ level, line }) => fresh.has(line) || !gone.has(level));
    };
    /** For each line, where it is in the merged text. */
    const at = new Map<number, number>();
    let [i, j] = [0, 0];
    const end = { old: [side.length, 0], now: [m.length, 0] } as const;
    for (const { old, now } of [...differences(side, m), end]) {
      while (i < old[0]) at.set(i++, j++);
      [i, j] = [old[1], now[1]];
    }
    // A replacement belongs under its original heading just as much as a new line does.
    for (const { now } of edits) {
      for (let n = now[0]; n < now[1]; n++) {
        const place = at.get(n);
        if (place !== undefined && !isBlank(side[n]!) && isMoved(places[n]!, inMerged[place]!))
          return false;
      }
    }
    return true;
  };
  return stays(left, right) && stays(right, left);
}

/**
 * Whether different additions at one place may follow each other. The function hears of it, because
 * such a text can contradict itself.
 */
type Additions = false | (() => void);

/** Two changed passages between the same nonblank lines, including their original separator. */
function combineGap(gap: string, a: string, c: string): string | null {
  if (!a.endsWith("\n") || !c.endsWith("\n")) return null;
  if (isBlank(a) || isBlank(c)) {
    if (c.startsWith(a) || c.endsWith("\n" + a)) return c;
    if (a.startsWith(c) || a.endsWith("\n" + c)) return a;
    return null;
  }
  // A continuation or nested item could attach to the other device's last list item.
  const indented = /^(?:[ \t]*\r?\n)*[ \t]+\S/;
  if (indented.test(a) || indented.test(c)) return null;
  const mine = wholeLines(a);
  const other = wholeLines(c);
  // A blank line ends a list, so then a paragraph can follow.
  if (!gap && (mine.some(isRow) || other.some(isRow)) && !(isRow(a) && isRow(c))) return null;
  const taken = new Set(other);
  if (mine.some((line) => !isBlank(line) && taken.has(line))) return null;
  if (!gap) return c + a;
  // The old separator must be at the same edge of each passage. The preceding newline
  // belongs to the last line of text, so it cannot count towards a trailing separator.
  if (!a.startsWith(gap) || !c.startsWith(gap)) {
    return a.endsWith("\n" + gap) && c.endsWith("\n" + gap) ? c + a : null;
  }
  // Share the separator when there is one between paragraphs already, or it would split a list.
  const rest = a.slice(gap.length);
  const rows = isRow(rest) && isRow(other.at(-1)!);
  return c + (c.endsWith("\n" + gap) || rows ? rest : a);
}

/**
 * Keep complete additions at each gap, server first. Anything else is an ordinary edit (undefined), and null is a
 * conflict.
 */
function mergeAdditions(
  base: string,
  ours: string,
  theirs: string,
  onBothAdded: () => void,
  isMarkdown: boolean,
): string | null | undefined {
  const [b, o, t] = [wholeLines(base), wholeLines(ours), wholeLines(theirs)];
  if (!base) {
    if (!ours.endsWith("\n") || !theirs.endsWith("\n")) return null;
    // Two first pages can start with the same heading. A different header needs a decision.
    while (b.length < o.length && o[b.length] === t[b.length]) b.push(o[b.length]!);
  }
  const left = anchors(b, o);
  const right = anchors(b, t);
  if (!left || !right) return undefined;
  // In a header, the order of lines matters and a field can be there only once. It also has to stay first.
  let header = -1;
  if (opensHeader.test(ours) || opensHeader.test(theirs)) {
    header = headerEnd(b);
    if (header < 0) return null;
  }
  const result: string[] = [];
  let isCombined = false;
  let start = 0,
    i = 0,
    j = 0;
  for (let k = 0; k <= b.length; k++) {
    if (k < b.length && isBlank(b[k]!)) continue;
    const x = left[k] ?? o.length,
      y = right[k] ?? t.length;
    if (i !== x || j !== y) {
      const gap = b.slice(start, k).join("");
      const a = o.slice(i, x).join(""),
        c = t.slice(j, y).join("");
      // Two devices can insert the same field at different places in the header.
      if (a !== c && k <= header && left[header] !== header && right[header] !== header)
        return null;
      if (a === c || a === gap) result.push(c);
      else if (c === gap) result.push(a);
      else {
        const combined = combineGap(gap, a, c);
        if (combined === null) return null;
        result.push(combined);
        if (combined !== a && combined !== c) isCombined = true;
      }
    }
    if (k < b.length) result.push(b[k]!);
    start = k + 1;
    i = x + 1;
    j = y + 1;
  }
  const merged = result.join("");
  if (isMarkdown && !staysInPlace(base, ours, theirs, merged)) return null;
  if (isCombined) onBothAdded();
  return merged;
}

export function mergeText(
  base: string,
  ours: string,
  theirs: string,
  additions: Additions = () => {},
  isMarkdown = !!additions,
): string | null {
  if (ours === theirs || theirs === base) return ours;
  if (ours === base) return theirs;
  // diff3 can match different blank lines on each side and silently repeat a shared addition.
  if (additions && ours.length > base.length && theirs.length > base.length) {
    const merged = mergeAdditions(base, ours, theirs, additions, isMarkdown);
    if (merged !== undefined) return merged;
  }
  const [b, o, t] = [base.split("\n"), ours.split("\n"), theirs.split("\n")];
  // A body edit can accompany a field added at different places in the two headers.
  if ((additions || isMarkdown) && opensHeader.test(ours) && opensHeader.test(theirs)) {
    const before = opensHeader.test(base) ? headerEnd(b) : -1;
    const left = headerEnd(o);
    const right = headerEnd(t);
    if (
      left > before &&
      right > before &&
      o.slice(0, left + 1).join("\n") !== t.slice(0, right + 1).join("\n")
    )
      return null;
  }
  const regions = diff3Merge(o, b, t, {
    excludeFalseConflicts: true,
  });
  const out: string[] = [];
  for (const region of regions) {
    if (!region.ok) return null;
    // As arguments of one call, the lines of a long file exceed the stack.
    for (const line of region.ok) out.push(line);
  }
  const merged = out.join("\n");
  return isMarkdown && !staysInPlace(base, ours, theirs, merged) ? null : merged;
}

/** Frontmatter merges per field and never conflicts; the body merges as text. */
export function mergeDocument(
  base: string,
  ours: string,
  theirs: string,
  additions: Additions = () => {},
): string | null {
  try {
    return mergeFields(base, ours, theirs, additions);
  } catch {
    // Valid YAML can still refer to parts that only one side has.
    return mergeText(base, ours, theirs, false, !!additions);
  }
}

function mergeFields(
  base: string,
  ours: string,
  theirs: string,
  additions: Additions,
): string | null {
  const [b, o, t] = [split(base), split(ours), split(theirs)];
  if (!b || !o || !t) return mergeText(base, ours, theirs, false, !!additions);
  const body = mergeText(b.body, o.body, t.body, additions);
  if (body === null) return null;
  const head = (text: string, part: { body: string }) =>
    text.slice(0, -part.body.length || undefined);
  const withBody = (header: string) =>
    header && body && !header.endsWith("\n") ? header + "\n" + body : header + body;
  if (head(ours, o) === head(base, b)) return withBody(head(theirs, t));
  if (head(theirs, t) === head(base, b)) return withBody(head(ours, o));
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
