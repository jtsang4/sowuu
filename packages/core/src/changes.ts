import { createHash } from "node:crypto";
import { dirname } from "node:path/posix";
import type {
  ChangeAuthor,
  ChangeCounts,
  ChangeKind,
  ChangesRequest,
  CollectedChanges,
  FileChange,
  ResourceChange,
  ResourceChanges,
  TextChange,
  UnlistedChanges,
} from "@sowuu/sdk";
import { differences, hunksOf, type Hunk } from "./lines.ts";
import { decode } from "./search.ts";
import type { Blobs } from "./blobs.ts";
import type { FileChange as HistoryChange } from "./history.ts";
import { changedFiles } from "./history.ts";
import { isPulled, MAX_TEXT } from "./merge.ts";
import type { FileEntry, Revision } from "./model.ts";
import { CONFLICTS, INDEX, isResourcePath, isWithin, pathOf, uriOf } from "./names.ts";
import { BELOW, filesOf, copyName } from "./store.ts";
import type { ResourceRow, Store } from "./store.ts";

/** One line of `moves`: a resource got another current version on this device. */
interface Move {
  position: number;
  path: string;
  revision: string;
  deleted: number;
  time: number;
}

/**
 * The part of `moves` that an answer is about. All parts of a long answer describe the same two states. Otherwise a
 * later part would have to correct what an earlier one said about a resource that changed in between.
 */
interface Span {
  /** The state after this move is the one from before. */
  base: number;
  /** The state after this move is the one that counts as the present. */
  upto: number;
  /** What last changed from here on was in an earlier part of the same answer. */
  before: number;
}

/** How much of a text one resource may take. */
interface Limits {
  files: number;
  /** Lines of files that changed or were deleted. */
  edits: number;
  /** Lines of new files, which can be read themselves. */
  heads: number;
  /** Of these, from a single file. */
  head: number;
  /** Characters of one line. */
  width: number;
}

const AMONG_MANY: Limits = { files: 8, edits: 24, heads: 8, head: 8, width: 240 };
const ALONE: Limits = {
  files: Infinity,
  edits: Infinity,
  heads: 200,
  head: 40,
  width: Infinity,
};

/** Resources and characters in one answer. */
const MAX_CHANGES = 200;
const MAX_TEXTS = 16_000;
/** About what the place and the author of a resource take. */
const ENTRY = 120;
const TITLES = 3;

const MARK =
  /^(?<slug>[^/]+)-(?<base>\d+)-(?<code>[0-9a-f]{6})(?:\+(?<before>\d+)-(?<upto>\d+))?(?:\/(?<of>.+))?$/;
/** For whoever only needs a mark to begin with. */
const NOW = "now";
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The window shows these versions elsewhere and has already shown the cards that it answered. */
export interface OverviewChanges {
  shown: string[];
  cards: string[];
  /** Older deadlines that may have arrived only now. */
  earlier?: string[];
}

