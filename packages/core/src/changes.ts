import { createHash } from "node:crypto";
import type {
  ChangeAuthor,
  ChangeKind,
  ChangesRequest,
  CollectedChanges,
  FileChange,
  ResourceChange,
  ResourceChanges,
  TextChange,
} from "@sowuu/sdk";
import { differences } from "./lines.ts";
import { isPulled, isText, MAX_TEXT } from "./merge.ts";
import type { FileEntry, Revision } from "./model.ts";
import { CONFLICTS, INDEX, isResourcePath, isWithin, pathOf, uriOf } from "./names.ts";
import { BELOW, filesOf } from "./store.ts";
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
  /** What last changed until here was in an earlier part of the same answer. */
  after: number;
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
  /^(?<slug>[^/]+)-(?<base>\d+)-(?<code>[0-9a-f]{6})(?:\+(?<after>\d+)-(?<upto>\d+))?(?:\/(?<of>.+))?$/;
/** For whoever only needs a mark to begin with. */
const NOW = "now";
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Compares what is here now with what was here before. `nameOf` gives the name of a device by its ID. */
export function changesSince(
  store: Store,
  { since = yesterday(), prefix: given }: ChangesRequest,
  nameOf: (device: string) => string | null,
): ResourceChanges {
  const prefix = given ? pathOf(given) : "";
  const span = spanOf(store, since, prefix);
  const isAlone = isResourcePath(prefix) && store.row(prefix) !== undefined;
  const limits = isAlone ? ALONE : AMONG_MANY;
  const rows = store.db.all<Move & Pick<ResourceRow, "type" | "title" | "head">>(
    `SELECT m.*, r.type, r.title, r.head
     FROM (SELECT max(position) AS last FROM moves WHERE position > ? AND position <= ? GROUP BY path)
       JOIN moves m ON m.position = last JOIN resources r ON r.path = m.path
     WHERE last > ? AND r.kind != 'system' ${prefix && `AND ${BELOW}`} ORDER BY last`,
    span.base,
    span.upto,
    span.after,
    ...below(prefix),
  );
  const changes: ResourceChange[] = [];
  const collected = new Map<string, CollectedChanges>();
  let same = 0;
  let size = 0;
  let after = span.after;
  let more = 0;
  for (const [i, row] of rows.entries()) {
    const { path, revision, type } = row;
    const now = store.revision(revision);
    const { change, before } = compare(store, row, now, span.base);
    if (!change) {
      same++;
      after = row.position;
      continue;
    }
    const title = row.head === revision ? row.title : store.titleAt(path, row.position, now);
    if (now && isPulled(now) && !prefix) count(collected, type, title, now, change);
    else {
      if (changes.length > 0 && (changes.length >= MAX_CHANGES || size >= MAX_TEXTS)) {
        more = rows.length - i;
        break;
      }
      const entry: ResourceChange = {
        uri: uriOf(path),
        dir: store.placeOf(path),
        type,
        title,
        revision,
        ...(now?.conflicts.length && { conflicted: true }),
        ...(now?.origin?.goneUpstream && { gone: true }),
        change,
        time: row.time,
        by: authorsOf(store, path, span, nameOf),
        ...(now?.origin && isPulled(now) && { origin: originOf(now) }),
        ...(before.revision && { before: before.revision.id }),
        ...(!now || before.isGone
          ? {}
          : !isAlone && (change === "deleted" || isPulled(now))
            ? { shortened: true }
            : compareFiles(store, before.revision, now, title, limits)),
      };
      changes.push(entry);
      size += ENTRY + sizeOf(entry);
    }
    after = row.position;
  }
  const { base, upto } = span;
  const notedFrom = store.movesNotedFrom(
    base,
    DAY.test(since) ? Date.parse(`${since}T00:00`) : undefined,
  );
  return {
    changes,
    collected: [...collected.values()],
    same,
    more,
    since: markAt(store, { base, upto, after: 0 }, prefix),
    mark: markAt(store, more > 0 ? { base, upto, after } : stateAt(upto), prefix),
    ...(notedFrom !== undefined && { notedFrom }),
  };
}

