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
import { diffIndices } from "node-diff3";
import { isPulled, isText, MAX_TEXT } from "./merge.ts";
import type { FileEntry, Revision } from "./model.ts";
import { CONFLICTS, INDEX, isResourcePath, isWithin, pathOf } from "./names.ts";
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

/** What an answer compares with, and from where on it reports. */
interface Start {
  /** The state after this move is the one from before. */
  base: number;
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

/** Two devices can have the same version at the same position, and still differ after it. */
const codeOf = ({ device }: Store, revision = "") =>
  createHash("sha256").update(`${device.id} ${revision}`).digest("hex").slice(0, 6);
const MARK =
  /^(?<slug>[^/]+)-(?<base>\d+)-(?<code>[0-9a-f]{6})(?:\+(?<after>\d+))?(?:\/(?<of>.+))?$/;
/** For whoever only needs a mark to begin with. */
const NOW = "now";
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Compares what is here now with what was here before. `nameOf` gives the name of a device by its ID. */
export function changesSince(
  store: Store,
  { since, prefix: given }: ChangesRequest,
  nameOf: (device: string) => string | null,
): ResourceChanges {
  const prefix = given ? pathOf(given) : "";
  const start = startOf(store, since ?? yesterday(), prefix);
  const isAlone = isResourcePath(prefix) && store.row(prefix) !== undefined;
  const limits = isAlone ? ALONE : AMONG_MANY;
  const rows = store.db.all<ResourceRow & { last: number; time: number }>(
    `SELECT r.*, m.last, t.time
     FROM (SELECT path, max(position) AS last FROM moves WHERE position > ? GROUP BY path) m
       JOIN resources r ON r.path = m.path JOIN moves t ON t.position = m.last
     WHERE m.last > ? AND r.kind != 'system' ${prefix && `AND ${BELOW}`} ORDER BY m.last`,
    start.base,
    start.after,
    ...(prefix ? [prefix, prefix, prefix, prefix] : []),
  );
  const changes: ResourceChange[] = [];
  const collected = new Map<string, CollectedChanges>();
  let same = 0;
  let size = 0;
  let end = start.after;
  let more = 0;
  for (const [i, row] of rows.entries()) {
    const head = store.revision(row.head) as Revision;
    const { change, before } = compare(store, row, head, start.base);
    if (!change) same++;
    else if (isPulled(head) && !prefix) count(collected, row, head, change);
    else {
      if (changes.length > 0 && (changes.length >= MAX_CHANGES || size >= MAX_TEXTS)) {
        more = rows.length - i;
        break;
      }
      const isListed = isAlone || (change !== "deleted" && !isPulled(head));
      const entry: ResourceChange = {
        ...store.summary(row),
        change,
        time: row.time,
        by: authorsOf(store, row.path, start.base, nameOf),
        ...(isPulled(head) && head.origin && { origin: originOf(head) }),
        ...(before.revision && { before: before.revision.id }),
        ...(!isListed
          ? { shortened: true }
          : before.isGone
            ? {}
            : compareFiles(store, before.revision, head, limits)),
      };
      changes.push(entry);
      size += ENTRY + sizeOf(entry);
    }
    end = row.last;
  }
  const last = store.lastMove();
  const notedFrom = store.movesNotedFrom(start.base);
  return {
    changes,
    collected: [...collected.values()],
    same,
    more,
    mark: markAt(store, more > 0 ? { ...start, after: end } : { base: last, after: 0 }, prefix),
    since: markAt(store, { ...start, after: 0 }, prefix),
    ...(notedFrom !== undefined && { notedFrom }),
  };
}

// Marks

function yesterday(): string {
  const day = new Date();
  day.setDate(day.getDate() - 1);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())}`;
}

const moveAt = (store: Store, position: number) =>
  store.db.get<Move>("SELECT * FROM moves WHERE position = ?", position);

/**
 * The name of the device is for people. The code belongs to what happened at this position, so a mark from elsewhere,
 * or from a store that was replaced by a backup, is not taken for one of ours.
 */
function markAt(store: Store, { base, after }: Start, prefix: string): string {
  const code = codeOf(store, moveAt(store, base)?.revision);
  return `${store.device.slug}-${base}-${code}${after ? `+${after}` : ""}${prefix && `/${prefix}`}`;
}

function startOf(store: Store, since: string, prefix: string): Start {
  if (since === NOW) return { base: store.lastMove(), after: 0 };
  const mark = MARK.exec(since)?.groups;
  if (!mark) return { base: beforeDay(store, since), after: 0 };
  const { slug, code, of } = mark;
  const base = Number(mark.base);
  const after = Number(mark.after ?? 0);
  const isOwnName = slug === store.device.slug;
  const instead = `Give a day instead, such as ${yesterday()}`;
  const move = moveAt(store, base);
  const last = store.lastMove();
  // The move can be forgotten since then, like the version that it was about.
  const isOurs = move ? codeOf(store, move.revision) === code : isOwnName && base <= last;
  if (!isOurs || after > last) {
    throw new Error(
      isOwnName
        ? `The mark ${since} does not fit what this device has noted, as after a backup was restored. ${instead}`
        : `The mark ${since} is from the device "${slug}". It counts only there, because each device receives changes in an order of its own. ${instead}`,
    );
  }
  const bare = prefix.split("/").slice(1).join("/");
  if (of && !isWithin(prefix, of) && !isWithin(bare, of)) {
    throw new Error(
      `The mark ${since} only knows what was said about ${of}. Ask for that again, or give a day, such as ${yesterday()}`,
    );
  }
  return { base, after };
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
  // The clock may have been wrong for a while. The first move of the day then finds more rather than less.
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

/** How a resource differs from what it was after the move `base`. Without `change`, it does not. */
function compare(
  store: Store,
  { path, deleted, head }: ResourceRow,
  now: Revision,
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
  const isSame = was.revision === head || (revision && isAlike(revision, now));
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
  base: number,
  nameOf: (device: string) => string | null,
): ChangeAuthor[] {
  type Version = Pick<Revision, "id" | "parent" | "merged" | "device" | "actor">;
  const columns = ["id", "parent", "merged", "device", "actor"]
    .map((name) => `json_extract(v.data, '$.${name}') AS ${name}`)
    .join(", ");
  const versions = store.db.all<Version>(
    `SELECT ${columns} FROM moves m JOIN revisions v ON v.id = m.revision
     WHERE m.path = ? AND m.position > ? ORDER BY m.position`,
    path,
    base,
  );
  const authors = new Map<string, ChangeAuthor>();
  const add = ({ device, actor }: Version) =>
    authors.set(JSON.stringify([device, actor]), { actor, device: nameOf(device) });
  for (const version of versions) {
    // Nobody wrote a version that this device merged. Of its two sides, one or both were never current here.
    if (!version.merged || version.device !== store.device.id) add(version);
    else {
      for (const id of [version.parent, version.merged]) {
        const isCurrent = "SELECT 1 FROM moves WHERE path = ? AND revision = ?";
        const side = id && !store.db.get(isCurrent, path, id) ? store.revision(id) : null;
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
  { type, title, deleted }: ResourceRow,
  head: Revision,
  change: ChangeKind,
): void {
  const origin = originOf(head);
  const key = JSON.stringify([origin, type.split("/")[0]]);
  const group = all.get(key) ?? {
    origin,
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
    const text = isNew && path === INDEX ? beginningOf(is as string[]) : 0;
    const places = placesOf(was as string[], is as string[], text);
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

/** Blank lines tell a reader nothing. `from` is the first line of the present text that counts. */
function placesOf(old: string[], now: string[], from = 0): TextChange[] {
  const hasText = (line: string) => line.trim() !== "";
  return diffIndices(old, now.slice(from)).flatMap(
    ({ buffer1Content, buffer2, buffer2Content }) => {
      const [removed, added] = [buffer1Content.filter(hasText), buffer2Content.filter(hasText)];
      if (removed.length + added.length === 0) return [];
      const blank = Math.max(0, buffer2Content.findIndex(hasText));
      return [{ line: from + buffer2[0] + blank + 1, removed, added }];
    },
  );
}

/** A new resource begins with its fields and its title. The title is known, and the text says more than both. */
function beginningOf(lines: string[]): number {
  const end = lines[0] === "---" ? lines.indexOf("---", 1) + 1 : 0;
  const title = lines.findIndex((line, i) => i >= end && line.trim() !== "");
  return lines[title]?.startsWith("# ") ? title + 1 : end;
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
