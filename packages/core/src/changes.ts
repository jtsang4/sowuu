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
  Values,
} from "@sowuu/sdk";
import { localDay } from "./dates.ts";
import { parse } from "./document.ts";
import { differences, hunksOf, plain, type Hunk } from "./lines.ts";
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
  seq: number | null;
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
  /** Calendar day from which the request began, when not started from a device mark. */
  day?: string;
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
  /^(?<slug>[^/]+)-(?<base>\d+)-(?<code>[0-9a-f]{6})(?:\+(?<before>\d+)-(?<upto>\d+)(?:@(?<day>\d{4}-\d{2}-\d{2}))?)?(?:\/(?<of>.+))?$/;
/** For whoever only needs a mark to begin with. */
const NOW = "now";
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The window shows these versions elsewhere and has already shown the cards that it answered. */
export interface OverviewChanges {
  shown: string[];
  cards: string[];
  /** Count from the latest Overview visit across devices, not only this one. */
  lastVisit?: boolean;
}

/** The title of a source that writes for the user, or null for any other. */
export type AuthoredBy = (origin: {
  extension: string;
  source?: string;
  relation?: "own" | "followed";
}) => string | null;

/** Compares what is here now with what was here before. `nameOf` gives the name of a device by its ID. */
export function changesSince(
  store: Store,
  { since = yesterday(), prefix: given, overview }: ChangesRequest & { overview?: OverviewChanges },
  nameOf: (device: string) => string | null,
  authoredBy: AuthoredBy = () => null,
  isSettled?: (type: string, meta: Values) => boolean,
  seenSeq?: number,
): Omit<ResourceChanges, "changes"> & {
  changes: OverviewChange[];
  answered?: boolean;
} {
  const prefix = given ? pathOf(given) : "";
  const span = spanOf(store, since, prefix, seenSeq);
  const dayStart = span.day ? new Date(`${span.day}T00:00`).getTime() : undefined;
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
  const authored: (Found & { written: number; begins: string; sourceTitle: string })[] = [];
  const same: number[] = [];
  const shown = new Set(overview?.shown);
  const cards = new Set(overview?.cards);
  let answered = false;
  for (const row of rows) {
    if (shown.has(row.revision)) continue;
    if (
      seenSeq !== undefined &&
      row.seq !== null &&
      row.seq <= seenSeq &&
      isWithin(row.path, "personal")
    ) {
      continue;
    }
    const unseen =
      seenSeq !== undefined &&
      row.seq !== null &&
      row.seq > seenSeq &&
      isWithin(row.path, "personal");
    if (dayStart !== undefined && row.time < dayStart && !unseen) continue;
    const now = store.revision(row.revision);
    const { change, before, beforePos } = compare(
      store,
      row,
      now,
      span.base,
      lastGap,
      seenSeq,
      Boolean(overview),
      dayStart,
    );
    if (!change) {
      same.push(row.position);
      continue;
    }
    if (overview && change === "deleted" && !before.revision && !before.isGone) {
      const by = authorsOf(
        store,
        row.path,
        { ...span, base: Math.max(span.base, beforePos) },
        nameOf,
        change,
        before.revision,
      );
      if (by.length === 1 && isKnownAgent(by[0]!.actor)) {
        same.push(row.position);
        continue;
      }
    }
    const item = { row, change, isConflicted: Boolean(now?.conflicts.length) };
    if (now && isPulled(now) && !prefix) {
      const sourceTitle =
        change === "deleted"
          ? null
          : authoredBy({
              ...originOf(now),
              ...(now.origin?.relation && { relation: now.origin.relation }),
            });
      if (sourceTitle === null) {
        collected.push(item);
        continue;
      }
      const begins = beginningOf(store, row);
      if (begins) {
        authored.push({
          ...item,
          begins,
          written: Math.min(writtenAt(store, now), row.time),
          sourceTitle,
        });
        continue;
      }
    }
    const meta = change === "deleted" ? undefined : store.summary(row.path)?.meta;
    const settled = Boolean(meta && isSettled?.(row.type, meta));
    if (overview && now) {
      if (change === "changed" && before.revision && onlySpacing(store, before.revision, now))
        continue;
      if (
        now.actor === "desktop" &&
        !now.merged &&
        (settled || (now.device === store.device.id && now.parent && cards.has(now.parent)))
      ) {
        answered = true;
        continue;
      }
    }
    found.push({ ...item, ...(settled && { settled: true }) });
  }

  const describe = ({ row, change, settled }: Found): OverviewChange => {
    const { path, revision, type } = row;
    const now = store.revision(revision);
    const { before, beforePos } = compare(
      store,
      row,
      now,
      span.base,
      lastGap,
      seenSeq,
      Boolean(overview),
      dayStart,
    );
    const title = titleOf(store, row, now);
    return {
      uri: uriOf(path),
      dir: store.placeOf(path),
      type,
      title,
      revision,
      ...(now?.conflicts.length && { conflicted: true }),
      ...(now?.origin?.goneUpstream && { gone: true }),
      ...(settled && { settled: true }),
      change,
      time: row.time,
      ...(now && { written: Math.min(writtenAt(store, now), row.time) }),
      by: authorsOf(
        store,
        path,
        { ...span, base: Math.max(span.base, beforePos) },
        nameOf,
        change,
        before.revision,
      ),
      ...(now?.origin && isPulled(now) && { origin: originOf(now) }),
      ...(before.revision && { before: before.revision.id }),
      ...(!now || before.isGone
        ? {}
        : !isAlone && (change === "deleted" || isPulled(now))
          ? { shortened: true }
          : compareFiles(store, before.revision, now, title, limits)),
    };
  };
  authored.sort((a, b) => b.written - a.written || b.row.position - a.row.position);
  // What does not fit is at least counted.
  collected.push(...authored.splice(MAX_CHANGES));
  // Below a path, the order has to be that of the positions, because the next part begins at one.
  const order = prefix ? found : inTurn(found);
  const listed: { position: number; entry: OverviewChange }[] = [];
  let size = 0;
  for (const item of order) {
    if (listed.length > 0 && (listed.length >= MAX_CHANGES || size >= MAX_TEXTS)) break;
    const entry = describe(item);
    listed.push({ position: item.row.position, entry });
    size += ENTRY + sizeOf(entry);
  }
  const unlisted = order.slice(listed.length);
  const { base, upto, day } = span;
  const start = markAt(store, startOf(base, upto, day), prefix);
  const last = listed.at(-1)?.position ?? 0;
  const goesOn = prefix !== "" && unlisted.length > 0;
  const mark = markAt(
    store,
    goesOn ? { base, upto, before: last, ...(day && { day }) } : stateAt(upto),
    prefix,
  );
  const notedFrom = store.movesNotedFrom(
    base,
    DAY.test(since) ? Date.parse(`${since}T00:00`) : undefined,
  );
  return {
    ...(overview && { answered }),
    changes: listed.sort((a, b) => b.position - a.position).map(({ entry }) => entry),
    ...(authored.length > 0 && {
      authored: authored.map((item) => ({
        ...describe(item),
        begins: item.begins,
        sourceTitle: item.sourceTitle,
      })),
    }),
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

export interface OverviewChange extends ResourceChange {
  /** Nothing is left to do about it, as its type says. */
  settled?: boolean;
}

/** A resource that is different. Its versions are read again for the few that are described, and not kept for all. */
interface Found {
  row: Row;
  change: ChangeKind;
  isConflicted: boolean;
  settled?: boolean;
}

const titleOf = (
  store: Store,
  { path, position, revision, head, title }: Row,
  now: Revision | null,
) => (head === revision ? title : store.titleAt(path, position, now));

const SENTENCES = new Intl.Segmenter(undefined, { granularity: "sentence" });

/** The first sentence after the title. A heading is one only if there is nothing else. */
function beginningOf(store: Store, { revision, title }: Row): string {
  const now = store.revision(revision);
  const index = now?.files.find(({ path }) => path === INDEX);
  const found = index && textOf(store.blobs, index);
  if (!found || !("text" in found)) return "";
  const lines = parse(found.text)
    .body.split("\n")
    .filter((line) => /[\p{L}\p{N}]/u.test(line) && plain(line) !== title);
  const line = plain(lines.find((line) => !/^\s*(#|\||```)/.test(line)) ?? lines[0] ?? "").replace(
    /^\d+[.)]\s+/,
    "",
  );
  const [first] = SENTENCES.segment(line);
  return first ? clip(first.segment.trim(), 0, 200) : "";
}

/** The first folder of a space, whether or not an extension knows it. */
const folderOf = ({ row }: Found) => row.path.split("/", 2).join("/");

/** One of each folder after the other, so that thousands of notes do not hide three tasks. */
function inTurn(found: Found[]): Found[] {
  return [...Map.groupBy(found, folderOf).values()]
    .flatMap((group) =>
      group
        .toSorted((a, b) => Number(Boolean(a.settled)) - Number(Boolean(b.settled)))
        .map((item, turn) => ({ item, turn })),
    )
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
  return localDay(day.getTime());
}

/** All that changed between the two. */
const startOf = (base: number, upto: number, day?: string): Span => ({
  base,
  upto,
  before: upto + 1,
  ...(day && { day }),
});
/** Nothing came after it yet. */
const stateAt = (position: number): Span => startOf(position, position);

/** The name of the device is for people. The code says whether the mark is from here, and from this history. */
function markAt(store: Store, span: Span, prefix: string): string {
  const { base, before, upto, day } = span;
  const rest = base !== upto ? `+${before}-${upto}${day ? `@${day}` : ""}` : "";
  return `${store.device.slug}-${base}-${codeOf(store, span, prefix, true)}${rest}${prefix && `/${prefix}`}`;
}

/** Two devices can have noted the same, and still differ after it. */
function codeOf(store: Store, { base, before, upto, day }: Span, prefix: string, issue: boolean) {
  const name = store.historyAt(upto, issue ? base : undefined);
  return (
    name &&
    createHash("sha256")
      .update([store.device.id, name, base, before, upto, prefix, ...(day ? [day] : [])].join(" "))
      .digest("hex")
      .slice(0, 6)
  );
}

/** A whole-context mark for the current state on this device. */
export const markNow = (store: Store): string => markAt(store, stateAt(store.lastMove()), "");

/** The local move position that a whole-context mark from this device names, or null. */
export function markPosition(store: Store, mark: string): number | null {
  const groups = MARK.exec(mark)?.groups;
  if (!groups || groups.before !== undefined || groups.of !== undefined) return null;
  const base = Number(groups.base);
  return codeOf(store, stateAt(base), "", false) === groups.code ? base : null;
}

/** Validates a whole-context mark from this device, or returns null if `value` is not a mark. */
export function resolveMark(store: Store, value: string): number | null {
  const groups = MARK.exec(value)?.groups;
  if (!groups) return null;
  const pos = markPosition(store, value);
  if (pos !== null) return pos;
  const instead = `Give a day or time instead, such as ${yesterday()}`;
  throw new Error(
    groups.slug === store.device.slug
      ? `The mark ${value} does not fit what this device has noted, as after a backup was restored. ${instead}`
      : `The mark ${value} is from the device "${groups.slug}". It counts only there, because each device receives changes in an order of its own. ${instead}`,
  );
}

function spanOf(store: Store, since: string, prefix: string, seenSeq?: number): Span {
  const last = store.lastMove();
  if (since === NOW) return stateAt(last);
  const mark = MARK.exec(since)?.groups;
  if (!mark) {
    const dayBase = beforeDay(store, since);
    const base = seenSeq !== undefined ? Math.min(dayBase, beforeUnseen(store, seenSeq)) : dayBase;
    return startOf(base, last, since);
  }
  const { slug, code, of, day } = mark;
  const base = Number(mark.base);
  const isPart = mark.before !== undefined;
  const span: Span = isPart
    ? { base, upto: Number(mark.upto), before: Number(mark.before), ...(day && { day }) }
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

/** The last move before any move that arrived on the server after `seenSeq`. */
function beforeUnseen(store: Store, seenSeq: number): number {
  return store.db.get<{ base: number }>(
    `SELECT ifnull(max(position), 0) AS base FROM moves
     WHERE position < ifnull(
       (SELECT min(position) FROM moves WHERE seq IS NOT NULL AND seq > ? AND instr(path, 'personal/') = 1),
       ?
     )`,
    seenSeq,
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
  { path, position, deleted, revision: head }: Move,
  now: Revision | null,
  base: number,
  lastGap: () => number,
  seenSeq?: number,
  showNewDeleted = false,
  dayStart?: number,
): { change?: ChangeKind; before: Before; beforePos: number } {
  const seen = seenSeq !== undefined && isWithin(path, "personal") ? seenSeq : -1;
  const find = (condition: string) =>
    store.db.get<Move>(
      `SELECT * FROM moves
       WHERE path = ? AND position < ?
         AND (position <= ?
           OR (seq IS NOT NULL AND seq <= ?)
           OR (? IS NOT NULL AND time < ? AND (? < 0 OR seq IS NULL OR seq <= ?)))
         ${condition}
       ORDER BY position DESC LIMIT 1`,
      path,
      position,
      base,
      seen,
      dayStart ?? null,
      dayStart ?? 0,
      seen,
      seen,
    );
  const was = find("");
  const beforePos = was?.position ?? 0;
  const live = was?.deleted ? find("AND deleted = 0") : was;
  let revision = live ? store.revision(live.revision) : null;
  if (live && revision && isPulled(revision) && live.position < Math.max(base, beforePos)) {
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
  if (deleted) {
    const showDeleted = wasHere || (showNewDeleted && !was && now !== null && !now.mayReturn);
    return showDeleted ? { change: "deleted", before, beforePos } : { before, beforePos };
  }
  if (!was) return { change: "new", before, beforePos };
  if (!wasHere) return { change: "back", before, beforePos };
  const isSame = was.revision === head || (revision && now && isAlike(revision, now));
  return isSame ? { before, beforePos } : { change: "changed", before, beforePos };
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

/** What `isAlike` compares, as one key: deletion, goneUpstream, and sorted file paths with hashes. */
function contentKey(rev: Revision): string {
  if (rev.deleted) return "deleted";
  const files = filesOf(rev)
    .map(([path, { hash }]) => `${path}\0${hash}`)
    .sort()
    .join("\0");
  return `${rev.origin?.goneUpstream ? 1 : 0}\0${files}`;
}

/** A named agent rather than the person in the app, a plain command, or an untagged file edit. */
const isKnownAgent = (actor: string | null): boolean =>
  actor !== null && actor !== "desktop" && actor !== "cli";

function authorsOf(
  store: Store,
  path: string,
  { base, upto }: Span,
  nameOf: (device: string) => string | null,
  change: ChangeKind,
  before: Revision | null,
): ChangeAuthor[] {
  const versions = store.db
    .all<{ data: string }>(
      `SELECT v.data FROM moves m JOIN revisions v ON v.id = m.revision
       WHERE m.path = ? AND m.position > ? AND m.position <= ? ORDER BY m.position`,
      path,
      base,
      upto,
    )
    .map(({ data }) => JSON.parse(data) as Revision);
  // Drop intermediate versions whose state was undone back to an earlier one (e.g. resolving a conflict with --use current).
  let effective = versions;
  if (versions.length > 1) {
    const beforeKey = change === "back" ? "deleted" : before ? contentKey(before) : null;
    const kept: { version: Revision; key: string }[] = [];
    const at = new Map<string, number>();
    for (const version of versions) {
      const key = contentKey(version);
      if (key === beforeKey) {
        kept.length = 0;
        at.clear();
        continue;
      }
      const same = at.get(key);
      if (same !== undefined) {
        for (let i = same + 1; i < kept.length; i++) {
          const dropped = kept[i]!.key;
          if (at.get(dropped) === i) at.delete(dropped);
        }
        kept.splice(same + 1);
      }
      if (!at.has(key)) at.set(key, kept.length);
      kept.push({ version, key });
    }
    effective = kept.map(({ version }) => version);
  }
  const authors = new Map<string, ChangeAuthor>();
  const add = ({ device, actor }: Pick<Revision, "device" | "actor">) =>
    authors.set(JSON.stringify([device, actor]), { actor, device: nameOf(device) });
  for (const version of effective) {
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

/** Maximum file entries read when walking back to order changed files, so large folders stay fast. */
const MAX_FILE_ENTRIES = 50_000;
/** Minimum entry cost per revision step, so deep histories of small resources stay bounded too. */
const STEP_COST = 50;
/** Maximum non-text files probed before stopping the search for showable text. */
const MAX_NON_TEXT_PROBES = 64;

type TextResult = ReturnType<typeof textOf>;

function previousOf(store: Store, curr: Revision, before: Revision | null): Revision | null {
  if (before && (curr.parent === before.id || curr.merged === before.id)) return before;
  let prevId = curr.parent;
  if (curr.merged) {
    const pos = (id: string | null) =>
      id
        ? (store.db.get<{ position: number }>(
            "SELECT max(position) AS position FROM moves WHERE path = ? AND revision = ?",
            curr.path,
            id,
          )?.position ?? -1)
        : -1;
    if (pos(curr.merged) > pos(curr.parent)) prevId = curr.merged;
  }
  return prevId ? store.revision(prevId) : null;
}

function indexFirst<T extends { file: string }>(items: T[]): T[] {
  const at = items.findIndex(({ file }) => file === INDEX);
  return at > 0 ? [items[at]!, ...items.slice(0, at), ...items.slice(at + 1)] : items;
}

function isShowable(
  head: Revision,
  item: ReturnType<typeof changesBetween>[number],
  readText: (entry: FileEntry) => TextResult,
): boolean {
  if (item.from) return true;
  const old = item.before ?? commonVersion(head, item.file);
  if (old && "why" in readText(old)) return false;
  if (item.after && "why" in readText(item.after)) return false;
  return true;
}

/**
 * Orders changed files so showable text changed last comes first, breaking ties with `index.md` and
 * then by path. Markdown frontmatter-only edits count behind text changes, and files whose text
 * cannot be shown (pictures, binary, large, missing) rank behind showable text. Walks back until
 * `limit` showable files are found or `MAX_FILE_ENTRIES` entries have been read; unreached files
 * keep `index.md`-first alphabetical order.
 */
function orderFiles(
  store: Store,
  before: Revision | null,
  head: Revision,
  all: ReturnType<typeof changesBetween>,
  limit: number,
  textCache: Map<string, TextResult>,
): ReturnType<typeof changesBetween> {
  const ordered = indexFirst(all);
  if (ordered.length <= 1 || !head.parent || head.id === before?.id) return ordered;
  const readText = (entry: FileEntry): TextResult => {
    let result = textCache.get(entry.hash);
    if (!result) {
      result = textOf(store.blobs, entry);
      textCache.set(entry.hash, result);
    }
    return result;
  };
  const remaining = new Map(ordered.map((item) => [item.file, item]));
  const contentStep = new Map<string, number>();
  const hashStep = new Map<string, number>();
  const showable = new Map<string, boolean>();
  const seen = new Set<string>();
  let curr: Revision | null = head;
  let currFiles = new Map(head.deleted ? [] : filesOf(head));
  let entries = Math.max(STEP_COST, currFiles.size);
  let showableFound = 0;
  let nonTextProbed = 0;
  for (
    let step = 0;
    curr &&
    curr.id !== before?.id &&
    entries + Math.max(STEP_COST, currFiles.size) <= MAX_FILE_ENTRIES;
    step++
  ) {
    if (seen.has(curr.id)) break;
    seen.add(curr.id);
    const prev = previousOf(store, curr, before);
    const prevFiles = new Map(!prev || prev.deleted ? [] : filesOf(prev));
    entries += Math.max(STEP_COST, prevFiles.size);
    for (const [file, item] of remaining) {
      const a = currFiles.get(file);
      const b = prevFiles.get(file);
      if (a?.hash === b?.hash) continue;
      if (!hashStep.has(file)) hashStep.set(file, step);
      if (!a || !b || !file.endsWith(".md") || bodyChanged(readText, a, b)) {
        contentStep.set(file, step);
        remaining.delete(file);
        if (file === INDEX || nonTextProbed < MAX_NON_TEXT_PROBES) {
          const ok = isShowable(head, item, readText);
          showable.set(file, ok);
          if (ok) showableFound++;
          else nonTextProbed++;
        }
        if (Number.isFinite(limit) && showableFound >= limit) break;
      }
    }
    if (remaining.size === 0 || (Number.isFinite(limit) && showableFound >= limit)) break;
    if (!prev || (before && prev.id === before.id)) break;
    curr = prev;
    currFiles = prevFiles;
  }
  const rankIndex = (file: string) => (file === INDEX ? 0 : 1);
  const at = (map: Map<string, number>, file: string) => map.get(file) ?? Infinity;
  const byStep = (a: (typeof ordered)[number], b: (typeof ordered)[number]) =>
    at(contentStep, a.file) - at(contentStep, b.file) ||
    at(hashStep, a.file) - at(hashStep, b.file) ||
    rankIndex(a.file) - rankIndex(b.file) ||
    (a.file < b.file ? -1 : 1);
  const foundText: typeof ordered = [];
  const unreached: typeof ordered = [];
  const foundOther: typeof ordered = [];
  for (const item of ordered) {
    const { file } = item;
    if (!contentStep.has(file) && !hashStep.has(file)) unreached.push(item);
    else if (showable.get(file) === true || !contentStep.has(file)) foundText.push(item);
    else foundOther.push(item);
  }
  foundText.sort(byStep);
  foundOther.sort(byStep);
  return [...foundText, ...unreached, ...foundOther];
}

function bodyChanged(
  readText: (entry: FileEntry) => TextResult,
  a: FileEntry,
  b: FileEntry,
): boolean {
  const [old, now] = [bodyOf(readText, b), bodyOf(readText, a)];
  return old === null || now === null || old !== now;
}

function bodyOf(readText: (entry: FileEntry) => TextResult, entry: FileEntry): string | null {
  const content = readText(entry);
  if ("why" in content) return null;
  const { text } = content;
  if (!text.startsWith("---\n") && !text.startsWith("---\r\n")) return text;
  const match = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(text);
  return match ? text.slice(match[0].length) : text;
}

function compareFiles(
  store: Store,
  before: Revision | null,
  head: Revision,
  title: string,
  limits: Limits,
): Pick<ResourceChange, "files" | "moreFiles" | "shortened"> {
  const left = { ...limits };
  const textCache = new Map<string, TextResult>();
  const all = orderFiles(
    store,
    before,
    head,
    changesBetween(before, head),
    limits.files,
    textCache,
  );
  const shown: FileChange[] = [];
  const unshown: FileChange[] = [];
  let nonTextProbed = 0;
  let isShortened = all.length > limits.files;
  for (const { file: path, from, before, after: now, change: kind } of all) {
    if (shown.length >= limits.files) break;
    if (Number.isFinite(limits.files) && nonTextProbed >= MAX_NON_TEXT_PROBES && path !== INDEX) {
      continue;
    }
    const old = before ?? commonVersion(head, path);
    const entry = (now ?? old) as FileEntry;
    const change = kind === "moved" || kind === "added" ? "new" : kind;
    const file: FileChange = { path, change, ...(from && { from }), size: entry.size };
    if (from) {
      shown.push(file);
      continue;
    }
    const [was, is] = [readLines(store, old, textCache), readLines(store, now, textCache)];
    const reason = [was, is].find((text) => typeof text === "string");
    if (reason) {
      file.reason = reason as FileChange["reason"];
      nonTextProbed++;
      if (unshown.length < limits.files) unshown.push(file);
      continue;
    }
    shown.push(file);
    const isNew = change === "new" && !old;
    const text = is as string[];
    const shownText = isNew && path === INDEX ? withoutTitle(text, title) : text;
    const places = placesOf(was as string[], shownText);
    file.added = places.reduce((sum, { added }) => sum + added.length, 0);
    file.removed = places.reduce((sum, { removed }) => sum + removed.length, 0);
    const budget = isNew ? Math.min(left.heads, left.head) : left.edits;
    file.places = shorten(
      isNew ? textFirst(shownText, endOfFields(text), places, budget) : places,
      budget,
      limits.width,
    );
    const lines = file.places.reduce((sum, p) => sum + p.removed.length + p.added.length, 0);
    if (isNew) left.heads -= lines;
    else left.edits -= lines;
    const wanted = places.flatMap((p) => [...p.removed, ...p.added]);
    isShortened ||= lines < wanted.length || wanted.some((line) => line.length > limits.width);
  }
  const files = [...shown, ...unshown].slice(0, limits.files);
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
  textCache?: Map<string, TextResult>,
): string[] | NonNullable<FileChange["reason"]> {
  if (!entry) return [];
  const content = textCache?.get(entry.hash) ?? textOf(store.blobs, entry);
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