/** Compares what is here now with what was here before. `nameOf` gives the name of a device by its ID. */
export function changesSince(
  store: Store,
  { since = yesterday(), prefix: given, overview }: ChangesRequest & { overview?: OverviewChanges },
  nameOf: (device: string) => string | null,
): ResourceChanges & { own?: number; missed?: number; answered?: boolean } {
  const prefix = given ? pathOf(given) : "";
  const span = spanOf(store, since, prefix);
  const isAlone = isResourcePath(prefix) && store.row(prefix) !== undefined;
  const limits = isAlone ? ALONE : AMONG_MANY;
  const rows = store.db.all<Row>(
    `SELECT m.*, r.type, r.title, r.head
     FROM (SELECT max(position) AS last FROM moves WHERE position > ? AND position <= ? GROUP BY path)
       JOIN moves m ON m.position = last JOIN resources r ON r.path = m.path
     WHERE last < ? AND r.kind != 'system' ${prefix && `AND ${BELOW}`} ORDER BY last DESC`,
    span.base,
    span.upto,
    span.before,
    ...below(prefix),
  );
  // Earlier cleanup could erase the move immediately after a version whose content survived.
  // Find the last hole before the mark at most once, and only for an uncertain comparison.
  let gap: number | undefined;
  const lastGap = () =>
    (gap ??=
      store.db.get<{ position: number }>(
        `SELECT position FROM moves m WHERE position < ? AND NOT EXISTS
           (SELECT 1 FROM moves n WHERE n.position = m.position + 1)
         ORDER BY position DESC LIMIT 1`,
        span.base,
      )?.position ?? 0);
  const found: Found[] = [];
  const collected: Found[] = [];
  const same: number[] = [];
  const shown = new Set(overview?.shown);
  const cards = new Set(overview?.cards);
  const earlier = new Set(overview?.earlier);
  let answered = false;
  let missed = 0;
  let own = 0;
  for (const row of rows) {
    if (shown.has(row.revision)) continue;
    if (earlier.has(row.revision)) {
      missed++;
      continue;
    }
    const now = store.revision(row.revision);
    const { change, before } = compare(store, row, now, span.base, lastGap);
    if (!change) {
      same.push(row.position);
      continue;
    }
    const item = { row, change, isConflicted: Boolean(now?.conflicts.length) };
    if (now && isPulled(now) && !prefix) {
      collected.push(item);
      continue;
    }
    if (overview && now) {
      if (change === "changed" && before.revision && onlySpacing(store, before.revision, now))
        continue;
      if (now.device === store.device.id && now.actor === "desktop" && !now.merged) {
        if (now.parent && cards.has(now.parent)) {
          answered = true;
          continue;
        }
        // An edit in this window can follow one by an agent, or a merge with another device.
        const other = store.db.get(
          `SELECT 1 FROM moves m LEFT JOIN revisions v ON m.revision = v.id
           WHERE m.path = ? AND m.position > ? AND m.position <= ?
           AND (v.data ->> 'actor' IS NOT 'desktop' OR v.data ->> 'device' IS NOT ?
             OR v.data ->> 'merged' IS NOT NULL) LIMIT 1`,
          row.path,
          span.base,
          span.upto,
          store.device.id,
        );
        if (!other) own++;
      }
    }
    found.push(item);
  }

  const describe = ({ row, change }: Found): ResourceChange => {
    const { path, revision, type } = row;
    const now = store.revision(revision);
    const { before } = compare(store, row, now, span.base, lastGap);
    const title = titleOf(store, row, now);
    return {
      uri: uriOf(path),
      dir: store.placeOf(path),
      type,
      title,
      revision,
      ...(now?.conflicts.length && { conflicted: true }),
      ...(now?.origin?.goneUpstream && { gone: true }),
      change,
      time: row.time,
      ...(now && { written: Math.min(writtenAt(store, now), row.time) }),
      by: authorsOf(store, path, span, nameOf),
      ...(now?.origin && isPulled(now) && { origin: originOf(now) }),
      ...(before.revision && { before: before.revision.id }),
      ...(!now || before.isGone
        ? {}
        : !isAlone && (change === "deleted" || isPulled(now))
          ? { shortened: true }
          : compareFiles(store, before.revision, now, title, limits)),
    };
  };
  // Below a path, the order has to be that of the positions, because the next part begins at one.
  const order = prefix ? found : inTurn(found);
  const listed: { position: number; entry: ResourceChange }[] = [];
  let size = 0;
  for (const item of order) {
    if (listed.length > 0 && (listed.length >= MAX_CHANGES || size >= MAX_TEXTS)) break;
    const entry = describe(item);
    listed.push({ position: item.row.position, entry });
    size += ENTRY + sizeOf(entry);
  }
  const unlisted = order.slice(listed.length);
  const { base, upto } = span;
  const start = markAt(store, startOf(base, upto), prefix);
  const last = listed.at(-1)?.position ?? 0;
  const goesOn = prefix !== "" && unlisted.length > 0;
  const mark = markAt(store, goesOn ? { base, upto, before: last } : stateAt(upto), prefix);
  const notedFrom = store.movesNotedFrom(
    base,
    DAY.test(since) ? Date.parse(`${since}T00:00`) : undefined,
  );
  return {
    ...(overview && { own, missed, answered }),
    changes: listed.sort((a, b) => b.position - a.position).map(({ entry }) => entry),
    collected: collectedOf(store, collected),
    same: goesOn ? same.filter((position) => position > last).length : same.length,
    rest: goesOn
      ? [{ place: prefix, ...countsOf(unlisted), request: { prefix, since: mark } }]
      : restOf(unlisted, start),
    since: start,
    mark,
    ...(notedFrom !== undefined && { notedFrom }),
  };
}