const below = (prefix: string) => (prefix ? [prefix, prefix, prefix, prefix] : []);

// Marks

function yesterday(): string {
  const day = new Date();
  day.setDate(day.getDate() - 1);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())}`;
}

/** Nothing came after it yet. */
const stateAt = (position: number): Span => ({ base: position, upto: position, after: 0 });

/** The name of the device is for people. The code says whether the mark is from here, and from this history. */
function markAt(store: Store, span: Span, prefix: string): string {
  const { base, after, upto } = span;
  const rest = base !== upto ? `+${after}-${upto}` : "";
  return `${store.device.slug}-${base}-${codeOf(store, span, prefix, true)}${rest}${prefix && `/${prefix}`}`;
}

/** Two devices can have noted the same, and still differ after it. */
function codeOf(store: Store, { base, after, upto }: Span, prefix: string, issue: boolean) {
  const name = store.historyAt(upto, issue ? base : undefined);
  return (
    name &&
    createHash("sha256")
      .update([store.device.id, name, base, after, upto, prefix].join(" "))
      .digest("hex")
      .slice(0, 6)
  );
}

function spanOf(store: Store, since: string, prefix: string): Span {
  const last = store.lastMove();
  if (since === NOW) return stateAt(last);
  const mark = MARK.exec(since)?.groups;
  if (!mark) return { base: beforeDay(store, since), upto: last, after: 0 };
  const { slug, code, of } = mark;
  const base = Number(mark.base);
  const isPart = mark.after !== undefined;
  const span = isPart
    ? { base, upto: Number(mark.upto), after: Number(mark.after) }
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
  return isPart ? span : { ...span, upto: last };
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
): { change?: ChangeKind; before: Before } {
  const find = (condition: string) =>
    store.db.get<Move>(
      `SELECT * FROM moves WHERE path = ? AND position <= ? ${condition} ORDER BY position DESC LIMIT 1`,
      path,
      base,
    );
  const was = find("");
  const live = was?.deleted ? find("AND deleted = 0") : was;
  const revision = live ? store.revision(live.revision) : null;
  const before = { revision, isGone: live !== undefined && !revision };
  const wasHere = was !== undefined && !was.deleted;
  if (deleted) return wasHere ? { change: "deleted", before } : { before };
  if (!was) return { change: "new", before };
  if (!wasHere) return { change: "back", before };
  const isSame = was.revision === head || (revision && now && isAlike(revision, now));
  return isSame ? { before } : { change: "changed", before };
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

function count(
  all: Map<string, CollectedChanges>,
  type: string,
  title: string,
  head: Revision,
  change: ChangeKind,
): void {
  const { actor, deleted } = head;
  const origin = originOf(head);
  const key = JSON.stringify([origin, actor, type.split("/")[0]]);
  const group = all.get(key) ?? {
    origin,
    ...(actor && { actor }),
    type,
    new: 0,
    changed: 0,
    deleted: 0,
    back: 0,
    titles: [],
  };
  all.set(key, group);
  group[change]++;
  const [parts, others] = [group.type.split("/"), type.split("/")];
  const differs = parts.findIndex((part, i) => part !== others[i]);
  if (differs >= 0) group.type = parts.slice(0, differs).join("/");
  if (!deleted) group.titles = [clip(title, 0, 100), ...group.titles].slice(0, TITLES);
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

function compareFiles(
  store: Store,
  before: Revision | null,
  head: Revision,
  title: string,
  limits: Limits,
): Pick<ResourceChange, "files" | "moreFiles" | "shortened"> {
  const left = { ...limits };
  const all = pairs(before, head);
  const files: FileChange[] = [];
  let isShortened = all.length > limits.files;
  for (const { path, from, old, now } of all.slice(0, limits.files)) {
    const entry = (now ?? old) as FileEntry;
    const change = !now ? "deleted" : old && !isCopy(path) ? "changed" : "new";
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
    const places = placesOf(
      was as string[],
      isNew && path === INDEX ? withoutTitle(text, title) : text,
    );
    file.added = places.reduce((sum, { added }) => sum + added.length, 0);
    file.removed = places.reduce((sum, { removed }) => sum + removed.length, 0);
    const budget = isNew ? Math.min(left.heads, left.head) : left.edits;
    file.places = shorten(places, budget, limits.width);
    const lines = file.places.reduce((sum, p) => sum + p.removed.length + p.added.length, 0);
    if (isNew) left.heads -= lines;
    else left.edits -= lines;
    const wanted = places.flatMap((p) => [...p.removed, ...p.added]);
    isShortened ||= lines < wanted.length || wanted.some((line) => line.length > limits.width);
  }
  const moreFiles = all.length - files.length;
  return { files, ...(moreFiles > 0 && { moreFiles }), ...(isShortened && { shortened: true }) };
}

interface Pair {
  path: string;
  from?: string;
  old?: FileEntry;
  now?: FileEntry;
}

const isCopy = (path: string) => isWithin(path, CONFLICTS);

/** Files that differ, the text of the resource first. */
function pairs(before: Revision | null, head: Revision): Pair[] {
  const old = new Map(filesOf(before));
  const now = new Map(head.deleted ? [] : filesOf(head));
  const gone = new Map(
    [...old].flatMap(([path, { hash }]) => (now.has(path) || isCopy(path) ? [] : [[hash, path]])),
  );
  const found: Pair[] = [];
  for (const [path, entry] of now) {
    const was = old.get(path);
    if (was?.hash === entry.hash) continue;
    const from = was || isCopy(path) ? undefined : gone.get(entry.hash);
    if (from) {
      gone.delete(entry.hash);
      old.delete(from);
    }
    found.push({ path, from, old: was ?? commonVersion(head, path), now: entry });
  }
  for (const [path, entry] of old) if (!now.has(path)) found.push({ path, old: entry });
  const rank = ({ path }: Pair) => (path === INDEX ? "" : path);
  return found.sort((a, b) => (rank(a) < rank(b) ? -1 : 1));
}

/** What both versions of a conflict came from. Against it, the copy shows only what the other side wrote. */
function commonVersion({ conflicts }: Revision, path: string): FileEntry | undefined {
  if (!isCopy(path)) return undefined;
  const [, name, ...rest] = path.split("/");
  const copy = conflicts.find(({ id, device }) => `${device}-${id.slice(0, 6)}` === name);
  return copy?.base.find((file) => file.path === rest.join("/"));
}

/** The lines of a text, or why there are none to compare. */
function readLines(
  store: Store,
  entry: FileEntry | undefined,
): string[] | NonNullable<FileChange["reason"]> {
  if (!entry) return [];
  if (entry.size > MAX_TEXT) return "large";
  const content = store.blobs.read(entry);
  if (!content) return "missing";
  if (!isText(content)) return "binary";
  const lines = content.toString("utf8").split(/\r?\n/);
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

/** The title of a new resource is known already. Its other fields and its text are not. */
function withoutTitle(lines: string[], title: string): string[] {
  const end = lines[0] === "---" ? lines.indexOf("---", 1) : -1;
  const heading = lines.findIndex((line, i) => i > end && line.trim() !== "");
  const isKnown = (line: string, i: number) =>
    i <= end
      ? i === 0 || i === end || /^title: *(["']?)(.*)\1 *$/.exec(line)?.[2] === title
      : i === heading && /^# +(.*?) *$/.exec(line)?.[1] === title;
  return lines.map((line, i) => (isKnown(line, i) ? "" : line));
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