type Row = Move & Pick<ResourceRow, "type" | "title" | "head">;

/** A resource that is different. Its versions are read again for the few that are described, and not kept for all. */
interface Found {
  row: Row;
  change: ChangeKind;
  isConflicted: boolean;
}

const titleOf = (
  store: Store,
  { path, position, revision, head, title }: Row,
  now: Revision | null,
) => (head === revision ? title : store.titleAt(path, position, now));

/** The first folder of a space, whether or not an extension knows it. */
const folderOf = ({ row }: Found) => row.path.split("/", 2).join("/");

/** One of each folder after the other, so that thousands of notes do not hide three tasks. */
function inTurn(found: Found[]): Found[] {
  return [...Map.groupBy(found, folderOf).values()]
    .flatMap((group) => group.map((item, turn) => ({ item, turn })))
    .sort((a, b) => a.turn - b.turn)
    .map(({ item }) => item);
}

function countsOf(found: Found[]): ChangeCounts {
  const counts = { new: 0, changed: 0, deleted: 0, back: 0, conflicted: 0 };
  for (const { change, isConflicted } of found) {
    counts[change]++;
    if (isConflicted) counts.conflicted++;
  }
  return counts;
}

/** The lowest folder that has all of them. */
function commonOf(folders: string[]): string {
  const [first = [], ...others] = [...new Set(folders)].map((folder) => folder.split("/"));
  const differs = first.findIndex((part, i) => others.some((parts) => parts[i] !== part));
  return (differs < 0 ? first : first.slice(0, differs)).join("/");
}

const restOf = (found: Found[], since: string): UnlistedChanges[] =>
  [...Map.groupBy(found, folderOf).values()].map((group) => {
    const place = commonOf(group.map(({ row }) => dirname(row.path)));
    return { place, ...countsOf(group), request: { prefix: place, since } };
  });

/** By source and by who did it, the latest first. */
function collectedOf(store: Store, found: Found[]): CollectedChanges[] {
  const groups = new Map<string, { head: Revision; items: Found[] }>();
  for (const item of found) {
    const head = store.revision(item.row.revision)!;
    const key = JSON.stringify([originOf(head), head.actor, item.row.type.split("/")[0]]);
    const group = groups.get(key);
    if (group) group.items.push(item);
    else groups.set(key, { head, items: [item] });
  }
  return [...groups.values()].map(({ head, items }) => ({
    origin: originOf(head),
    ...(head.actor && { actor: head.actor }),
    type: commonOf(items.map(({ row }) => row.type)),
    ...countsOf(items),
    titles: items
      .filter(({ change }) => change !== "deleted")
      .slice(0, TITLES)
      .map(({ row }) => clip(titleOf(store, row, store.revision(row.revision)), 0, 100)),
  }));
}

const below = (prefix: string) => (prefix ? [prefix, prefix, prefix, prefix] : []);

// Marks

function yesterday(): string {
  const day = new Date();
  day.setDate(day.getDate() - 1);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())}`;
}

/** All that changed between the two. */
const startOf = (base: number, upto: number): Span => ({ base, upto, before: upto + 1 });
/** Nothing came after it yet. */
const stateAt = (position: number): Span => startOf(position, position);

/** The name of the device is for people. The code says whether the mark is from here, and from this history. */
function markAt(store: Store, span: Span, prefix: string): string {
  const { base, before, upto } = span;
  const rest = base !== upto ? `+${before}-${upto}` : "";
  return `${store.device.slug}-${base}-${codeOf(store, span, prefix, true)}${rest}${prefix && `/${prefix}`}`;
}

/** Two devices can have noted the same, and still differ after it. */
function codeOf(store: Store, { base, before, upto }: Span, prefix: string, issue: boolean) {
  const name = store.historyAt(upto, issue ? base : undefined);
  return (
    name &&
    createHash("sha256")
      .update([store.device.id, name, base, before, upto, prefix].join(" "))
      .digest("hex")
      .slice(0, 6)
  );
}

function spanOf(store: Store, since: string, prefix: string): Span {
  const last = store.lastMove();
  if (since === NOW) return stateAt(last);
  const mark = MARK.exec(since)?.groups;
  if (!mark) return startOf(beforeDay(store, since), last);
  const { slug, code, of } = mark;
  const base = Number(mark.base);
  const isPart = mark.before !== undefined;
  const span = isPart
    ? { base, upto: Number(mark.upto), before: Number(mark.before) }
    : stateAt(base);
  const instead = `Give a day instead, such as ${yesterday()}`;
  if (codeOf(store, span, of ?? "", false) !== code) {
    throw new Error(
      slug === store.device.slug
        ? `The mark ${since} does not fit what this device has noted, as after a backup was restored. ${instead}`
        : `The mark ${since} is from the device "${slug}". It counts only there, because each device receives changes in an order of its own. ${instead}`,
    );
  }
  if (of && of !== prefix && isMore(store, prefix, of)) {
    throw new Error(
      `The mark ${since} only knows what was said about ${of}. Ask for that again, or give a day, such as ${yesterday()}`,
    );
  }
  return isPart ? span : startOf(base, last);
}

/** Whether there is something at `prefix` that an answer about `of` did not mention. */
function isMore(store: Store, prefix: string, of: string): boolean {
  const found = store.db.get(
    `SELECT 1 FROM resources r WHERE r.kind != 'system' AND NOT ${BELOW} ${prefix && `AND ${BELOW}`} LIMIT 1`,
    ...below(of),
    ...below(prefix),
  );
  return found !== undefined;
}

/** The last move before a day began on the clock of this device. */
function beforeDay(store: Store, day: string): number {
  const date = new Date(`${day}T00:00`);
  // `Date` makes 2027-03-02 of 2027-02-30.
  if (!DAY.test(day) || date.getDate() !== Number(day.slice(-2))) {
    throw new Error(
      `"${day}" is neither a mark that an earlier answer gave, nor a day such as ${yesterday()}`,
    );
  }
  // Where the clock went back, this begins with the first move that has the day, and so finds more rather than less.
  return store.db.get<{ base: number }>(
    `SELECT ifnull(max(position), 0) AS base FROM moves
     WHERE position < ifnull((SELECT min(position) FROM moves WHERE time >= ?), ?)`,
    date.getTime(),
    Number.MAX_SAFE_INTEGER,
  )!.base;
}

// One resource

interface Before {
  /** The last version that was not deleted. */
  revision: Revision | null;
  /** There was one, and it is not on this device any more. */
  isGone: boolean;
}

/**
 * How a resource differs from what it was after the move `base`. Without `change`, it does not. `now` is null if that
 * version is gone.
 */
function compare(
  store: Store,
  { path, deleted, revision: head }: Move,
  now: Revision | null,
  base: number,
  lastGap: () => number,
): { change?: ChangeKind; before: Before } {
  const find = (condition: string) =>
    store.db.get<Move>(
      `SELECT * FROM moves WHERE path = ? AND position <= ? ${condition} ORDER BY position DESC LIMIT 1`,
      path,
      base,
    );
  const was = find("");
  const live = was?.deleted ? find("AND deleted = 0") : was;
  let revision = live ? store.revision(live.revision) : null;
  if (live && revision && isPulled(revision) && live.position < base) {
    // A remote parent names the preceding upload. Only a local edit names the preceding head here.
    const follows = (v: Revision | null) =>
      v?.device === store.device.id && !v.merged && v.parent === live.revision;
    if (!follows(now) && live.position <= lastGap()) {
      const next = store.db.get<Move>(
        "SELECT * FROM moves WHERE path = ? AND position > ? ORDER BY position LIMIT 1",
        path,
        live.position,
      );
      if (!next || !follows(store.revision(next.revision))) revision = null;
    }
  }
  const before = { revision, isGone: live !== undefined && !revision };
  const wasHere = was !== undefined && !was.deleted;
  if (deleted) return wasHere ? { change: "deleted", before } : { before };
  if (!was) return { change: "new", before };
  if (!wasHere) return { change: "back", before };
  const isSame = was.revision === head || (revision && now && isAlike(revision, now));
  return isSame ? { before } : { change: "changed", before };
}

/** Nobody wrote anything when a device merged two versions. */
function writtenAt(store: Store, { time, parent, merged }: Revision): number {
  if (!merged) return time;
  const sides = [parent, merged].flatMap((id) => (id && store.revision(id)) || []);
  return sides.length === 2 ? Math.max(...sides.map((side) => writtenAt(store, side))) : time;
}

/** Whether a reader would find the same. Files can be cut into other pieces, for example. */
function isAlike(a: Revision, b: Revision): boolean {
  const files = new Map(filesOf(a));
  const others = filesOf(b);
  return (
    Boolean(a.origin?.goneUpstream) === Boolean(b.origin?.goneUpstream) &&
    files.size === others.length &&
    others.every(([path, { hash }]) => files.get(path)?.hash === hash)
  );
}

const changesBetween = (before: Revision | null, head: Revision) =>
  changedFiles(new Map(filesOf(before)), new Map(head.deleted ? [] : filesOf(head)));

/** A save that only changed blank lines or line endings. */
function onlySpacing(store: Store, before: Revision, head: Revision): boolean {
  const files = changesBetween(before, head);
  return (
    files.length > 0 &&
    files.every(({ before: old, after: now, from }) => {
      if (!old || !now || from) return false;
      const a = readLines(store, old);
      const b = readLines(store, now);
      const text = (lines: string[]) => lines.filter((line) => line.trim()).join("\n");
      return Array.isArray(a) && Array.isArray(b) && text(a) === text(b);
    })
  );
}

function authorsOf(
  store: Store,
  path: string,
  { base, upto }: Span,
  nameOf: (device: string) => string | null,
): ChangeAuthor[] {
  type Version = Pick<Revision, "id" | "parent" | "merged" | "device" | "actor">;
  const columns = ["id", "parent", "merged", "device", "actor"]
    .map((name) => `json_extract(v.data, '$.${name}') AS ${name}`)
    .join(", ");
  const versions = store.db.all<Version>(
    `SELECT ${columns} FROM moves m JOIN revisions v ON v.id = m.revision
     WHERE m.path = ? AND m.position > ? AND m.position <= ? ORDER BY m.position`,
    path,
    base,
    upto,
  );
  const authors = new Map<string, ChangeAuthor>();
  const add = ({ device, actor }: Version) =>
    authors.set(JSON.stringify([device, actor]), { actor, device: nameOf(device) });
  for (const version of versions) {
    // Nobody wrote a version that this device merged. Of its two sides, one or both were never current here.
    if (!version.merged || version.device !== store.device.id) add(version);
    else {
      for (const id of [version.parent, version.merged]) {
        const isCurrent = "SELECT 1 FROM moves WHERE path = ? AND revision = ? AND position <= ?";
        const side = id && !store.db.get(isCurrent, path, id, upto) ? store.revision(id) : null;
        if (side) add(side);
      }
    }
  }
  return [...authors.values()];
}

function originOf({ origin }: Revision): { extension: string; source?: string } {
  const { extension = "", source } = origin ?? {};
  return { extension, ...(source && { source }) };
}

const sizeOf = ({ title, files = [] }: ResourceChange) =>
  title.length +
  files
    .flatMap(({ path, places = [] }) => [
      path,
      ...places.flatMap((p) => [...p.removed, ...p.added]),
    ])
    .reduce((sum, text) => sum + text.length + 5, 0);

// Files

/** Why there is no text to show. `large`: too much of it. */
type NoText = NonNullable<FileChange["reason"]>;

export interface FileDiff extends HistoryChange {
  /** In bytes, before and after. Null where there is no file. */
  sizes: [before: number | null, after: number | null];
  hunks?: Hunk[];
  why?: NoText;
}

export function textOf(blobs: Blobs, entry: FileEntry): { text: string } | { why: NoText } {
  if (blobs.missing(entry).length > 0) return { why: "missing" };
  if (entry.size > MAX_TEXT) return { why: "large" };
  const content = blobs.read(entry);
  if (!content) return { why: "missing" };
  const text = decode(content, false);
  return text === null ? { why: "binary" } : { text };
}

export function compareFile(
  blobs: Blobs,
  change: HistoryChange,
  before?: FileEntry,
  after?: FileEntry,
): FileDiff {
  const result: FileDiff = { ...change, sizes: [before?.size ?? null, after?.size ?? null] };
  if (before && before.hash === after?.hash) return { ...result, hunks: [] };
  const old = before ? textOf(blobs, before) : { text: "" };
  if ("why" in old) return { ...result, ...old };
  const now = after ? textOf(blobs, after) : { text: "" };
  if ("why" in now) return { ...result, ...now };
  return { ...result, hunks: hunksOf(old.text, now.text) };
}

function compareFiles(
  store: Store,
  before: Revision | null,
  head: Revision,
  title: string,
  limits: Limits,
): Pick<ResourceChange, "files" | "moreFiles" | "shortened"> {
  const left = { ...limits };
  const all = changesBetween(before, head);
  const index = all.findIndex(({ file }) => file === INDEX);
  if (index > 0) all.unshift(...all.splice(index, 1));
  const files: FileChange[] = [];
  let isShortened = all.length > limits.files;
  for (const { file: path, from, before, after: now, change: kind } of all.slice(0, limits.files)) {
    const old = before ?? commonVersion(head, path);
    const entry = (now ?? old) as FileEntry;
    const change = kind === "moved" || kind === "added" ? "new" : kind;
    const file: FileChange = { path, change, ...(from && { from }), size: entry.size };
    files.push(file);
    if (from) continue;
    const [was, is] = [readLines(store, old), readLines(store, now)];
    const reason = [was, is].find((text) => typeof text === "string");
    if (reason) {
      file.reason = reason as FileChange["reason"];
      continue;
    }
    const isNew = change === "new" && !old;
    const text = is as string[];
    const shown = isNew && path === INDEX ? withoutTitle(text, title) : text;
    const places = placesOf(was as string[], shown);
    file.added = places.reduce((sum, { added }) => sum + added.length, 0);
    file.removed = places.reduce((sum, { removed }) => sum + removed.length, 0);
    const budget = isNew ? Math.min(left.heads, left.head) : left.edits;
    file.places = shorten(
      isNew ? textFirst(shown, endOfFields(text), places, budget) : places,
      budget,
      limits.width,
    );
    const lines = file.places.reduce((sum, p) => sum + p.removed.length + p.added.length, 0);
    if (isNew) left.heads -= lines;
    else left.edits -= lines;
    const wanted = places.flatMap((p) => [...p.removed, ...p.added]);
    isShortened ||= lines < wanted.length || wanted.some((line) => line.length > limits.width);
  }
  const moreFiles = all.length - files.length;
  return { files, ...(moreFiles > 0 && { moreFiles }), ...(isShortened && { shortened: true }) };
}

/** What both versions of a conflict came from. Against it, the copy shows only what the other side wrote. */
function commonVersion({ conflicts }: Revision, path: string): FileEntry | undefined {
  if (!isWithin(path, CONFLICTS)) return undefined;
  const [, name, ...rest] = path.split("/");
  const copy = conflicts.find((c) => copyName(c) === name);
  return copy?.base.find((file) => file.path === rest.join("/"));
}

/** The lines of a text, or why there are none to compare. */
function readLines(
  store: Store,
  entry: FileEntry | undefined,
): string[] | NonNullable<FileChange["reason"]> {
  if (!entry) return [];
  const content = textOf(store.blobs, entry);
  if ("why" in content) return content.why;
  const lines = content.text.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/** Blank lines tell a reader nothing. */
function placesOf(old: string[], now: string[]): TextChange[] {
  const hasText = (line: string) => line.trim() !== "";
  return differences(old, now).flatMap(({ old: [from, to], now: [start, end] }) => {
    const all = now.slice(start, end);
    const [removed, added] = [old.slice(from, to).filter(hasText), all.filter(hasText)];
    if (removed.length + added.length === 0) return [];
    return [{ line: start + Math.max(0, all.findIndex(hasText)) + 1, removed, added }];
  });
}

/** The line that ends the fields of a page, or -1 if it has none. */
const endOfFields = (lines: string[]): number =>
  lines[0] === "---" ? lines.indexOf("---", 1) : -1;

/** The title of a new resource is known already. Its other fields and its text are not. */
function withoutTitle(lines: string[], title: string): string[] {
  const end = endOfFields(lines);
  const heading = lines.findIndex((line, i) => i > end && line.trim() !== "");
  const isKnown = (line: string, i: number) =>
    i <= end
      ? i === 0 || i === end || /^title: *(["']?)(.*)\1 *$/.exec(line)?.[2] === title
      : i === heading && /^# +(.*?) *$/.exec(line)?.[1] === title;
  return lines.map((line, i) => (isKnown(line, i) ? "" : line));
}

/** Fields alone do not say what a new page is about, so they leave at least half of the lines to its text. */
function textFirst(text: string[], end: number, places: TextChange[], lines: number): TextChange[] {
  const [all] = places;
  if (end < 0 || !all || all.added.length <= lines) return places;
  const body = placesOf([], text.slice(end + 1)).map((p) => ({ ...p, line: p.line + end + 1 }));
  const wanted = body.reduce((sum, { added }) => sum + added.length, 0);
  const fields = all.added.slice(0, all.added.length - wanted);
  const some = fields.slice(0, Math.max(Math.floor(lines / 2), lines - wanted));
  return [{ ...all, added: some }, ...body].filter(({ added }) => added.length > 0);
}

function shorten(places: TextChange[], lines: number, width: number): TextChange[] {
  let left = lines;
  return places.flatMap(({ line, removed, added }) => {
    if (left <= 0) return [];
    // A few of each say more than all of what is gone and nothing of what came.
    const isBoth = removed.length > 0 && added.length > 0;
    const first = isBoth ? Math.max(1, left - added.length, Math.ceil(left / 2)) : left;
    const less = removed.slice(0, first);
    const some = added.slice(0, Math.max(0, left - less.length));
    left -= less.length + some.length;
    return [
      {
        line,
        removed: less.map((text, i) => around(text, added[i], width)),
        added: some.map((text, i) => around(text, removed[i], width)),
      },
    ];
  });
}

/** Some people write a whole day in one line. Then only the part that differs from the other version counts. */
function around(text: string, other: string | undefined, width: number): string {
  if (text.length <= width) return text;
  let at = 0;
  while (other && at < other.length && text[at] === other[at]) at++;
  return clip(text, at > width / 2 ? at - Math.floor(width / 4) : 0, width);
}

function clip(text: string, from: number, width: number): string {
  const isHalf = (i: number) => /[\uDC00-\uDFFF]/.test(text[i] ?? "");
  const start = isHalf(from) ? from - 1 : from;
  const end = start + width - Number(isHalf(start + width));
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}
