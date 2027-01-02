import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type {
  ExtractedPage,
  ExtractionResult,
  FileContent,
  Json,
  Resource,
  ResourceSummary,
  Said,
  TypeDate,
  Values,
} from "@sowuu/sdk";
import { Blobs, sha256 } from "./blobs.ts";
import { parseDate } from "@sowuu/ui/dates";
import confusables from "unicode-confusables/data/confusables.json" with { type: "json" };
import { dateText, inOrder, localDate, localDay } from "./dates.ts";
import { Db } from "./db.ts";
import { linksIn, parse, titleOf } from "./document.ts";
import { linkPath, URI_PREFIX } from "./names.ts";
import { History } from "./history.ts";
import { mergeRevisions, remainingCopy, sortFiles } from "./merge.ts";
import type { Reason } from "./messages.ts";
import {
  GONE,
  isDiskFull,
  NOTICES,
  notSaved,
  ONLY_MIRRORS,
  PROBLEMS,
  REASONS,
} from "./messages.ts";
import type { ConflictCopy, FileEntry, Kind, Origin, Revision, Snapshot } from "./model.ts";
import {
  allFiles,
  chunksOf,
  deletionOf,
  isHeld,
  isSaidOnly,
  isWanted,
  matchingFile,
  originSchema,
  sameSnapshot,
  unknownFields,
  wasDeletedAs,
  sameFiles,
} from "./model.ts";
import {
  addressKey,
  addressProblem,
  encodePath,
  legacy,
  nameProblem,
  CONFLICTS,
  contentNameProblem,
  fileNameProblem,
  fold,
  INDEX,
  isIgnored,
  isResourcePath,
  isSystemPath,
  isWithin,
  LIST,
  NameSet,
  pathOf,
  randomId,
  SAID,
  SKILLS,
  spell,
  spellingOf,
  typeOf,
  uriOf,
} from "./names.ts";
import { hashReadme, isReleasedReadme, README } from "./readme.ts";
import { readSaid } from "./said.ts";
import {
  excerpts,
  fieldWith,
  fileNamesOf,
  foldSearch,
  hasForms,
  hasNumber,
  indexableFields,
  indexedText,
  isCjkBigram,
  MAX_FILES_OF_ONE,
  MAX_INDEXED,
  numberParts,
  pickWordForms,
  previews,
  searchTerms,
  sharedLimit,
  withCjkBigrams,
  wordFormRange,
} from "./search.ts";
import type { Extraction, FileMatch, Omission } from "./search.ts";

/** For warnings only. Visually similar names still have different addresses. */
function appearance(name: string): string {
  const map: Record<string, string> = confusables;
  return Array.from(name.normalize("NFD"))
    .map((c) => map[c] ?? c)
    .join("")
    .replace(/\p{Default_Ignorable_Code_Point}/gu, "");
}

export interface Device {
  id: string;
  name: string;
  slug: string;
}

/** What this device keeps on disk. Other devices are not affected by these choices. */
export interface DiskPolicy {
  /** `mirror`: local edits are saved aside and the synced version is restored. */
  mirror?: boolean;
  /** Path prefixes that stay off this device's disk. */
  exclude?: string[];
  /** Attachments above this many bytes are listed but not downloaded. */
  maxFileSize?: number;
}

export interface StoreOptions {
  /** Another process may be changing it at the same time. */
  reader?: Db;
  /** The directory agents and people work in. */
  root: string;
  /** Sowuu's own data: history, database, settings. */
  home: string;
  device: Device;
  policy?: DiskPolicy;
  /** Whether new directories at this path are reserved for an extension. */
  isReserved?: (path: string) => boolean;
  /** The skill that says how to work with the resources in a directory, by its ID. */
  skillFor?: (path: string) => string | undefined;
  /** The date that matters for the resources below a prefix, if their type names one. */
  dateFor?: (prefix: string) => TypeDate | undefined;
}

/** What Sowuu has put into the directory of one skill. */
export interface WrittenSkill {
  /** Paths of the resources that it is about, without the space. */
  owns: string[];
  /** Hash of each file. */
  files: Record<string, string>;
}

export interface ResourceRow {
  path: string;
  kind: Kind;
  deleted: number;
  head: string;
  server: string | null;
  disk: string | null;
  writing: string | null;
  inflight: string | null;
  skipped: string;
  type: string;
  title: string;
  meta: string;
  conflicts: number;
  gone: number;
  wanted: Wanted;
  updated: number;
}

/** Something that the user deleted and that does not come back by itself. */
export interface DeletedResource {
  uri: string;
  type: string;
  title: string;
  time: number;
  actor: string | null;
  /** The last version whose content is still on this device. */
  revision: string | null;
  /** It came from a source, which may still have it. */
  collected: boolean;
}

/** Which resources a list, a search or a selection is about. */
export interface Filter {
  authored?: boolean;
  /** Whether to include items that are gone at their source. Defaults to `true`. */
  includeGone?: boolean;
  /** A type, or an address and all below it. */
  prefix?: string;
  /** Every word has to be in the title, text or fields. */
  query?: string;
  between?: [from: number, to: number];
  /** Values of fields in the frontmatter. An empty one finds resources without the field. */
  where?: Record<string, string>;
  /** Each of these fields has exactly one of these values. One that is not set counts as `null`. */
  among?: Record<string, readonly Json[]>;
}

export interface SearchResult extends ResourceSummary {
  /** The first of the matches. */
  snippet: string;
  matches: FileMatch[];
  /** How many more files have some of the words. */
  moreMatches?: number;
  /** True when matched only through similar word forms rather than the exact words. */
  similar?: boolean;
}

export interface FieldValue {
  value: string;
  count: number;
  /** The time of the latest resource with this value. */
  latest: number;
  /** Its `date`, if that names only a month or a year. A time would pretend to know the day. */
  latestDate?: string;
}

/** What a source brought in and is still there. */
export interface CollectedItem {
  path: string;
  extension: string;
  source: string;
  bytes: number;
  gone: boolean;
}

export interface Notice {
  id: number;
  time: number;
  path: string | null;
  kind: string;
  message: string;
}

export interface Paused {
  reason: "root-missing" | "many-deletions";
  count: number;
  sample: string[];
  /** Titles matching `sample`, so the app can name a page without showing a raw address. */
  titles?: string[];
  /** How many of `count` had their main page emptied to 0 bytes rather than removed. */
  emptied?: number;
}

type Files = Record<string, FileContent | FileEntry>;

export interface WriteOptions {
  kind?: Kind;
  actor?: string | null;
  origin?: Origin;
}

export interface Problem {
  /** A resource, or one file of it. */
  path: string;
  message: string;
}

/** The files of a resource directory, by path in the resource. */
interface OnDisk {
  files: Map<string, FileEntry>;
  /** What is there but cannot be saved. It is never taken for deleted. */
  unusable: Map<string, Reason>;
  /** Places in the directory that belong to other resources. */
  inner: Set<string>;
}

/** What can be on the disk in the place of one file, the oldest first. Null stands for nothing. */
type Shown = (FileEntry | null)[];

interface ScanOptions {
  confirmDeletions?: boolean;
  signal?: AbortSignal;
}

/** Where a problem was noticed. Each place reports again as long as the problem lasts. */
type Noticed = "looks" | "scan" | "list" | "sync";

const MARKER = ".sowuu";
const README_FILE = "README.md";
const README_HASH = "readmeHash";
/** Files in the root of the context directory that tell agents about it. They stay on this device. */
const GUIDES = new Set([README_FILE, "AGENTS.md", "CLAUDE.md"]);
export const ASIDE = "saved-edits";
const COMPACT = "compact";
const GENERATED = "<!-- Generated by Sowuu.";
const isGenerated = (file: string) => fs.readFileSync(file, "utf8").startsWith(GENERATED);
/** Until where `moves` was filled from the history, and when. */
const NOTED = "movesNoted";
/** Fewer disappearances than this are ordinary deletions. */
const MASS_DELETE_MIN = 10;
const EMPTY_HASH = sha256(Buffer.alloc(0));
/** How many versions to look back for a file that was deleted here. */
const RETURNS = 20;
/** More files than this with the same notice are one event, named by their directory. */
const FEW = 3;

/**
 * Resources, their history, and the files that agents see.
 *
 * Work on one resource is synchronous, so nothing in this process can interleave with it. Before a
 * resource's head moves, `#absorb` first records what is on disk. `#write` then brings the disk to the
 * head. It replaces or deletes only files whose content is in the history, so an edit that other
 * programs make at any moment is merged or kept aside, but never lost.
 */
export class Store {
  readonly db: Db;
  readonly blobs: Blobs;
  /** Which files each version changed. `complete` has to come before anything else. */
  readonly versions: History;
  readonly root: string;
  readonly home: string;
  readonly device: Device;
  readonly events = new EventEmitter<{
    /** Local edits, before changes to the same path are batched together. */
    commit: [revision: Revision, restoredFrom?: string];
    change: [paths: string[]];
    notice: [Notice];
    problems: [];
    reset: [space: string];
  }>();
  /** Resources with files that could not be read or written just now. The watcher tries them again. */
  readonly unfinished = new Set<string>();
  policy: DiskPolicy;
  readonly #isReserved: (path: string) => boolean;
  readonly #skillFor: (path: string) => string | undefined;
  readonly #dateFor: (prefix: string) => TypeDate | undefined;
  readonly #problems: Record<Noticed, Map<string, Problem[]>> = {
    looks: new Map(),
    scan: new Map(),
    list: new Map(),
    sync: new Map(),
  };
  #indexing = false;
  #scans = 0;
  #changed = new Set<string>();
  /** Resources deleted since the database was made smaller, or since the start. */
  #removed = 0;
  #flush: NodeJS.Timeout | undefined;
  #flushing: NodeJS.Timeout | undefined;

  constructor(options: StoreOptions) {
    this.root = options.root;
    this.home = options.home;
    this.device = options.device;
    this.policy = options.policy ?? {};
    this.#isReserved = options.isReserved ?? (() => false);
    this.#skillFor = options.skillFor ?? (() => undefined);
    this.#dateFor = options.dateFor ?? (() => undefined);
    if (!options.reader) fs.mkdirSync(this.home, { recursive: true, mode: 0o700 });
    this.db = options.reader ?? new Db(join(this.home, "state.db"));
    this.versions = new History(this.db);
    const fns: Record<string, (...args: never[]) => number | string> = {
      in_fields: (m: string, w: string) =>
        Number(fieldWith(JSON.parse(m) as Values, w) !== undefined),
      in_fields_num: (m: string, w: string) =>
        Number(fieldWith(JSON.parse(m) as Values, w, false, true) !== undefined),
      fold_search: (s: unknown) => (typeof s === "string" ? foldSearch(s) : ""),
      has_file: (p: string | null, o: string | null, q: string) =>
        Number(foldSearch(fileNamesOf(p, o)).includes(q)),
      has_number: (s: unknown, q: string) => (typeof s === "string" ? Number(hasNumber(s, q)) : 0),
    };
    for (const [name, fn] of Object.entries(fns))
      this.db.sql.function(name, { deterministic: true }, fn as () => number | string);
    // Not deterministic: follows the current time zone when it changes.
    this.db.sql.function("date_ms", (value) =>
      typeof value === "string" ? (parseDate(value)?.start ?? null) : null,
    );
    if (options.reader) {
      this.blobs = new Blobs(join(this.home, "blobs"), null);
      return;
    }
    this.blobs = new Blobs(join(this.home, "blobs"), (hash) => {
      this.db.run("INSERT OR IGNORE INTO unflushed VALUES (?)", hash);
      this.#flushContent();
    });
    // After a power failure, a piece can have its name and size but not its content. Reading it
    // removes it then, and the next scan stores the file again.
    const unflushed = this.db.all<{ hash: string }>("SELECT hash FROM unflushed");
    for (const { hash } of unflushed) this.blobs.get(hash);
    if (unflushed.length > 0) this.#flushContent();
    if (this.db.kv("root") !== this.root) this.#adoptRoot();
    this.#refreshReadme();
    this.#indexOthers();
    if (!this.db.kv("recordsShown")) this.#recordShown();
    if (!this.db.kv(NOTED)) this.#noteMoves();
    this.nameMove();
  }

  /**
   * Until 0.9.1, nothing noted when a change arrived here. The history has the order. A change from another device
   * came after what this one had made until then, so it gets at least that time.
   */
  #noteMoves(): void {
    const now = Date.now();
    this.db.transaction(() => {
      this.db.run("DELETE FROM moves");
      this.db.run("DELETE FROM marks");
      this.db.run(
        `WITH known AS (
           SELECT v.rowid AS n, v.path, v.id, json_extract(v.data, '$.deleted') AS deleted,
             json_extract(v.data, '$.time') AS time, json_extract(v.data, '$.parent') AS parent,
             json_extract(v.data, '$.device') = ? AS here, r.kind,
             row_number() OVER each AS nth, lead(v.data) OVER each AS next
           FROM revisions v JOIN resources r ON r.path = v.path WHERE r.kind != 'system'
           WINDOW each AS (PARTITION BY v.path ORDER BY v.rowid)
         ), timed AS (
           SELECT *, max(iif(here AND time <= ?, time, 0)) OVER (ORDER BY n ROWS UNBOUNDED PRECEDING) AS past
           FROM known
         )
         INSERT INTO moves (path, revision, deleted, time)
         SELECT path, id, deleted, time FROM (
           -- Older versions of what sources bring in are not kept, but there was one.
           SELECT 0 AS n, path, parent AS id, 0 AS deleted, 0 AS time FROM known
           WHERE kind IN ('synced', 'derived') AND parent IS NOT NULL AND nth = 1
           UNION ALL
           SELECT n, path, id, deleted, CAST(iif(time > ?, past, max(time, past)) AS INTEGER) FROM timed
           -- This device merged it as soon as it arrived, so it was never the current version here.
           WHERE next IS NULL OR json_extract(next, '$.merged') IS NULL OR json_extract(next, '$.device') != ?
             OR json_extract(next, '$.parent') != id
         ) ORDER BY n`,
        this.device.id,
        now,
        now,
        this.device.id,
      );
      // After a change was taken back, the current version is not the last one in the history.
      this.db.run(
        `INSERT INTO moves (path, revision, deleted, time)
         SELECT path, head, deleted, ? FROM resources r WHERE kind != 'system' AND head IS NOT
           (SELECT revision FROM moves m WHERE m.path = r.path ORDER BY position DESC LIMIT 1)`,
        now,
      );
      this.db.setKv(NOTED, { position: this.lastMove(), time: now });
    });
  }

  /** The position of the latest change here. Whoever cannot name one takes the latest that has a name. */
  lastMove(): number {
    const table = this.db.readOnly ? "marks WHERE base = 0" : "moves";
    return this.db.get<{ last: number }>(`SELECT ifnull(max(position), 0) AS last FROM ${table}`)!
      .last;
  }

  /** Look up a mark, or, with a base, issue one for this part of the history. */
  historyAt(position: number, base?: number): string | undefined {
    const known = this.db.get<{ name: string; base: number }>(
      "SELECT name, base FROM marks WHERE position = ?",
      position,
    );
    const isEnough = base === undefined || this.db.readOnly;
    if (isEnough || (known && known.base <= base)) return known?.name;
    const name = known?.name ?? randomId(12);
    this.db.run("INSERT OR REPLACE INTO marks VALUES (?, ?, ?)", position, name, base);
    return name;
  }

  /** A reader cannot record where its answer began. Keep later pages possible from any start. */
  nameMove(): void {
    this.historyAt(this.lastMove(), 0);
  }

  /** When a resource arrived (first) or last really changed (latest) on this device, from `moves`. */
  movedAt(path: string, latest: boolean): number | null {
    return (
      this.db.get<{ time: number }>(
        `SELECT time FROM moves WHERE path = ? ORDER BY position ${latest ? "DESC" : "ASC"} LIMIT 1`,
        path,
      )?.time ?? null
    );
  }

  /** Whether this space has any resource requiring revision format 2 (outside legacy lowercase ASCII). */
  hasNewerFormat(space = "personal"): boolean {
    const found = this.db.get(
      `SELECT 1 FROM resources WHERE kind != 'system' AND path GLOB ? || '/*'
         AND (path GLOB '*[^a-z0-9/-]*' OR path GLOB '*/-*') LIMIT 1`,
      space,
    );
    return found !== undefined;
  }

  /** From when on it is known when changes arrived, if that was not so up to this position. */
  movesNotedFrom(position: number, day?: number): number | undefined {
    const noted = this.db.kv<{ position: number; time: number }>(NOTED);
    if (!noted?.position) return;
    // A late arrival can predate the requested day in the reconstructed history.
    if (position < noted.position || (day !== undefined && day < noted.time)) return noted.time;
  }

  /** Earlier versions did not record what a write that was interrupted had put on the disk. */
  #recordShown(): void {
    const rows = this.db.all<ResourceRow>(
      "SELECT * FROM resources WHERE disk IS NOT head AND kind != 'system'",
    );
    this.db.transaction(() => {
      for (const row of rows) {
        const { path, disk, writing, head } = row;
        const possible = this.#shown(row, disk ? this.revision(disk) : null);
        for (const id of [writing, head]) {
          for (const [rel, entry] of filesOf(id ? this.revision(id) : null)) {
            const known = possible.get(fold(rel)) ?? [null];
            possible.set(fold(rel), [...known, { ...entry, path: rel }]);
          }
        }
        for (const [file, shown] of possible) this.#setShown(path, file, [...shown, null]);
      }
      this.db.setKv("recordsShown", true);
    });
  }

  /** Waits until no more content arrives, because flushing slows everything else down. */
  #flushContent(delay = 1000): void {
    if (this.#flushing) return void this.#flushing.refresh();
    this.#flushing = setTimeout(() => {
      this.#flushing = undefined;
      void (async () => {
        if (!this.db.sql.isOpen) return;
        const pending = this.db.all<{ hash: string }>("SELECT hash FROM unflushed");
        const flushed = await this.blobs.flush(pending.map((p) => p.hash));
        if (!this.db.sql.isOpen) return;
        this.db.run(
          "DELETE FROM unflushed WHERE hash IN (SELECT value FROM json_each(?))",
          JSON.stringify(flushed),
        );
        if (this.db.get("SELECT 1 FROM unflushed LIMIT 1")) this.#flushContent();
      })().catch((error: unknown) => {
        if (!isDiskFull(error)) throw error;
        this.#flushContent(10_000);
      });
    }, delay).unref();
  }

  #adoptRoot(): void {
    const known = this.db.kv<string>("root");
    const marker = join(this.root, MARKER);
    if (known) {
      const moved = fs.existsSync(marker) && fs.readFileSync(marker, "utf8") === this.#rootId();
      if (!moved) throw new Error(`The context directory is ${known}, not ${this.root}`);
    } else {
      const existing = fs.existsSync(this.root) ? fs.readdirSync(this.root) : [];
      if (existing.some((name) => !isIgnored(name))) {
        throw new Error(PROBLEMS.nonempty);
      }
      fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
      this.db.setKv("rootId", randomId(20));
      fs.writeFileSync(marker, this.#rootId());
      fs.writeFileSync(join(this.root, README_FILE), README);
      this.db.setKv(README_HASH, hashReadme(README));
    }
    this.db.setKv("root", this.root);
  }

  /** Replaces the root guide on upgrade when it still matches a text Sowuu wrote itself. */
  #refreshReadme(): void {
    const file = join(this.root, README_FILE);
    try {
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!stat?.isFile()) return;
      const diskHash = hashReadme(fs.readFileSync(file));
      const currentHash = hashReadme(README);
      if (diskHash === currentHash) {
        if (this.db.kv<string>(README_HASH) !== currentHash) {
          this.db.setKv(README_HASH, currentHash);
        }
        return;
      }
      const known = this.db.kv<string>(README_HASH);
      if (diskHash !== known && !isReleasedReadme(diskHash)) return;
      fs.writeFileSync(file, README);
      this.db.setKv(README_HASH, currentHash);
    } catch {
      // A missing, unreadable, or read-only guide must not stop startup.
    }
  }

  #rootId(): string {
    return this.db.kv<string>("rootId") ?? "";
  }

  close(): void {
    if (!this.db.readOnly) this.flush();
    this.db.close();
  }

  // Reading

  row(path: string): ResourceRow | undefined {
    return this.db.get<ResourceRow>("SELECT * FROM resources WHERE path = ?", path);
  }

  revision(id: string): Revision | null {
    const row = this.db.get<{ data: string }>("SELECT data FROM revisions WHERE id = ?", id);
    return row ? (JSON.parse(row.data) as Revision) : null;
  }

  head(path: string): Revision | null {
    const row = this.row(path);
    return row ? this.revision(row.head) : null;
  }

  /** Newest first. Contains what this device has seen. */
  history(path: string): Revision[] {
    const rows = this.db.all<{ data: string }>(
      "SELECT data FROM revisions WHERE path = ? ORDER BY rowid DESC",
      path,
    );
    return rows.map((r) => JSON.parse(r.data) as Revision);
  }

  /**
   * Live resources below a prefix, in the order of the date that their type names, or else the newest first.
   * The prefix may omit the space: `todo` or `personal/todo`.
   */
  list(
    prefix = "",
    options: Omit<Filter, "prefix" | "query"> & { limit?: number; system?: boolean } = {},
  ): ResourceSummary[] {
    const { limit = -1, system = false, ...rest } = options;
    const date = this.#dateFor(prefix);
    const { sql, values } = matching({ prefix, ...rest }, system, date);
    const rows = this.db.all<ResourceRow>(
      `SELECT r.* ${sql} ORDER BY ${RESOURCE_TIME} DESC, r.path LIMIT ?`,
      ...values,
      date ? -1 : limit,
    );
    const found = rows.map((row) => this.#summary(row));
    return date ? inOrder(found, date).slice(0, limit < 0 ? undefined : limit) : found;
  }

  count(): number {
    const sql = "SELECT count(*) AS n FROM resources WHERE deleted = 0 AND kind != 'system'";
    return this.db.get<{ n: number }>(sql)!.n;
  }

  /** The directories that directly hold resources, and how many of them a source brought in. */
  groups(): {
    path: string;
    count: number;
    collected: number;
    subscription?: string;
    title?: string;
  }[] {
    // The latest item tells whose folder it is, and one that a source brought in rather than one that a person edited.
    // `max` is the only one here, so `head` and `meta` come from that row.
    const rows = this.db.all<{
      path: string;
      count: number;
      collected: number;
      head: string;
      meta: string;
    }>(
      `SELECT rtrim(rtrim(path, replace(path, '/', '')), '/') AS path, count(*) AS count,
              sum(kind = 'synced') AS collected, max((kind = 'synced') || head) AS latest, head, meta
       FROM resources WHERE deleted = 0 AND kind != 'system' GROUP BY 1 ORDER BY 1`,
    );
    return rows.map(({ path, count, collected, head, meta }) => {
      const group = { path, count, collected };
      const [, , ...folders] = path.split("/");
      const name = folders.at(-1);
      if (!name) return group;
      const subscription = this.revision(head)?.origin?.subscription;
      if (subscription === name) return { ...group, subscription };
      const title = this.#folderPageTitle(name, meta);
      return title ? { ...group, title } : group;
    });
  }

  /** Title of the page that a subfolder belongs to, when its items link to a page whose ID matches the folder name. */
  #folderPageTitle(name: string, rawMeta: string): string | undefined {
    if (!rawMeta.includes(URI_PREFIX)) return undefined;
    try {
      const meta = JSON.parse(rawMeta) as Record<string, unknown>;
      for (const value of Object.values(meta)) {
        if (typeof value !== "string" || !value.startsWith(URI_PREFIX)) continue;
        const target = linkPath(value);
        if (target?.split("/").at(-1) !== name) continue;
        const title = this.row(target)?.title;
        if (title) return title;
      }
    } catch {
      // Malformed metadata never breaks folder listing.
    }
    return undefined;
  }

  conflicted(): (ResourceSummary & { files: string[] })[] {
    const sql = "SELECT * FROM resources WHERE deleted = 0 AND conflicts > 0 ORDER BY path";
    return this.db.all<ResourceRow>(sql).map((row) => {
      const head = this.revision(row.head);
      const files = [
        ...new Set((head?.conflicts ?? []).flatMap((c) => c.files.map((f) => f.path))),
      ].sort();
      return { ...this.#summary(row), files };
    });
  }

  /** `fileLimit`: how many files of each resource, and 0 for all. In a single resource, `limit` counts its files. */
  search(
    query: string,
    options: Omit<Filter, "query"> & { limit?: number; fileLimit?: number } = {},
  ): SearchResult[] {
    const { limit, fileLimit, ...rest } = options;
    const terms = termsOf(query);
    if (terms.length === 0) return [];
    const within = this.#inResource(rest.prefix);
    const filter = within ? { ...rest, prefix: within.path } : rest;
    const { sql, values } = this.#matching({ query, ...filter });
    const foldedTerms = [...new Set(terms.map(foldSearch).filter(Boolean))];
    const titleRank = `CASE WHEN fold_search(r.title) = ? THEN 0
      WHEN ${foldedTerms.map(() => "instr(fold_search(r.title), ?) > 0").join(" AND ")} THEN 1
      ELSE 2 END`;
    // Sort only row numbers. A common word can match thousands of long documents.
    const rows = this.db.all<
      ResourceRow & {
        body: string;
        parts: string | null;
        omitted: string | null;
        hasFiles: number | null;
        tier: number;
      }
    >(
      `SELECT r.*, c.c2 AS body, f.parts, f.omitted, json_array_length(f.parts) > 1 AS hasFiles, h.tier FROM (
         SELECT r.rowid AS resource, s.id, s.tier, ${titleRank} AS titleRank,
           round(s.score) AS score, ${RESOURCE_TIME} AS updated ${sql}
         ORDER BY s.tier, titleRank, score, updated DESC, r.path LIMIT ?
       ) h JOIN resources r ON r.rowid = h.resource JOIN search_content c ON c.id = h.id
       LEFT JOIN search_files f ON f.path = r.path AND f.head = r.head AND f.size = octet_length(c.c2)
       ORDER BY h.tier, h.titleRank, h.score, h.updated DESC, r.path`,
      foldedTerms.join(" "),
      ...foldedTerms,
      ...values,
      limit ?? 20,
    );
    const only = filter.prefix?.normalize();
    const share = sharedLimit(rows.filter(({ hasFiles }) => hasFiles).length);
    return rows.flatMap((r) => {
      const indexed = r.parts
        ? { body: r.body, parts: r.parts, omitted: r.omitted }
        : this.#textForSearch(this.revision(r.head)!);
      const summary = this.#summary(r);
      const { matches, more } = excerpts(indexed, summary, terms, {
        limit: fileLimit ?? (r.path === only ? (limit ?? MAX_FILES_OF_ONE) : share),
        newer: (files) => this.#fileTimes(r.path, files),
        folder: within?.subfolder,
      });
      if (within && matches.length === 0) return [];
      return [
        {
          ...summary,
          snippet: matches[0]?.snippet ?? "",
          matches,
          ...(more > 0 && { moreMatches: more }),
          ...(r.tier >= 2 && { similar: true }),
        },
      ];
    });
  }

  /** If `prefix` names a folder or file inside a resource, returns that resource and the subpath. */
  #inResource(prefix?: string): { path: string; subfolder: string } | null {
    const asked = prefix?.normalize().replace(/\/+$/, "");
    if (!asked) return null;
    const isLive = (path: string) => {
      const row = this.row(path);
      return row !== undefined && !row.deleted && row.kind !== "system";
    };
    const candidates = asked.startsWith("personal/") ? [asked] : [asked, `personal/${asked}`];
    for (const full of candidates) {
      if (isLive(full)) return null;
      const segments = full.split("/");
      for (let i = segments.length - 1; i >= 3; i--) {
        const base = segments.slice(0, i).join("/");
        if (isLive(base)) return { path: base, subfolder: segments.slice(i).join("/") };
      }
    }
    return null;
  }

  /**
   * When each file was written here, as the last look at the disk found it. The history cannot tell it: it has the time
   * when Sowuu first saw a folder for all of its files, and only once somebody has asked for it. In seconds, because the
   * order in which files arrived together says nothing.
   */
  #fileTimes(path: string, files: string[]): Map<string, number> {
    const rows = this.db.all<{ file: string; stat: string }>(
      `SELECT j.value AS file, c.stat FROM json_each(?) j JOIN file_cache c ON c.path = ? || '/' || j.value`,
      JSON.stringify(files),
      path,
    );
    return new Map(
      rows.map(({ file, stat }) => [file, Math.floor(Number(stat.split(":")[1]) / 1e9)]),
    );
  }

  /**
   * What has one of these texts in its words or fields, refers to one of these addresses, or has one of these values in a
   * field, the newest first. Whoever needs to know more looks at the text, which is not read before.
   */
  containing(
    { texts, addresses, values }: { texts: string[]; addresses: string[]; values: string[] },
    filter: Filter = {},
  ) {
    const found = matching(filter);
    const inText = texts.map((text) => `"${text.replaceAll('"', '""')}"`).join(" OR ");
    const inFields = [...texts.map((text) => likeInJson(text)), ...values.map(likeInJson)];
    const conditions = [
      ...(inText
        ? [
            "r.path IN (SELECT c0 FROM search JOIN search_content ON id = search.rowid WHERE search MATCH ?)",
          ]
        : []),
      "r.path IN (SELECT source FROM links WHERE target IN (SELECT value FROM json_each(?)))",
      "r.path IN (SELECT value FROM json_each(?))",
      ...inFields.map(() => "r.meta LIKE ?"),
    ];
    const rows = this.db.all<ResourceRow>(
      `SELECT r.* ${found.sql} AND (${conditions.join(" OR ")}) ORDER BY ${RESOURCE_TIME} DESC, r.path`,
      ...found.values,
      ...(inText ? [inText] : []),
      JSON.stringify(addresses),
      JSON.stringify(addresses),
      ...inFields,
    );
    const date = this.#dateFor(filter.prefix ?? "");
    return rows.map((row) => {
      const summary = this.#summary(row);
      return {
        path: row.path,
        kind: row.kind,
        summary,
        /** What a period looks at, as in `matching`. Null without the date that the type names. */
        time: date ? (parseDate(summary.meta[date.field])?.start ?? null) : summary.updated,
        text: () => this.#searched(row.path, row.head),
      };
    });
  }

  /** The text that a search looks at, with the files it comes from. */
  #searched(path: string, head: string): { body: string; parts: string; omitted: string | null } {
    return (
      this.db.get(
        `SELECT c.c2 AS body, f.parts, f.omitted FROM search_files f
         JOIN search_content c ON c.c0 = f.path
         WHERE f.path = ? AND f.head = ? AND f.size = octet_length(c.c2)`,
        path,
        head,
      ) ?? this.#textForSearch(this.revision(head)!)
    );
  }

  get indexing(): boolean {
    return this.#indexing;
  }

  #unsearched(filter: Omit<Filter, "query">, actionable = false) {
    const within = this.#inResource(filter.prefix);
    const scoped = within ? { ...filter, prefix: within.path } : filter;
    const { sql, values } = this.#matching(scoped);
    const under = within
      ? " AND (json_extract(j.value, '$.file') = ? OR instr(json_extract(j.value, '$.file'), ? || '/') = 1)"
      : "";
    const from = `FROM search_files f
      JOIN (SELECT r.path, r.head, ${RESOURCE_TIME} AS updated ${sql}) r ON f.path = r.path AND f.head = r.head,
      json_each(f.omitted) j WHERE f.omitted IS NOT NULL${under}`;
    const reason = "json_extract(j.value, '$.reason')";
    const isOriginal = `${reason} = 'original'`;
    const isSkipped = actionable
      ? `${reason} IN ('original','password-protected','unreadable','too-large','timeout','error')`
      : isOriginal;
    return {
      from,
      values: within ? [...values, within.subfolder, within.subfolder] : values,
      isOriginal,
      isSkipped,
    };
  }

  /** `original` of them are raw data, which stays out of the search on purpose. */
  countUnsearched(
    filter: Omit<Filter, "query">,
    actionable = false,
  ): { count: number; original: number } {
    const { from, values, isOriginal, isSkipped } = this.#unsearched(filter, actionable);
    return this.db.get<{ count: number; original: number }>(
      `SELECT count(*) FILTER (WHERE NOT ${isSkipped}) AS count,
         count(*) FILTER (WHERE ${isOriginal}) AS original ${from}`,
      ...values,
    )!;
  }

  /** Raw source data is only counted. Its text is in the other files, and the list would be very long. */
  unsearched(filter: Omit<Filter, "query">, limit = -1, actionable = false) {
    const { from, values, isSkipped } = this.#unsearched(filter, actionable);
    const rows = this.db.all<{ path: string; item: string }>(
      `SELECT f.path, j.value AS item ${from} AND NOT ${isSkipped}
       ORDER BY r.updated DESC, f.path LIMIT ?`,
      ...values,
      limit,
    );
    return rows.map(({ path, item }) => {
      const { file, reason } = JSON.parse(item) as Omission;
      return { uri: uriOf(path), dir: this.placeOf(path), path: file, reason };
    });
  }

  /** The addresses of everything that a list or a search would find without a limit. */
  addresses(filter: Filter): string[] {
    const { sql, values } = this.#matching(filter);
    const rows = this.db.all<{ path: string }>(`SELECT r.path ${sql} ORDER BY r.path`, ...values);
    return rows.map(({ path }) => uriOf(path));
  }

  countOf(filter: Filter): number {
    const within = this.#inResource(filter.prefix);
    if (within && filter.query) return this.search(filter.query, { ...filter, limit: 1 }).length;
    const scoped = within ? { ...filter, prefix: within.path } : filter;
    const { sql, values } = this.#matching(scoped);
    return this.db.get<{ n: number }>(`SELECT count(*) AS n ${sql}`, ...values)!.n;
  }

  /** The values of a field, the most frequent first. */
  valuesOf(field: string, filter: Filter, limit = 500): FieldValue[] {
    const { sql, values } = this.#matching(filter);
    return this.db
      .all<{ value: string; count: number; latest: number; latestDate: string | null }>(
        `SELECT ${VALUE} AS value, count(DISTINCT r.path) AS count, max(r.updated) AS latest,
           ${COARSE_DATE} AS latestDate
         FROM (SELECT r.path, r.meta, ${RESOURCE_TIME} AS updated ${sql}) r, json_each(r.meta, ?) j
         WHERE ${HAS_VALUE} GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT ?`,
        ...values,
        jsonPath(field),
        limit,
      )
      .map(({ latestDate, ...rest }) => ({ ...rest, ...(latestDate && { latestDate }) }));
  }

  /** How many there are, and the time of the latest. Null if there is none. */
  latestOf(filter: Filter): { count: number; latest: number; latestDate?: string } | null {
    const { sql, values } = this.#matching(filter);
    const found = this.db.get<{ count: number; latest: number; latestDate: string | null }>(
      `SELECT count(*) AS count, max(${RESOURCE_TIME}) AS latest,
         ${COARSE_DATE} AS latestDate
       ${sql}`,
      ...values,
    )!;
    return found.count > 0
      ? {
          count: found.count,
          latest: found.latest,
          ...(found.latestDate && { latestDate: found.latestDate }),
        }
      : null;
  }

  /** Only content, as in lists. What Sowuu keeps for itself has methods of its own. */
  read(address: string): Resource | null {
    const path = pathOf(address);
    const row = this.row(path);
    if (!row || row.deleted || row.kind === "system") return null;
    const head = this.revision(row.head) as Revision;
    const index = head.files.find((f) => f.path === INDEX);
    const doc = parse((index && this.blobs.read(index)?.toString("utf8")) ?? "");
    return {
      ...this.#summary(row),
      meta: doc.meta,
      body: doc.body,
      files: head.files.map(({ path: file, size }) => ({ path: file, size })),
    };
  }

  /** What the user wrote in it themselves, as far as its source says. Anybody can name a file in their own page so. */
  saidIn(path: string): Said[] {
    const row = this.row(path);
    if (row?.kind !== "synced") return [];
    const entry = this.revision(row.head)?.files.find((f) => f.path === SAID);
    return entry ? readSaid(this.blobs.read(entry)?.toString("utf8") ?? "") : [];
  }

  /** Read the same revision as the resource, even while its files are being written to disk. */
  preview(head: Revision) {
    const indexed = this.#searched(head.path, head.id);
    return {
      ...previews(indexed),
      excluded: this.#isExcluded(head.path),
    };
  }

  backlinks(path: string): ResourceSummary[] {
    const rows = this.db.all<ResourceRow>(
      `SELECT r.* FROM links l JOIN resources r ON r.path = l.source
       WHERE l.target = ? AND r.deleted = 0 ORDER BY ${RESOURCE_TIME} DESC`,
      path,
    );
    return rows.map((row) => this.#summary(row));
  }

  dirOf(path: string): string {
    if (!this.#spellings.size) return join(this.root, path);
    const parts = path.split("/");
    return join(
      this.root,
      ...parts.map((name, i) => this.#spellings.get(parts.slice(0, i + 1).join("/")) ?? name),
    );
  }

  /** The same to show or print. On Windows it has `/` too, because some shells there drop each `\`. */
  placeOf(path: string): string {
    return this.dirOf(path).replaceAll(sep, "/");
  }

  /** The title at an earlier position, including the one a deletion kept. */
  titleAt(path: string, position: number, version: Revision | null): string {
    if (version?.deleted) {
      const last = this.db.get<{ revision: string }>(
        "SELECT revision FROM moves WHERE path = ? AND position < ? AND deleted = 0 ORDER BY position DESC LIMIT 1",
        path,
        position,
      );
      version = last ? this.revision(last.revision) : null;
    }
    const text = version && this.#indexText(version);
    return titleOf(parse(text ?? ""), path.split("/").at(-1)!);
  }

  /** Only content, as in lists. */
  summary(path: string): ResourceSummary | null {
    const row = this.row(path);
    return row && !row.deleted && row.kind !== "system" ? this.#summary(row) : null;
  }

  #summary(row: ResourceRow): ResourceSummary {
    const meta = JSON.parse(row.meta) as Values;
    return {
      uri: uriOf(row.path),
      dir: this.placeOf(row.path),
      type: row.type,
      title: row.title,
      revision: row.head,
      updated: timeOf(meta, row.updated),
      ...(row.conflicts > 0 && { conflicted: true }),
      ...(row.gone > 0 && { gone: true }),
      meta,
    };
  }

  // Changing

  /**
   * Replaces the whole content of a resource. Returns the new head. Whoever keeps some of the files
   * passes a function: the head it gets has the edits that were made on the disk a moment ago.
   */
  put(
    path: string,
    content: Files | ((head: Revision | null) => Files),
    options: WriteOptions = {},
  ) {
    path = path.normalize();
    if (!isResourcePath(path)) throw new Error(`Not a valid resource path: ${path}`);
    const state = this.#absorb(path);
    const files = typeof content === "function" ? content(this.head(path)) : content;
    if (!(INDEX in files)) throw new Error("A resource needs an index.md");
    const names = new NameSet();
    const entries = Object.entries(files).map(([name, content]) => {
      const isNew = typeof content === "string" || content instanceof Uint8Array;
      const problem = (isNew ? contentNameProblem(name) : null) ?? names.add(name);
      if (problem) throw new Error(`Cannot store ${name}: ${problem}`);
      if (typeof content === "string") return this.blobs.putFile(name, Buffer.from(content));
      return content instanceof Uint8Array ? this.blobs.putFile(name, content) : content;
    });
    const head = this.head(path);
    const other = !head || head.deleted ? this.#overlapping(path) : undefined;
    if (other) throw new Error(`${uriOf(path)} and ${uriOf(other)} cannot be inside each other`);
    const from = options.kind ? head : this.#withoutSource(head, entries);
    const kind = options.kind ?? from?.kind ?? "authored";
    if (isSystemPath(path) !== (kind === "system")) throw new Error(`Not allowed: ${path}`);
    this.#recoverPieces(head, entries);
    const snapshot = edited(from, {
      kind,
      deleted: false,
      files: sortFiles(entries),
      origin: options.origin,
    });
    if (head && sameSnapshot(head, snapshot)) {
      if (state === "missing") this.#settle(path);
      return head;
    }
    return this.#commitAndWrite(path, snapshot, options.actor ?? null);
  }

  /**
   * Returns null when there is nothing to delete. With `mayReturn`, the source of a synced resource brings
   * it back when it is collected again.
   */
  delete(
    path: string,
    actor: string | null = null,
    { mayReturn = false }: { mayReturn?: boolean } = {},
  ): Revision | null {
    this.#absorb(path);
    const head = this.head(path);
    if (!head || head.deleted) return null;
    return this.#commitAndWrite(path, deletionOf(head, mayReturn), actor);
  }

  /** Whether the user deleted it, and nothing may bring it back. */
  isHeld(path: string): boolean {
    const head = this.head(path);
    return this.wasRemoved(path) || (head !== null && isHeld(head));
  }

  /** Says that somebody wants a deleted resource back, from its source or from a device that has it. */
  letReturn(path: string, actor: string | null = null): void {
    const head = this.head(path);
    if (!head?.deleted || isWanted(head)) return;
    this.#commitAndWrite(path, { ...head, mayReturn: true, wanted: true }, actor);
  }

  /**
   * What sources should offer again, with the extension and the source. The caller makes sure that they
   * do, in the same transaction.
   */
  takeWanted(): Required<Pick<Origin, "extension" | "source">>[] {
    const rows = this.db.all<{ path: string; head: string }>(
      "SELECT path, head FROM resources WHERE wanted != 0",
    );
    const sources = new Map<string, Required<Pick<Origin, "extension" | "source">>>();
    for (const { path, head } of rows) {
      const { extension, source } = this.revision(head)?.origin ?? {};
      if (extension && source) sources.set(`${extension}/${source}`, { extension, source });
      this.db.run("DELETE FROM upstream WHERE path = ?", path);
      this.db.run("UPDATE resources SET wanted = 0 WHERE path = ?", path);
    }
    return [...sources.values()];
  }

  /**
   * Somebody wants back what they had deleted, on a device that does not have it any more. If it is still
   * here, it returns from here, unless a later version existed.
   */
  returnWanted(): void {
    const rows = this.db.all<{ path: string; head: string }>(
      "SELECT path, head FROM resources WHERE wanted = ? AND deleted = 1",
      WANTED.fromHere,
    );
    for (const { path, head } of rows) {
      const wish = this.revision(head) as Revision;
      const last = this.lastContent(path);
      if (!last) continue;
      const deletion = this.revision(wish.parent ?? "");
      // Without the hash, only a device that was away knows nothing of the deletion itself.
      const isLatest = wasDeletedAs(last, wish) ?? (!deletion || deletion.parent === last.id);
      if (isLatest) this.restore(path, last.id);
    }
  }

  /** The last version before the deletion, if all of its content is still here. */
  lastContent(path: string): Revision | null {
    const last = this.history(path).find((r) => !r.deleted);
    return last?.files.every((f) => this.blobs.missing(f).length === 0) ? last : null;
  }

  /**
   * What the user deleted, newest first. `count` has all of them, and `waiting` what can return from its
   * source by itself. What an extension computed is not there, because it comes and goes with its input.
   */
  deleted(filter: { prefix?: string; query?: string; limit?: number } = {}): {
    items: DeletedResource[];
    count: number;
    waiting: number;
  } {
    const { limit = -1 } = filter;
    const { sql, values } = this.#deletedBy(filter);
    const rows = this.db.all<ResourceRow & { data: string }>(
      `SELECT r.*, v.data ${sql} NOT 1 ORDER BY r.updated DESC, r.path LIMIT ?`,
      ...values,
      limit,
    );
    const items = rows.map(({ path, type, title, updated, data }): DeletedResource => {
      const { actor, kind } = JSON.parse(data) as Revision;
      const last = this.lastContent(path);
      const text = last && this.#indexText(last);
      return {
        uri: uriOf(path),
        type,
        title: text ? titleOf(parse(text), title) : title,
        time: updated,
        actor,
        revision: last?.id ?? null,
        collected: kind === "synced",
      };
    });
    const count = (is: string) =>
      this.db.get<{ n: number }>(`SELECT count(*) AS n ${sql} ${is}`, ...values)!.n;
    return { items, count: count("NOT 1"), waiting: count("1") };
  }

  /** Everything that is deleted at an address or below it, whatever may bring it back. */
  deletedPaths(filter: { prefix?: string; query?: string } = {}, onlyHeld = false): string[] {
    const { sql, values } = this.#deletedBy(filter);
    const states = onlyHeld ? ["NOT 1"] : ["NOT 1", "1"];
    const rows = states.flatMap((is) =>
      this.db.all<{ path: string }>(`SELECT r.path ${sql} ${is}`, ...values),
    );
    return rows.map(({ path }) => path);
  }

  /** Ends before the value that `mayReturn` has to have. */
  #deletedBy({ prefix = "", query = "" }: { prefix?: string; query?: string }) {
    const terms = termsOf(query);
    const sql = `FROM resources r JOIN revisions v ON v.id = r.head
       WHERE r.deleted = 1 AND r.kind NOT IN ('system', 'derived') ${prefix && `AND ${BELOW}`}
         ${terms.map(() => "AND (instr(fold_search(r.title), ?) OR instr(fold_search(r.path), ?))").join(" ")}
         AND json_extract(v.data, '$.mayReturn') IS`;
    return {
      sql,
      values: [
        ...(prefix ? [prefix, prefix, prefix, prefix] : []),
        ...terms.flatMap((term) => [foldSearch(term), foldSearch(term)]),
      ],
    };
  }

  /** What sources brought in, below a prefix or from one source. */
  collected(within: { prefix: string } | { extension: string; source: string }): CollectedItem[] {
    const prefix = "prefix" in within ? within.prefix : "";
    const rows = this.db.all<{ path: string; gone: number; data: string }>(
      `SELECT r.path, r.gone, v.data FROM resources r JOIN revisions v ON v.id = r.head
       WHERE r.deleted = 0 AND r.kind = 'synced'
         ${prefix && `AND ${BELOW}`} ORDER BY r.path`,
      ...(prefix ? [prefix, prefix, prefix, prefix] : []),
    );
    const items = rows.map(({ path, gone, data }): CollectedItem => {
      const { origin, files } = JSON.parse(data) as Revision;
      const { extension = "", source = "" } = origin ?? {};
      const bytes = files.reduce((sum, f) => sum + f.size, 0);
      return { path, extension, source, bytes, gone: gone === 1 };
    });
    if ("prefix" in within) return items;
    return items.filter((i) => i.extension === within.extension && i.source === within.source);
  }

  /** Whether something here came in through this subscription, on whichever device. */
  hasContentOf(subscription: string): boolean {
    const sql = `SELECT 1 FROM resources r JOIN revisions v ON v.id = r.head
      WHERE r.deleted = 0 AND json_extract(v.data, '$.origin.subscription') = ? LIMIT 1`;
    return this.db.get(sql, subscription) !== undefined;
  }

  /** Where the collected ones of these resources came from. */
  origins(paths: string[]): { path: string; origin: Origin; device: string | null }[] {
    const sql = `SELECT json_extract(v.data, '$.origin') AS origin, json_extract(r.meta, '$.device') AS device
      FROM resources r JOIN revisions v ON v.id = r.head
      WHERE r.path = ? AND r.deleted = 0 AND r.kind = 'synced'`;
    return paths.flatMap((path) => {
      const row = this.db.get<{ origin: string | null; device: string | null }>(sql, path);
      return row?.origin
        ? [{ path, origin: JSON.parse(row.origin) as Origin, device: row.device }]
        : [];
    });
  }

  /** Whether the user deleted the files a moment ago. The next scan records it. */
  wasRemoved(path: string): boolean {
    const row = this.row(path);
    if (!row?.disk || row.deleted || row.writing || fs.existsSync(this.dirOf(path))) return false;
    return this.rootIsPresent();
  }

  /** A subscription that replaces a removed one can offer the same version again. */
  markGone(path: string, gone = true, subscription?: string): void {
    const { origin, deleted, kind } = this.head(path) ?? {};
    if (kind !== "synced" || !origin || deleted) return;
    if (!subscription && Boolean(origin.goneUpstream) === gone) return;
    if (this.#absorb(path) === "missing") return;
    const { goneUpstream: _, ...rest } = origin;
    if (subscription) rest.subscription = subscription;
    const next = gone ? { ...rest, goneUpstream: true } : rest;
    this.#commitAndWrite(path, { ...(this.head(path) as Revision), origin: next }, null);
  }

  /** Makes an earlier revision current again, as a new revision. */
  restore(path: string, revisionId: string, actor: string | null = null, base?: string): Revision {
    const old = this.revision(revisionId);
    if (!old || old.path !== path) throw new Error("No such revision");
    this.#requireContent(old.files);
    this.#absorb(path);
    if (base !== undefined && this.row(path)?.head !== base) throw new Error(PROBLEMS.stale);
    const snapshot = edited(this.head(path), old, "restore");
    return this.#commitAndWrite(path, snapshot, actor, revisionId);
  }

  /** Saves a computed snapshot (such as a three-way take-back), absorbing recent disk edits first. */
  apply(
    path: string,
    compute: (head: Revision | null) => Snapshot | null,
    actor: string | null = null,
  ): Revision | null {
    this.#absorb(path);
    const head = this.head(path);
    const snapshot = compute(head);
    if (!snapshot || (head && sameSnapshot(head, snapshot))) return head;
    return this.#commitAndWrite(path, snapshot, actor);
  }

  /**
   * Gives one file the content that it had in some version, under the name that it should have now. The other
   * files and open conflicts stay. Returns the head, which is the same if nothing was different.
   */
  restoreFile(
    path: string,
    name: string,
    old: FileEntry,
    revisionId: string,
    actor: string | null = null,
    expected = this.head(path),
  ): Revision {
    if (!chunksOf(old).every((hash) => this.blobs.get(hash))) {
      throw new Error("The content of this version is not on this device");
    }
    const state = this.#absorb(path);
    const head = this.head(path);
    if (!head || head.deleted) throw new Error("No such resource");
    const hash = (r: Revision | null) => r?.files.find((f) => f.path === name)?.hash;
    if (
      this.policy.mirror ||
      head.kind !== "authored" ||
      hash(head) !== hash(expected) ||
      state === "missing" ||
      !this.rootIsPresent() ||
      this.unfinished.has(path) ||
      this.#problems.scan.get(path)?.some((p) => covers(p.path, `${path}/${name}`)) ||
      [...this.#inner(path)].some((p) => covers(p, name))
    ) {
      throw new Error(PROBLEMS.stale);
    }
    if (head.files.some((f) => f.path === name && f.hash === old.hash)) return head;
    const others = head.files.filter((f) => f.path !== name);
    const names = new NameSet();
    for (const f of others) names.add(f.path);
    const problem = contentNameProblem(name) ?? names.add(name);
    if (problem) throw new Error(`Cannot store ${name}: ${problem}`);
    const files = sortFiles([...others, { ...old, path: name }]);
    const snapshot = edited(head, { kind: head.kind, deleted: false, files });
    return this.#commitAndWrite(path, snapshot, actor, revisionId);
  }

  /** Records what somebody has just done to the files, before the watcher sees it. */
  lookAt(path: string): void {
    if (this.db.readOnly) return;
    this.#attempt(path, () => this.#absorb(path));
  }

  #requireContent(files: FileEntry[]): void {
    if (files.every((f) => this.blobs.missing(f).length === 0)) return;
    throw new Error("The content of this version is not on this device");
  }

  /** Files this device did not show, by conflict ID. */
  unshown(head: Revision): Map<string, FileEntry[]> {
    const missing = new Map<string, FileEntry[]>();
    if (!head.conflicts.length) return missing;
    const row = this.row(head.path) as ResourceRow;
    const before = row.disk === head.id ? head : row.disk ? this.revision(row.disk) : null;
    const shown = this.#shown(row, before);
    for (const copy of head.conflicts) {
      const files = unshownFiles(copy, shown);
      if (files.length) missing.set(copy.id, files);
    }
    return missing;
  }

  /** `current` keeps the version in place. Otherwise the copy's files replace it. */
  resolveConflict(path: string, conflictId: string, use: "current" | "copy", actor: string | null) {
    // Taking in a deleted directory can reveal another file under the same copy ID.
    const check = (head: Revision | null) => {
      if (head && this.unshown(head).has(conflictId)) throw new Error(PROBLEMS.incompleteCopy);
    };
    const before = this.head(path);
    check(before);
    this.#absorb(path);
    const head = this.head(path);
    if (head?.id !== before?.id) check(head);
    const copy = head?.conflicts.find((c) => c.id === conflictId);
    if (!head || !copy) throw new Error("No such conflict");
    if (use === "copy") this.#requireContent(copy.files);
    // Of names that cannot exist side by side, the copy's stay.
    const names = new NameSet();
    const files =
      use === "current"
        ? head.files
        : [...copy.files, ...head.files].filter((f) => names.add(f.path) === null);
    const conflicts = head.conflicts.filter((c) => c.id !== conflictId);
    return this.#commitAndWrite(
      path,
      { ...head, files: sortFiles([...files]), conflicts },
      actor,
      use === "copy" ? conflictId : undefined,
    );
  }

  /** Takes back a change, as if it had never been made. Edits made since then stay. */
  undo(path: string, revisionId: string): void {
    const change = this.revision(revisionId);
    const before = change?.parent ? this.revision(change.parent) : null;
    if (!change || !before) return;
    const state = this.#absorb(path);
    const head = this.head(path) as Revision;
    this.db.transaction(() => {
      if (head.id === change.id) this.#setHead(before);
      else this.#merge(change, head, before);
    });
    this.#show(path, state);
  }

  // Sync

  /** Another space knows nothing of what the previous one accepted. */
  enterSpace(name: string, id: string): void {
    if (this.db.kv(`space:${name}`) === id) return;
    this.#reset(name, id, true);
  }

  /** Forgets what the server has, so that the next sync compares everything again. */
  startOver(name: string, id: string): void {
    this.#reset(name, id, false);
  }

  #reset(name: string, id: string, enter: boolean): void {
    this.db.transaction(() => {
      this.db.run(
        "UPDATE resources SET server = NULL, inflight = NULL WHERE instr(path, ? || '/') = 1",
        name,
      );
      this.db.run("UPDATE moves SET seq = NULL, mark = NULL WHERE instr(path, ? || '/') = 1", name);
      this.db.run("DELETE FROM uploaded WHERE space = ?", id);
      this.db.setKv(`observed:${name}`, undefined);
      if (name === "personal") this.db.setKv("looked", undefined);
      for (const key of ["position", "rejected"]) this.db.setKv(`sync:${id}:${key}`, undefined);
      if (enter) this.db.setKv(`space:${name}`, id);
    });
    this.events.emit("reset", name);
  }

  /** Only a complete exchange can tell us that an address has never been used. */
  observed(space: string, complete: boolean): void {
    const key = `observed:${space}`;
    if (!!this.db.kv(key) !== complete) this.db.setKv(key, complete || undefined);
  }

  /**
   * Whether it began with nothing, at an address that no device used, and never left this one. Whatever
   * another device has there now, the two have nothing in common. Later edits here do not change that.
   */
  #isFirstWrite(revision: Revision): boolean {
    const first = this.db.kv(`new:${revision.path}`);
    if (!first) return false;
    let at: Revision | null = revision;
    while (at?.parent && !at.merged && !at.deleted) at = this.revision(at.parent);
    return at?.id === first && !at.merged;
  }

  unsent(space: string): ResourceRow[] {
    return this.db.all<ResourceRow>(
      "SELECT * FROM resources WHERE server IS NOT head AND instr(path, ? || '/') = 1",
      space,
    );
  }

  /** Records the server's latest revision and combines it with local changes. */
  integrate(theirs: Revision, seq?: number, mark?: string, initial = false): void {
    const { path } = theirs;
    // Without this, an edit is merged later, when the files are written.
    const state = this.#attempt(path, () => this.#absorb(path));
    const row = this.row(path);
    this.db.transaction(() => {
      this.#insertRevision(theirs);
      if (row && this.#buildsOn(row, theirs.id)) {
        // Our own earlier revision, whose acceptance we had not heard of.
      } else if (!row || row.head === row.server || row.head === theirs.id) {
        if (row && theirs.merged && theirs.kind === "authored") {
          this.#reportReturns(this.revision(row.head)!, theirs);
        }
        this.#setHead(theirs, initial && !row ? Math.min(theirs.time, Date.now()) : undefined);
      } else {
        const base = row.server ? this.revision(row.server) : null;
        const ours = this.revision(row.head) as Revision;
        const isNew = !row.server && this.#isFirstWrite(ours);
        this.#merge(base, ours, theirs, base ? "shared" : isNew ? "empty" : undefined);
        if (base && this.row(path)?.head !== theirs.id) this.versions.noteBase(theirs.id, base.id);
      }
      this.db.run(
        "UPDATE resources SET server = ?, inflight = NULL WHERE path = ?",
        theirs.id,
        path,
      );
      if (seq !== undefined) this.noteSeq(path, theirs.id, seq, mark);
    });
    this.#show(path, state);
    if (theirs.deleted) this.#retryBlocked();
  }

  /** The other device did the merge, but the person who deleted the file is here. */
  #reportReturns(head: Revision, merged: Revision): void {
    if (head.deleted) return;
    const here = new Set(head.files.map((f) => fold(f.path)));
    const added = new Map(merged.files.map((f) => [fold(f.path), f]));
    for (const key of here) added.delete(key);
    const returned: string[] = [];
    // The deletion can be older than the last upload, for example when the folder was edited again.
    let after = head;
    for (let i = 0; i < RETURNS && added.size > 0 && after.parent; i++) {
      const before = this.revision(after.parent);
      if (!before) break;
      const kept = new Set(after.files.map((f) => fold(f.path)));
      for (const file of before.files) {
        const key = fold(file.path);
        const now = added.get(key);
        if (!now || kept.has(key)) continue;
        added.delete(key);
        if (after.device === this.device.id && now.hash !== file.hash) returned.push(now.path);
      }
      after = before;
    }
    this.#noticeFiles("delete-undone", merged.path, returned);
  }

  /** A folder with many files is one event. */
  #noticeFiles(kind: keyof typeof NOTICES, path: string, files: string[]): void {
    if (files.length <= FEW) {
      for (const file of files) this.notice(kind, `${path}/${file}`, NOTICES[kind]);
      return;
    }
    const [first, ...others] = files.map((file) => file.split("/").slice(0, -1));
    const same = first!.findIndex((name, i) => others.some((dir) => dir[i] !== name));
    const shared = same < 0 ? first! : first!.slice(0, same);
    this.notice(kind, [path, ...shared].join("/"), NOTICES[kind]);
  }

  /** Whether the server already replaced this revision with the one this device builds on. */
  isSuperseded(path: string, revisionId: string): boolean {
    const row = this.row(path);
    if (!row?.server || row.server === revisionId || this.#buildsOn(row, revisionId)) return false;
    return (
      this.revision(revisionId) !== null ||
      this.db.get("SELECT 1 FROM superseded WHERE id = ?", revisionId) !== undefined
    );
  }

  /** Makes the combination of both the head, on top of `theirs`. */
  #merge(
    base: Snapshot | null,
    ours: Revision,
    theirs: Revision,
    from: "shared" | "empty" | "disk" = "disk",
  ): void {
    const { path } = theirs;
    const io = {
      from,
      read: (entry: FileEntry) => this.blobs.read(entry),
      put: (name: string, content: Buffer) => this.blobs.putFile(name, content),
    };
    const { snapshot, notes, time } = mergeRevisions(
      base,
      ours,
      theirs,
      this.device.slug.length <= 64 && legacy(this.device.slug) ? this.device.slug : this.device.id,
      io,
    );
    if (sameSnapshot(snapshot, theirs)) this.#setHead(theirs);
    else {
      this.#commit(path, snapshot, { parent: theirs.id, merged: ours.id, actor: null }, time);
    }
    const files = new Map<keyof typeof NOTICES, string[]>();
    for (const note of notes) {
      if (typeof note === "string") this.notice(note, path, NOTICES[note]);
      else if (!files.get(note.kind)?.push(note.file)) files.set(note.kind, [note.file]);
    }
    for (const [kind, list] of files) this.#noticeFiles(kind, path, list);
  }

  /** Whether the unsent local revisions already contain the given one. */
  #buildsOn(row: ResourceRow, revisionId: string): boolean {
    const seen = new Set<string | null>([null, row.server]);
    const queue = [row.head];
    for (const id of queue) {
      if (seen.has(id)) continue;
      if (id === revisionId) return true;
      seen.add(id);
      const revision = this.revision(id);
      for (const next of [revision?.parent, revision?.merged]) if (next) queue.push(next);
    }
    return false;
  }

  markAccepted(path: string, revisionId: string, seq?: number, mark?: string): void {
    this.db.transaction(() => {
      this.db.run(
        "UPDATE resources SET server = ?, inflight = NULL WHERE path = ?",
        revisionId,
        path,
      );
      if (seq !== undefined) this.noteSeq(path, revisionId, seq, mark);
    });
    this.#touch(path);
  }

  /** Notes the server's number and mark for a revision that is already in `moves`. */
  noteSeq(path: string, revisionId: string, seq: number, mark?: string): void {
    this.db.run(
      "UPDATE moves SET seq = ?, mark = coalesce(mark, ?) WHERE path = ? AND revision = ? AND (seq IS NULL OR (mark IS NULL AND ? IS NOT NULL))",
      seq,
      mark ?? null,
      path,
      revisionId,
      mark ?? null,
    );
  }

  wantsContent(path: string, entry: FileEntry): boolean {
    const { maxFileSize } = this.policy;
    if (entry.path === INDEX) return true;
    if (this.#isExcluded(path)) return false;
    return maxFileSize === undefined || entry.size <= maxFileSize || this.#isPinned(path);
  }

  /** Downloads of large attachments are per resource and stay in effect for later versions. */
  pin(path: string): void {
    this.db.setKv(`pin:${path}`, true);
  }

  #isPinned(path: string): boolean {
    return this.db.kv(`pin:${path}`) === true;
  }

  /** Takes in what is on disk and writes the current version, for example after a download. */
  refresh(path: string): void {
    const state = this.#absorb(path);
    const head = this.head(path);
    // What was skipped until now was not searched either.
    if (head && (head.files.length > 1 || head.conflicts.length)) {
      this.db.transaction(() => this.#index(head, this.row(path)!.title));
    }
    if (this.row(path)) this.#show(path, state);
  }

  /** Current versions with files that this device wants, but could not write without their content. */
  incomplete(space: string): Revision[] {
    const rows = this.db.all<ResourceRow>(
      "SELECT * FROM resources WHERE deleted = 0 AND skipped != '[]' AND instr(path, ? || '/') = 1",
      space,
    );
    return rows
      .map((row) => this.revision(row.head) as Revision)
      .filter((revision) =>
        allFiles(revision).some(
          (f) => this.wantsContent(revision.path, f) && this.blobs.missing(f).length > 0,
        ),
      );
  }

  // Disk

  /** The person named the new folder. A directory still waiting for a first page belongs to them too. */
  create(prefix: string, name: string, files: Files, actor: string) {
    const path = `${prefix}/${name}`.normalize();
    const reason = nameProblem(name.normalize()) ?? addressProblem(path);
    if (reason) throw new Error(notSaved(reason));
    if (!isResourcePath(path) || isSystemPath(path)) throw new Error(PROBLEMS.address);
    if (this.policy.mirror) throw new Error(ONLY_MIRRORS);
    if (!this.rootIsPresent() || this.paused()) throw new Error(PROBLEMS.unavailableFolder);
    const problem = this.#whyNotHere(path, undefined, true);
    if (problem) throw new Error(problem);
    const issue = this.#diskProblem(path);
    if (issue) throw new Error(notSaved(issue));
    if (fs.existsSync(this.dirOf(path)) || this.row(path)?.deleted === 0)
      throw new Error(PROBLEMS.taken);
    this.#spell(path, name);
    return this.put(
      path,
      (head) => {
        if (head && !head.deleted) throw new Error(PROBLEMS.taken);
        return files;
      },
      { actor },
    );
  }

  /** Add just the first page. A whole-resource write would replace files the scan has yet to save. */
  createIndex(path: string, text: string): void {
    const reasonHere = addressProblem(path) ?? this.#diskProblem(path);
    if (reasonHere) throw new Error(notSaved(reasonHere));
    if (!isResourcePath(path)) throw new Error(PROBLEMS.address);
    if (this.policy.mirror) throw new Error(ONLY_MIRRORS);
    if (!this.rootIsPresent() || this.paused()) {
      throw new Error(PROBLEMS.unavailableFolder);
    }
    if (this.row(path)?.deleted === 0) throw new Error(PROBLEMS.hasIndex);
    const reason = this.#whyNotHere(path, undefined, true);
    if (reason) throw new Error(reason);
    const dir = this.dirOf(path);
    if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error(PROBLEMS.unavailableFolder);
    }
    if (fs.readdirSync(dir).some((name) => fold(name) === INDEX))
      throw new Error(PROBLEMS.hasIndex);
    const content = text.trim() ? text : `# ${basename(dir)}`;
    fs.writeFileSync(join(dir, INDEX), content.endsWith("\n") ? content : content + "\n", {
      flag: "wx",
    });
  }

  get scanning(): boolean {
    return this.#scans > 0;
  }

  /** Finds changes made directly in the context directory. */
  async scan(options: ScanOptions = {}): Promise<void> {
    this.#scans++;
    try {
      await this.#scan(options);
    } finally {
      this.#scans--;
    }
  }

  async #scan(options: ScanOptions): Promise<void> {
    if (!this.rootIsPresent()) {
      this.#pause({ reason: "root-missing", count: 0, sample: [] });
      return;
    }
    const found = new Set<string>();
    const places = new Map<string, string>();
    const alike = new Set<string>();
    this.#findResources("", found, places, alike);
    const live = this.db.all<ResourceRow>(
      "SELECT * FROM resources WHERE (deleted = 0 OR writing IS NOT NULL) AND kind != 'system'",
    );
    const present = live.filter((r) => r.disk).length;
    const missing: string[] = [];
    const emptied: string[] = [];
    let pauseAt = Date.now() + 15;
    for (const { path } of live) found.add(path);
    for (const path of found) {
      const state = this.#attempt(path, () => this.#absorb(path, true));
      if (state === "missing") missing.push(path);
      else if (state === "emptied") emptied.push(path);
      if (Date.now() > pauseAt) {
        await new Promise((resolve) => setImmediate(resolve));
        if (options.signal?.aborted) return;
        pauseAt = Date.now() + 15;
      }
    }
    if (!this.rootIsPresent()) return;
    for (const path of new Set([...this.#problems.scan.keys(), ...places.keys()])) {
      const message = places.get(path);
      if (!found.has(path)) this.#report(path, message ? [{ path, message }] : []);
    }
    for (const path of new Set([...this.#problems.looks.keys(), ...alike]))
      this.#report(path, alike.has(path) ? [{ path, message: PROBLEMS.similar }] : [], "looks");
    const goneCount = missing.length + emptied.length;
    if (isMany(goneCount, present) && !options.confirmDeletions) {
      const affected = [...missing, ...emptied].slice(0, 5);
      const sample = affected.map(uriOf);
      const titles = affected.map((path) => this.row(path)?.title || basename(path));
      this.#pause({
        reason: "many-deletions",
        count: goneCount,
        sample,
        titles,
        ...(emptied.length > 0 && { emptied: emptied.length }),
      });
      return;
    }
    for (const path of missing) {
      this.#attempt(path, () => {
        if (this.#absorb(path) !== "missing") return;
        const head = this.head(path) as Revision;
        const gone = deletionOf(head, false);
        this.db.transaction(() => {
          const { id } = this.#commit(path, gone, { parent: head.id, merged: null, actor: null });
          this.db.run("UPDATE resources SET disk = ?, writing = NULL WHERE path = ?", id, path);
        });
      });
    }
    for (const path of emptied) this.#attempt(path, () => this.#absorb(path));
    this.#unpause();
    this.#retryBlocked();
    this.#writeLists(new Set([...this.#problems.list.keys(), ...this.#groups()]));
  }

  /** Looks only at the resources these files belong to. Returns false when a full scan is needed. */
  scanFiles(files: Iterable<string>): boolean {
    if (this.paused() || !this.rootIsPresent()) return false;
    const paths = new Set<string>();
    const lists = new Set<string>();
    for (const file of files) {
      const segments = file.split("/");
      let at = "";
      const above = segments.map((name) => (at = this.#addressOf(at, name)));
      if (segments.at(-1) === LIST) lists.add(above.at(-2) ?? "");
      const path = above.find((p) => this.#isResource(p));
      if (path) for (const p of above) if (p === path || this.#isHere(this.row(p))) paths.add(p);
      if (path || segments.at(-1) === LIST) continue;
      if (segments.length > 1) return false;
    }
    for (const path of paths) {
      const state = this.#attempt(path, () => this.#absorb(path, true));
      if (state === "missing" || state === "emptied") return false;
    }
    if (lists.size > 0) this.#writeLists([...this.#groups()].filter((group) => lists.has(group)));
    return true;
  }

  /** The directories that have a generated list. */
  #groups(): Set<string> {
    const rows = this.db.all<{ path: string }>(
      "SELECT path FROM resources WHERE deleted = 0 AND disk IS NOT NULL AND kind != 'system'",
    );
    return new Set(rows.map(({ path }) => path.slice(0, path.lastIndexOf("/"))));
  }

  #isResource(path: string): boolean {
    if (!isResourcePath(path)) return false;
    if (this.row(path)?.disk) return true;
    return fs.existsSync(join(this.dirOf(path), INDEX)) && !this.#overlapping(path);
  }

  paused(): Paused | undefined {
    return this.db.kv<Paused>("paused");
  }

  /** Puts back every file that went missing while deletions were paused. */
  restoreMissing(): void {
    const rows = this.db.all<ResourceRow>(
      "SELECT * FROM resources WHERE deleted = 0 AND kind != 'system'",
    );
    if (!this.rootIsPresent()) {
      // With a new ID, the old directory is not taken for this one when its disk comes back.
      this.db.setKv("rootId", randomId(20));
      this.db.transaction(() => rows.forEach(({ path }) => this.#expectAnyVersion(path)));
      fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
      fs.writeFileSync(join(this.root, MARKER), this.#rootId());
      for (const { path } of rows) this.#settle(path);
      this.#unpause();
      return;
    }
    const missing: string[] = [];
    const emptied: string[] = [];
    for (const { path } of rows) {
      if (!fs.existsSync(this.dirOf(path))) {
        missing.push(path);
        continue;
      }
      const state = this.#attempt(path, () => this.#absorb(path, true));
      if (state === "missing") missing.push(path);
      else if (state === "emptied") emptied.push(path);
    }
    this.db.transaction(() => {
      for (const path of missing) this.#expectNothing(path);
      for (const path of emptied) this.#expectEmptied(path);
    });
    for (const path of [...missing, ...emptied]) this.#settle(path);
    this.#unpause();
  }

  /** Applies a changed disk policy. Files leave this device only when they hold no local change. */
  applyPolicy(policy: DiskPolicy): void {
    const rows = this.db.all<ResourceRow>("SELECT * FROM resources WHERE deleted = 0");
    const states = rows.map(({ path }) => this.#attempt(path, () => this.#absorb(path)));
    this.policy = policy;
    for (const [i, { path }] of rows.entries()) this.#show(path, states[i]);
  }

  rootIsPresent(): boolean {
    try {
      return fs.readFileSync(join(this.root, MARKER), "utf8") === this.#rootId();
    } catch {
      return false;
    }
  }

  #pause(paused: Paused): void {
    if (this.paused()?.reason !== paused.reason) {
      this.notice("paused", null, NOTICES[paused.reason]);
    }
    this.db.setKv("paused", paused);
  }

  #unpause(): void {
    if (!this.paused()) return;
    this.db.setKv("paused", undefined);
    this.db.run("UPDATE notices SET dismissed = 1 WHERE kind = 'paused' AND dismissed = 0");
  }

  /** Writes what waited for a folder with almost the same name, if that is gone now. */
  #retryBlocked(): void {
    for (const [path, [problem]] of [...this.#problems.scan])
      if (problem?.message === PROBLEMS.sameName) this.#attempt(path, () => this.#absorb(path));
  }

  /** Finds directories to look into. `places` gets what there is to say about any others. */
  #findResources(
    path: string,
    found: Set<string>,
    places: Map<string, string>,
    alike: Set<string>,
  ): void {
    const row = path ? this.row(path) : undefined;
    if (row?.disk && !row.deleted) return;
    let entries: fs.Dirent[];
    try {
      const dir = path ? this.dirOf(path) : this.root;
      entries = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => !isIgnored(e.name));
    } catch (error) {
      if (!isGone(error)) places.set(path, notSaved(reasonFor(error)));
      return;
    }
    const hasIndex = path !== "" && entries.some((e) => fold(e.name) === INDEX);
    if (isResourcePath(path)) {
      if (entries.some((e) => !e.isDirectory() && e.name !== LIST)) found.add(path);
      // An index.md above other resources does not make them parts of a new one.
      if (hasIndex && !this.#overlapping(path)) return;
    } else if (hasIndex) places.set(path, PROBLEMS.address);
    const loose: string[] = [];
    const seen = new Map<string, string>();
    for (const entry of entries) {
      const child = this.#addressOf(path, entry.name);
      if (GUIDES.has(child)) continue;
      if (fold(child) === SKILLS) {
        this.#findStrangers(child, places);
        continue;
      }
      if (entry.isFile() && entry.name !== LIST && !isResourcePath(path) && !hasIndex) {
        loose.push(child);
      }
      if (entry.isDirectory()) {
        const looks = appearance(addressKey(entry.name));
        const other = seen.get(looks);
        if (other && other !== child) {
          alike.add(other).add(child);
        }
        seen.set(looks, child);
        const reason =
          addressProblem(child) ??
          (!isSystemPath(child) && addressKey(child.split("/")[1] ?? "") === "system"
            ? REASONS.system
            : null);
        if (reason) places.set(child, notSaved(reason));
        else {
          if (child.endsWith(entry.name.normalize())) this.#spell(child, entry.name);
          this.#findResources(child, found, places, alike);
        }
      } else if (entry.isSymbolicLink()) places.set(child, notSaved(REASONS.link));
    }
    if (loose.length) places.set(loose.length === 1 ? loose[0]! : path || ".", PROBLEMS.loose);
  }

  /** Whatever is in the directory of the skills and does not come from an extension. */
  #findStrangers(path: string, places: Map<string, string>): void {
    // The directory may have been there before, in other letters.
    const written = Object.entries(this.skills()).flatMap(([id, { files }]) =>
      Object.keys(files).map((file) => fold(`${SKILLS}/${id}/${file}`)),
    );
    const known = new Set(written);
    const look = (dir: string) => {
      for (const entry of fs.readdirSync(this.dirOf(dir), { withFileTypes: true })) {
        const child = `${dir}/${entry.name}`;
        if (isIgnored(entry.name) || known.has(fold(child))) continue;
        const isShared = entry.isDirectory() && written.some((file) => isWithin(file, fold(child)));
        if (isShared) look(child);
        else places.set(child, PROBLEMS.skills);
      }
    };
    try {
      if (fs.lstatSync(this.dirOf(path)).isDirectory()) look(path);
      else places.set(path, PROBLEMS.skills);
    } catch (error) {
      if (!isGone(error)) places.set(path, notSaved(reasonFor(error)));
    }
  }

  // Skills

  /** The skills in the context directory, with the hash of each file as Sowuu wrote it. */
  skills(): Record<string, WrittenSkill> {
    return this.db.kv<Record<string, WrittenSkill>>(SKILLS) ?? {};
  }

  setSkills(skills: Record<string, WrittenSkill>): void {
    this.db.setKv(SKILLS, skills);
  }

  /** Moves edits of a skill to `saved-edits`, as with other content from extensions. */
  setSkillEditsAside(id: string, files: Map<string, string>): void {
    this.#setAside(`${SKILLS}/${id}`, files, "read-only");
  }

  /** Writes all lists that would be different now. */
  refreshLists(): void {
    this.#writeLists(this.#groups());
  }

  // Problems

  /** Replaces what is known about one resource. An empty list means that all is well. */
  #report(path: string, problems: Problem[], noticed: Noticed = "scan"): void {
    const before = this.#problems[noticed].get(path) ?? [];
    if (problems.length === 0) this.#problems[noticed].delete(path);
    else this.#problems[noticed].set(path, problems);
    if (JSON.stringify(before) !== JSON.stringify(problems)) this.events.emit("problems");
  }

  /** A problem that sync has with one resource. `null` when it is gone. */
  reportSync(path: string, message: string | null): void {
    this.#report(path, message === null ? [] : [{ path, message }], "sync");
  }

  /** A space that is no longer connected has no problems with a server. */
  forgetSyncProblems(space: string): void {
    for (const path of this.#problems.sync.keys()) {
      if (isWithin(path, space)) this.reportSync(path, null);
    }
  }

  problems(): Problem[] {
    const all = Object.values(this.#problems).flatMap((places) => [...places.values()].flat());
    const byPath = new Map(all.map((p) => [p.path, p]));
    // The first page can cover a whole tree even when every file is in a subdirectory.
    for (const { path, message } of all) {
      if (message !== PROBLEMS.noIndex && message !== PROBLEMS.loose) continue;
      const folder = path.split("/", 3).join("/");
      if (folder === path || !isResourcePath(folder)) continue;
      if (!byPath.has(folder) && !this.row(folder) && !this.#whyNotHere(folder, undefined, true)) {
        byPath.set(folder, { path: folder, message: PROBLEMS.noIndex });
      }
      if (byPath.get(folder)?.message === PROBLEMS.noIndex) byPath.delete(path);
    }
    return [...byPath.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
  }

  /** Works on one resource. A failure is reported and tried again, and does not stop the others. */
  #attempt<T>(path: string, work: () => T): T | undefined {
    try {
      return work();
    } catch (error) {
      this.#report(path, [{ path, message: failure(error) }]);
      this.unfinished.add(path);
      return undefined;
    }
  }

  #isExcluded(path: string): boolean {
    const bare = path.split("/").slice(1).join("/");
    return (this.policy.exclude ?? []).some((p) => isWithin(path, p) || isWithin(bare, p));
  }

  /** Reads a resource directory. Of names that exclude each other, those already `known` count. */
  #read(path: string, known: Iterable<string>): OnDisk {
    const files = new Map<string, FileEntry>();
    const unusable = new Map<string, Reason>();
    const paths: string[] = [];
    // Earlier versions allowed a resource inside another one. Each keeps to its own files.
    const inner = this.#inner(path);
    const walk = (dir: string, prefix: string) => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch (error) {
        if (!isGone(error)) unusable.set(prefix.slice(0, -1), reasonFor(error));
        return;
      }
      const names = new Set(entries.map((e) => e.name));
      for (const entry of entries) {
        if (isIgnored(entry.name)) continue;
        const isIndex = prefix === "" && entry.isFile() && fold(entry.name) === INDEX;
        const name = isIndex ? INDEX : entry.name.normalize("NFC");
        const rel = prefix + name;
        if (name !== entry.name && names.has(name)) {
          unusable.set(prefix + entry.name, REASONS.twin);
          continue;
        }
        this.#spell(`${path}/${rel}`, entry.name);
        if (inner.has(rel)) continue;
        if (entry.isDirectory()) walk(join(dir, entry.name), `${rel}/`);
        else if (entry.isFile()) paths.push(rel);
        else unusable.set(rel, entry.isSymbolicLink() ? REASONS.link : REASONS.unreadable);
      }
    };
    walk(this.dirOf(path), "");

    const first = new Set(known);
    paths.sort((a, b) => Number(first.has(b)) - Number(first.has(a)) || (a < b ? -1 : 1));
    const names = new NameSet();
    for (const rel of paths) {
      const problem = isCopy(rel) ? fileNameProblem(rel) : contentNameProblem(rel);
      let reason = problem ?? names.add(rel);
      try {
        // A generated list is left over from a resource that was inside this one.
        if (basename(rel) === LIST && isGenerated(join(this.dirOf(path), rel))) continue;
        if (!reason) files.set(rel, this.#hash(path, rel));
      } catch (error) {
        if (isDiskFull(error)) throw error;
        reason = reasonFor(error);
      }
      if (reason === REASONS.changing) this.unfinished.add(path);
      if (reason) unusable.set(rel, reason);
    }
    return { files, unusable, inner };
  }

  /** What belongs to other resources: their directories and the lists of them. */
  #inner(path: string): Set<string> {
    const dirs = this.#below(path).map((p) => p.slice(path.length + 1));
    return new Set(dirs.flatMap((dir) => [dir, dir.replace(/[^/]*$/, LIST)]));
  }

  #hash(path: string, rel: string): FileEntry {
    const key = `${path}/${rel}`;
    const file = this.dirOf(key);
    const stat = statKey(file);
    const cached = this.#cached(key);
    if (cached?.stat === stat) {
      const entry = JSON.parse(cached.entry) as FileEntry;
      // The path in it is another one when a former resource is now a part of this one.
      if (this.blobs.missing(entry).length === 0) return { ...entry, path: rel };
    }
    const entry = this.blobs.importFile(rel, file);
    if (statKey(file) !== stat) throw new BusyError(key);
    this.#remember(key, stat, entry);
    return entry;
  }

  /** A skipped file can turn up locally, cut into different pieces. Only its storage changes. */
  /**
   * What somebody writes at the address of a deleted item is theirs, and no source may replace it.
   * Files of the item itself that are put back are that item again.
   */
  #withoutSource(head: Revision | null, files: FileEntry[]): Revision | null {
    if (!head?.deleted || head.kind !== "synced") return head;
    const isBack = this.history(head.path).some(
      (r) => !r.deleted && sameFiles(r.files, sortFiles([...files])),
    );
    if (isBack) return head;
    const { origin: _, ...rest } = head;
    return { ...rest, kind: "authored" };
  }

  #recoverPieces(revision: Revision | null, files: Iterable<FileEntry>): void {
    if (!revision) return;
    const local = new Map<string, FileEntry>();
    for (const file of files) local.set(file.hash, file);
    let changed = false;
    for (const entry of allFiles(revision)) {
      const file = local.get(entry.hash);
      if (!file || isDeepStrictEqual(file.chunks, entry.chunks)) continue;
      if (this.blobs.missing(entry).length === 0 || this.blobs.missing(file).length > 0) continue;
      if (file.chunks) entry.chunks = file.chunks;
      else delete entry.chunks;
      changed = true;
    }
    if (changed) {
      this.db.run(
        "UPDATE revisions SET data = ? WHERE id = ?",
        JSON.stringify(revision),
        revision.id,
      );
    }
  }

  #cached(key: string): { stat: string; entry: string } | undefined {
    return this.db.get("SELECT stat, entry FROM file_cache WHERE path = ?", key);
  }

  // Only cache what a read from disk could tell us. A field can change without touching the file.
  #remember(key: string, stat: string, { path, size, hash, chunks }: FileEntry): void {
    this.db.run(
      "INSERT OR REPLACE INTO file_cache VALUES (?, ?, ?)",
      key,
      stat,
      JSON.stringify({ path, size, hash, chunks }),
    );
  }

  /** The address uses NFC even on a disk where the two spellings are different paths. */
  readonly #spellings = new Map<string, string>();
  #spell(path: string, name: string): void {
    if (path.endsWith("/" + name) || path === name) this.#spellings.delete(path);
    else this.#spellings.set(path, name);
  }

  readonly #directories = new Map<string, { stat: string; names: Map<string, string[]> }>();
  #siblings(dir: string): Map<string, string[]> {
    const stat = statKey(dir);
    const known = this.#directories.get(dir);
    if (known?.stat === stat) return known.names;
    const names = new Map<string, string[]>();
    for (const name of fs.readdirSync(dir)) {
      const key = addressKey(name);
      const same = names.get(key);
      if (same) same.push(name);
      else names.set(key, [name]);
    }
    this.#directories.set(dir, { stat, names });
    return names;
  }

  /**
   * The address of a directory. The first release knew only lowercase names, so one of those stays what it
   * was when somebody capitalises it on a disk where both spellings lead there.
   */
  #addressOf(above: string, name: string): string {
    const at = (part: string) => (above ? `${above}/${part}` : part);
    const own = at(name.normalize());
    const key = addressKey(name);
    if (key === name || !legacy(key)) return own;
    const dir = this.dirOf(above);
    const isOlder = isSameFile(join(dir, name), join(dir, key)) && this.#holds(at(key));
    return isOlder && !this.#holds(own) ? at(key) : own;
  }

  /** Whether the address, or one below it, is on this disk. */
  #holds(path: string): boolean {
    const below = this.db.get(
      `SELECT 1 FROM resources WHERE path > ? || '/' AND path < ? || '0'
         AND deleted = 0 AND disk IS NOT NULL AND kind != 'system' LIMIT 1`,
      path,
      path,
    );
    return below !== undefined || this.#isHere(this.row(path));
  }

  /**
   * Why the directory of a resource cannot be used. A successful lookup can actually be another directory,
   * also under an alias unknown to Unicode. `MOVED` means that it was here, and has another name now.
   */
  #placeProblem(path: string): Reason | typeof MOVED | null {
    let parent = this.root,
      prefix = "";
    if (!fs.existsSync(parent)) return null;
    for (const part of path.split("/")) {
      const above = prefix;
      prefix = prefix ? prefix + "/" + part : part;
      const same = this.#siblings(parent).get(addressKey(part)) ?? [];
      const exact = same.filter((name) => name.normalize() === part);
      const own = exact[0] ?? same.find((name) => this.#addressOf(above, name) === prefix);
      // Commands take a path only as its address has it, and where an older one is capitalised, both lead there.
      const spelling = exact[0] ?? (own ? part : (this.#spellings.get(prefix) ?? part));
      this.#spell(prefix, spelling);
      const dir = join(parent, spelling);
      const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
      if (stat?.isSymbolicLink()) return REASONS.link;
      if (exact.length > 1) return REASONS.double;
      if (own ? this.#addressOf(above, own) !== prefix : same.length || stat) {
        this.#directories.delete(parent);
        if (!this.#wasHere(path)) return REASONS.twin;
        if (!stat) return MOVED;
        const now = same.find((name) => isSameFile(join(parent, name), dir));
        if (now === undefined) return REASONS.twin;
        const rest = path.slice(prefix.length + 1);
        const isElsewhere = this.#isHere(
          this.row([this.#addressOf(above, now), rest].filter(Boolean).join("/")),
        );
        return isElsewhere || (rest && !fs.existsSync(join(parent, now, rest)))
          ? MOVED
          : REASONS.twin;
      }
      parent = dir;
      if (!stat) {
        // The place is free only after the deletion of who had it is recorded. Otherwise a crash while this
        // one is written would leave its files where the other one is looked for.
        const key = addressKey(part);
        const older = above ? `${above}/${key}` : key;
        const isTaken = key !== part && legacy(key) && this.#holds(older) && !this.#wasHere(path);
        return isTaken ? REASONS.twin : null;
      }
      if (!stat.isDirectory()) return REASONS.directory;
    }
    return null;
  }

  #wasHere(path: string): boolean {
    const disk = this.row(path)?.disk;
    return !!disk && !this.revision(disk)!.deleted;
  }

  #diskProblem(path: string): Reason | null {
    const problem = this.#placeProblem(path);
    return problem === MOVED ? REASONS.twin : problem;
  }

  /** The directory, or one above it, is a link. Nothing is read or written through it. */
  isLinked(path: string): boolean {
    const segments = path.split("/");
    return segments.some((_, i) => {
      const dir = this.dirOf(segments.slice(0, i + 1).join("/"));
      return fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
    });
  }

  /** A resource on this disk whose directory contains the given one, or the other way round. */
  #overlapping(path: string): string | undefined {
    const segments = path.split("/");
    const above = segments.slice(0, -1).map((_, i) => segments.slice(0, i + 1).join("/"));
    return above.find((p) => this.#isHere(this.row(p))) ?? this.#below(path)[0];
  }

  #isHere(row: ResourceRow | undefined): boolean {
    return row !== undefined && !row.deleted && row.disk !== null && row.kind !== "system";
  }

  /** Resources on this disk in the directory of the given one. */
  #below(path: string): string[] {
    const rows = this.db.all<ResourceRow>(
      "SELECT * FROM resources WHERE path > ? || '/' AND path < ? || '0'",
      path,
      path,
    );
    return rows.filter((row) => this.#isHere(row)).map((row) => row.path);
  }

  /** Takes in what is on disk for one resource, and finishes writing it where that was interrupted. */
  #absorb(path: string, deferEmpty = false): "ok" | "missing" | "emptied" | "none" {
    const state = this.#takeIn(path, deferEmpty);
    if (state !== "behind") return state;
    this.#settle(path);
    return "ok";
  }

  /** The same after a change that the user did not make here. What they deleted returns with a notice. */
  #show(path: string, state: "ok" | "missing" | "emptied" | "none" | undefined): void {
    if (state !== "missing") this.#settle(path);
    else if (this.row(path)?.writing) this.#attempt(path, () => this.#absorb(path));
  }

  /** Brings the disk to the head. A failure is reported and tried again with the next scan. */
  #settle(path: string): void {
    this.#attempt(path, () => {
      if (this.#write(path, false)) return;
      this.#takeIn(path);
      this.#write(path, true);
    });
  }

  /**
   * Records edits of the files as a new revision. Something that is there but cannot be used counts
   * as unchanged. Returns `behind` when the disk does not show the head yet.
   */
  #takeIn(path: string, deferEmpty = false): "ok" | "missing" | "emptied" | "none" | "behind" {
    const row = this.row(path);
    if (row?.kind === "system") return "ok";
    this.unfinished.delete(path);
    const issue = this.#placeProblem(path);
    if (issue && issue !== MOVED) {
      this.#report(path, [{ path, message: blocked(issue) }]);
      // A crash can come between a deletion and the note that nothing of it is here.
      return row?.deleted && row.writing ? "behind" : "none";
    }
    const before = row?.disk ? (this.revision(row.disk) as Revision) : null;
    const recorded = [...(before?.files ?? [])];
    const { files, unusable, inner }: OnDisk = issue
      ? { files: new Map(), unusable: new Map(), inner: new Set() }
      : this.#read(
          path,
          recorded.map((f) => f.path),
        );
    this.#recoverPieces(before, files.values());
    const isEmpty = files.size === 0 && unusable.size === 0;
    const skipped = new Set(JSON.parse(row?.skipped ?? "[]") as string[]);
    if (row?.deleted && !row.writing) {
      for (const f of this.#neverHere(row, files)) {
        recorded.push(f);
        skipped.add(f.path);
      }
    }
    const hidden = [...unusable.keys(), ...inner];
    const isHidden = (rel: string) => hidden.some((place) => covers(place, rel));
    const gone = recorded.filter(
      ({ path: rel }) => !files.has(rel) && !skipped.has(rel) && !isHidden(rel),
    );
    // A disk that is unplugged looks as if everything had been deleted.
    if (row && (row.writing || isEmpty || gone.length > 0) && !this.rootIsPresent())
      return "behind";
    const problems = [...unusable].map(([rel, reason]) => ({
      path: rel ? `${path}/${rel}` : path,
      message: notSaved(reason),
    }));
    const isNew = !row || (row.deleted === 1 && !row.writing);
    if (isNew || !before) {
      const why = this.#whyNotHere(path, row, files.has(INDEX));
      if (why || (isNew && isEmpty)) {
        const isSilent = isEmpty && why !== PROBLEMS.inside;
        this.#report(path, isSilent ? [] : [{ path, message: why as string }, ...problems]);
        return row?.writing ? "behind" : "none";
      }
    }

    const content = [...files.values()].filter((f) => !isCopy(f.path));
    const head = row ? (this.revision(row.head) as Revision) : null;
    // Whoever wrote a file with the name of one that was never here cannot have changed that one.
    const known = new Set(recorded.map((f) => `${f.hash} ${f.path}`));
    const isUnseen = [...skipped].some((rel) =>
      content.some(
        (f) => !known.has(`${f.hash} ${f.path}`) && (covers(rel, f.path) || covers(f.path, rel)),
      ),
    );
    if (row && head && (row.writing || !before || isUnseen)) {
      this.#report(path, problems);
      this.#mergeUnwritten(row, head, before, files, hidden);
      return "behind";
    }
    const isExcluded = this.#isExcluded(path);
    if (isEmpty && (gone.length > 0 || recorded.length === 0)) {
      this.#report(path, []);
      const isRestored = row && head && this.policy.mirror && !this.#acceptsEdits(row, head);
      return isExcluded || isRestored ? "behind" : "missing";
    }

    const spelling = spellingOf(files.keys());
    const names = new NameSet();
    for (const f of content) names.add(f.path);
    const kept = recorded
      .filter(
        ({ path: rel }) => !files.has(rel) && (rel === INDEX || skipped.has(rel) || isHidden(rel)),
      )
      .map((f) => ({
        entry: { ...f, path: spell(f.path, (key, name) => spelling.get(key) ?? name) },
        isSkipped: skipped.has(f.path),
      }))
      .filter(({ entry }) => names.add(entry.path) === null);
    const snapshot: Snapshot = {
      ...(this.#withoutSource(head, content) ?? { kind: "authored" }),
      deleted: false,
      files: sortFiles(withFileFields(recorded, [...content, ...kept.map((k) => k.entry)])),
      conflicts:
        row && head?.conflicts.length
          ? unresolved(head.conflicts, [...files.keys(), ...hidden], this.#shown(row, before))
          : [],
    };
    const isEditable = !row || !head || isNew || this.#acceptsEdits(row, head);
    const lacksIndex = kept.some(({ entry, isSkipped }) => entry.path === INDEX && !isSkipped);
    if (lacksIndex && isEditable && !unusable.has(INDEX)) {
      problems.push({ path, message: PROBLEMS.indexKept });
    }
    const copies = new Map((head?.conflicts ?? []).flatMap(copyFiles));
    for (const [rel, { hash }] of files) {
      if (isCopy(rel) && copies.get(rel)?.hash !== hash) {
        problems.push({ path: `${path}/${rel}`, message: PROBLEMS.copy });
      }
    }
    const layout = this.#layout(snapshot, inner);
    for (const rel of layout.refused) {
      if (hidden.some((p) => covers(p, rel)) && fs.existsSync(this.dirOf(`${path}/${rel}`)))
        continue;
      problems.push({ path: `${path}/${rel}`, message: PROBLEMS.name });
    }
    this.#report(path, problems);

    const isForeign = (rel: string) => [...inner].some((place) => covers(place, rel));
    const foreign = recorded.map((f) => f.path).filter((rel) => isForeign(rel));
    if (head && sameSnapshot(snapshot, this.#forDisk(head))) {
      if (foreign.some((rel) => !skipped.has(rel))) {
        const all = JSON.stringify([...new Set([...skipped, ...foreign])]);
        this.db.run("UPDATE resources SET skipped = ? WHERE path = ?", all, path);
      }
      // What had no place before may have one now.
      const isComplete = [...skipped].every((rel) => layout.skipped.includes(rel));
      return isExcluded || !isComplete || (lacksIndex && !isEditable) ? "behind" : "ok";
    }
    if (!isEditable) return "behind";
    const beforeIndex = before?.files.find((f) => f.path === INDEX);
    const nowIndex = files.get(INDEX);
    if (deferEmpty && !isExcluded && beforeIndex && beforeIndex.size > 0 && nowIndex?.size === 0) {
      return "emptied";
    }
    const stillSkipped = [...skipped].filter(isCopy);
    for (const { entry, isSkipped } of kept) {
      if (isSkipped || isForeign(entry.path)) stillSkipped.push(entry.path);
    }
    this.#recordDisk(path, snapshot, head?.id ?? null, stillSkipped);
    const isResolved = head?.conflicts.some((copy, i) => snapshot.conflicts[i] !== copy);
    return isExcluded || isResolved ? "behind" : "ok";
  }

  /**
   * The user can put back the directory of a deleted resource, but not the files that this device
   * never had. Those return with it.
   */
  #neverHere(row: ResourceRow, files: Map<string, FileEntry>): FileEntry[] {
    const { parent } = this.revision(row.head) as Revision;
    const before = parent ? (this.revision(parent)?.files ?? []) : [];
    if (!before.some((f) => files.get(f.path)?.hash === f.hash)) return [];
    const isTaken = (rel: string) =>
      [...files.keys()].some((f) => covers(f, rel) || covers(rel, f));
    return before.filter((f) => this.blobs.missing(f).length > 0 && !isTaken(f.path));
  }

  /** Why nothing of a resource is on this disk, or why something there is not taken in. */
  #whyNotHere(path: string, row: ResourceRow | undefined, hasIndex: boolean): string | null {
    const isNew = !row || row.deleted === 1;
    if (this.#isExcluded(path)) return PROBLEMS.excluded;
    if (this.#overlapping(path)) return isNew ? PROBLEMS.above : PROBLEMS.inside;
    if (!isNew) return null;
    if (!row && isSystemPath(path)) return PROBLEMS.system;
    if (!row && this.#isReserved(path)) return PROBLEMS.reserved;
    return hasIndex ? null : PROBLEMS.noIndex;
  }

  #acceptsEdits(row: ResourceRow, head: Revision): boolean {
    return head.kind === "authored" && !(this.policy.mirror && row.head === row.server);
  }

  /**
   * Finds what the user changed while the head was not on the disk yet, and merges it. Only what
   * differs from what Sowuu itself put there counts. What is on disk then becomes the basis for the
   * next edit, so nothing is merged twice while the write has to wait.
   */
  #mergeUnwritten(
    row: ResourceRow,
    head: Revision,
    before: Revision | null,
    files: Map<string, FileEntry>,
    hidden: string[],
  ): void {
    const { path } = head;
    const shown = this.#shown(row, before);
    const wasThere = (rel: string) =>
      shown.get(fold(rel))?.every((entry) => entry !== null) ?? false;
    const isHidden = (rel: string) => hidden.some((place) => covers(place, rel));
    const places = [...shown.values()].flatMap((s) => s.find((entry) => entry) ?? []);
    const isDeleted = files.size === 0 && !places.some((f) => isHidden(f.path));
    if (isDeleted && !head.deleted && places.some((f) => wasThere(f.path))) {
      if (!this.policy.mirror) this.notice("delete-undone", path, NOTICES["delete-undone"]);
      this.#expectNothing(path);
      return;
    }
    if (!this.#acceptsEdits(row, head)) return;

    // `basis` is what the user had in front of them, `ours` what they made of it.
    const current = new Map(head.files.map((f) => [fold(f.path), f.path]));
    const basis: FileEntry[] = [];
    const ours: FileEntry[] = [];
    const seen = new Set<string>();
    let isEdited = false;
    for (const file of files.values()) {
      if (isCopy(file.path)) continue;
      const key = fold(file.path);
      seen.add(key);
      ours.push(file);
      if (isShown(shown, file, current.get(key))) {
        const known = shown.get(key)?.find((f) => f?.hash === file.hash);
        basis.push(known ? { ...known, path: file.path } : file);
      } else {
        isEdited = true;
        // Of two states, the older one: at worst, both texts are kept.
        const edited = shown.get(key)?.[0];
        if (edited) basis.push(edited);
      }
    }
    const waiting = new Set<string>();
    for (const file of places) {
      const key = fold(file.path);
      if (isCopy(file.path) || seen.has(key)) continue;
      if (isHidden(file.path) || file.path === INDEX) {
        waiting.add(key);
        basis.push(file);
        ours.push(file);
      } else if (wasThere(file.path)) {
        basis.push(file);
        isEdited ||= current.has(key);
      }
    }
    const copies = new Map(
      [...(before?.conflicts ?? []), ...head.conflicts].map((copy) => [copy.id, copy]),
    );
    const open = unresolved([...copies.values()], [...files.keys(), ...hidden], shown);
    isEdited ||= head.conflicts.some((copy) => !open.includes(copy));
    if (!isEdited || (head.deleted && !ours.some((f) => f.path === INDEX))) return;

    const names = new NameSet();
    const mine: Revision = {
      ...(before ?? head),
      id: randomId(20),
      parent: before?.id ?? null,
      merged: null,
      device: this.device.id,
      actor: null,
      time: Date.now(),
      deleted: false,
      files: sortFiles(
        withFileFields(
          basis,
          ours.filter((f) => names.add(f.path) === null),
        ),
      ),
      conflicts: open,
    };
    this.db.transaction(() => {
      this.#insertRevision(mine);
      this.#merge({ ...mine, files: basis, conflicts: [...copies.values()] }, mine, head);
      this.db.run("UPDATE resources SET disk = ?, skipped = '[]' WHERE path = ?", mine.id, path);
      for (const key of shown.keys()) if (!waiting.has(key)) this.#setShown(path, key, []);
      // Nobody can see whether these are there, but Sowuu never wrote them. Later they would look deleted.
      for (const [rel, file] of open.flatMap(copyFiles)) {
        if (!wasShown(shown, rel, file) && !files.has(rel)) this.#setShown(path, fold(rel), [null]);
      }
    });
  }

  /** A local comment, so an older device can bring an item back by clearing only goneUpstream. */
  readonly #marked = new Map<string, FileEntry>();

  #forDisk(revision: Snapshot): Snapshot {
    if (revision.kind !== "synced" || !revision.origin?.goneUpstream) return revision;
    const index = revision.files.find((f) => f.path === INDEX);
    if (!index) return revision;
    let marked = this.#marked.get(index.hash);
    if (!marked || this.blobs.missing(marked).length > 0) {
      const content = this.blobs.read(index);
      if (!content) return revision;
      const first = /^\uFEFF?---[ \t]*\r?\n/.exec(content.toString("utf8", 0, 128));
      const comment = `# ${GONE}\n`;
      const start = first ? first[0] + comment : `---\n${comment}---\n`;
      const rest = content.subarray(Buffer.byteLength(first?.[0] ?? ""));
      marked = this.blobs.putFile(INDEX, Buffer.concat([Buffer.from(start), rest]));
      this.#marked.set(index.hash, marked);
    }
    return { ...revision, files: revision.files.map((f) => (f === index ? marked : f)) };
  }

  /** What Sowuu left on the disk, by folded file name, without what it could not write. */
  #shown(row: ResourceRow, before: Revision | null): Map<string, Shown> {
    const skipped = new Set(JSON.parse(row.skipped) as string[]);
    const shown = new Map<string, Shown>();
    for (const [rel, entry] of filesOf(before)) {
      if (!skipped.has(rel)) shown.set(fold(rel), [{ ...entry, path: rel }]);
    }
    // A previous version of Sowuu left the original file here.
    if (before?.origin?.goneUpstream && shown.has(INDEX)) {
      const marked = this.#forDisk(before).files.find((f) => f.path === INDEX);
      if (marked) shown.get(INDEX)!.push(marked);
    }
    const rows = this.db.all<{ file: string; entries: string }>(
      "SELECT file, entries FROM shown WHERE path = ?",
      row.path,
    );
    for (const { file, entries } of rows) shown.set(file, JSON.parse(entries) as Shown);
    return shown;
  }

  #setShown(path: string, file: string, entries: Shown): void {
    if (entries.length === 0) {
      this.db.run("DELETE FROM shown WHERE path = ? AND file = ?", path, file);
      return;
    }
    const sql = "INSERT OR REPLACE INTO shown VALUES (?, ?, ?)";
    this.db.run(sql, path, file, JSON.stringify(entries));
    this.db.run("UPDATE resources SET writing = head WHERE path = ? AND writing IS NULL", path);
  }

  /** The files are absent, and that is known. They will be written again. */
  #expectNothing(path: string): void {
    const row = this.row(path) as ResourceRow;
    const before = row.disk ? this.revision(row.disk) : null;
    for (const file of this.#shown(row, before).keys()) this.#setShown(path, file, [null]);
    this.db.run("UPDATE resources SET writing = head WHERE path = ?", path);
  }

  /** `index.md` on disk is known to be 0 bytes and will be written back from `head`. */
  #expectEmptied(path: string): void {
    const row = this.row(path) as ResourceRow;
    const before = row.disk ? this.revision(row.disk) : null;
    const shown = this.#shown(row, before);
    const key = fold(INDEX);
    const emptyIndex: FileEntry = { path: INDEX, hash: EMPTY_HASH, size: 0 };
    this.#setShown(path, key, [...(shown.get(key) ?? [null]), emptyIndex]);
    this.db.run("UPDATE resources SET writing = head WHERE path = ?", path);
  }

  /**
   * Nobody knows which version the files show, for example on a disk that was away for a while. Only
   * what no version has counts as an edit, and it does not say which version it was made on.
   */
  #expectAnyVersion(path: string): void {
    const possible = new Map<string, Shown>();
    const revisions = this.db.all<{ data: string }>(
      "SELECT data FROM revisions WHERE path = ?",
      path,
    );
    for (const { data } of revisions) {
      const revision = JSON.parse(data) as Revision;
      const disk = this.#forDisk(revision);
      const files = filesOf(revision);
      if (disk !== revision) files.push(...filesOf(disk));
      for (const [rel, entry] of files) {
        const shown = possible.get(fold(rel)) ?? [null];
        if (shown.some((e) => e?.hash === entry.hash && e.path === rel)) continue;
        possible.set(fold(rel), [...shown, { ...entry, path: rel }]);
      }
    }
    for (const [file, shown] of possible) this.#setShown(path, file, shown);
    this.db.run(
      "UPDATE resources SET disk = NULL, skipped = '[]', writing = head WHERE path = ?",
      path,
    );
  }

  /**
   * Changes one file on the disk. It is recorded before and after, so whatever interrupts it, a later
   * look can tell this change from one by the user. `also` is stored in the same step as the record.
   */
  #change(
    path: string,
    shown: Map<string, Shown>,
    rel: string,
    next: FileEntry | null,
    work: () => void,
    also?: () => void,
  ): void {
    const key = fold(rel);
    const before = shown.get(key) ?? [null];
    const record = (entries: Shown, more?: () => void) => {
      this.db.transaction(() => {
        this.#setShown(path, key, entries);
        more?.();
      });
      shown.set(key, entries);
    };
    const after = next && { ...next, path: rel };
    record([...before, after], also);
    try {
      work();
    } catch (error) {
      record(before);
      throw error;
    }
    record([after]);
  }

  #recordDisk(path: string, snapshot: Snapshot, parent: string | null, skipped: string[]): void {
    this.db.transaction(() => {
      const { id } = this.#commit(path, snapshot, { parent, merged: null, actor: null });
      this.#markWritten(path, id, skipped);
    });
  }

  #markWritten(path: string, disk: string | null, skipped: string[]): void {
    this.db.transaction(() => {
      this.db.run("DELETE FROM shown WHERE path = ?", path);
      this.db.run(
        "UPDATE resources SET disk = ?, writing = NULL, skipped = ? WHERE path = ?",
        disk,
        JSON.stringify(skipped),
        path,
      );
    });
  }

  /** Which files of a revision can be on this disk. Conflict copies come first, `index.md` last. */
  #layout({ files, conflicts }: Snapshot, inner: Set<string>) {
    const copies = conflicts.flatMap(copyFiles);
    const index = files.filter((f) => f.path === INDEX);
    const others = files.filter((f) => f.path !== INDEX);
    const names = new NameSet();
    const isTaken = (rel: string) => [...inner].some((place) => covers(place, rel));
    const refused = [
      ...[...index, ...others].filter(
        (f) => isTaken(f.path) || (contentNameProblem(f.path) ?? names.add(f.path)),
      ),
      ...copies.map(([path]) => ({ path })).filter((f) => names.add(f.path)),
    ].map((f) => f.path);
    const wanted = new Map(copies);
    for (const f of [...others, ...index]) wanted.set(f.path, f);
    for (const rel of refused) wanted.delete(rel);
    const absent = [...wanted].filter(([, f]) => this.blobs.missing(f).length > 0);
    for (const [rel] of absent) wanted.delete(rel);
    return { wanted, refused, skipped: [...refused, ...absent.map(([rel]) => rel)] };
  }

  /**
   * Replaces and deletes only files whose content is in the history. Returns false when it meets
   * another one, unless `isFinal`. Then such a file is moved aside.
   */
  #write(path: string, isFinal: boolean): boolean {
    const row = this.row(path) as ResourceRow;
    const head = this.revision(row.head) as Revision;
    if (head.kind === "system") {
      this.#markWritten(path, head.id, []);
      return true;
    }
    // The head stays marked as not written, until the directory is back.
    if (!this.rootIsPresent()) return true;
    const issue = this.#placeProblem(path);
    const before = row.disk ? (this.revision(row.disk) as Revision) : null;
    const isHere = before !== null && !before.deleted;
    if (issue) {
      const isDone = head.deleted && (!isHere || issue === MOVED);
      if (isDone) this.#markWritten(path, null, []);
      this.#report(path, isDone ? [] : [{ path, message: blocked(issue) }]);
      return true;
    }
    const isAway = this.#isExcluded(path) || (!isHere && !!this.#overlapping(path));
    const shown = this.#shown(row, before);
    if (isAway && shown.size === 0) {
      this.#markWritten(path, null, []);
      return true;
    }
    const known = [...shown.values()].flatMap((s) => s.flatMap((entry) => entry?.path ?? []));
    const { files, unusable, inner } = this.#read(path, known);
    this.#recoverPieces(head, files.values());
    const target = isAway ? { ...head, files: [], conflicts: [] } : head;
    const { wanted, skipped } = this.#layout(this.#forDisk(target), inner);

    for (const [rel, reason] of unusable) {
      if (reason === REASONS.twin) continue;
      const affected = [...known, ...wanted.keys()].filter((p) => covers(rel, p));
      const isDone = (p: string) =>
        (shown.get(fold(p)) ?? [null]).every((entry) => entry?.hash === wanted.get(p)?.hash);
      if (affected.every(isDone)) {
        for (const p of affected) wanted.delete(p);
      } else if (UNREADABLE.has(reason)) throw new Error(notSaved(reason));
    }
    const stale: string[] = [];
    const edited = new Map<string, string>();
    for (const [rel, file] of files) {
      if (wanted.get(rel)?.hash === file.hash) wanted.delete(rel);
      else if (isShown(shown, file, wanted.get(rel) && rel)) stale.push(rel);
      else if (isCopy(rel) && isOpenConflict(rel, before, target)) wanted.delete(rel);
      else if (isAway && !before) continue;
      else if (!isFinal && !isCopy(rel) && this.#acceptsEdits(row, head)) return false;
      else edited.set(rel, this.dirOf(`${path}/${rel}`));
    }

    const why =
      head.kind === "authored" ? (this.policy.mirror ? "mirror" : "in-the-way") : "read-only";
    this.#setAside(path, edited, why, shown);
    // After a power failure, a file that was replaced must not look like an edit of an older version.
    if (stale.length > 0) this.db.flush();
    for (const rel of stale) {
      if (wanted.has(rel)) continue;
      const file = this.dirOf(`${path}/${rel}`);
      if (!this.#isAsRead(path, rel)) return this.#wasEdited(isFinal);
      this.#change(path, shown, rel, null, () => fs.rmSync(file));
      this.db.run("DELETE FROM file_cache WHERE path = ?", `${path}/${rel}`);
    }
    removeEmptyDirs(this.dirOf(path));
    for (const [rel, entry] of wanted) {
      const target = this.dirOf(`${path}/${rel}`);
      this.#makeDirOf(path, rel, shown);
      const temp = join(dirname(target), `.sowuu-${randomId(8)}.tmp`);
      let isOurs = false;
      try {
        this.blobs.exportFile(entry, temp);
        const current = fs.lstatSync(target, { throwIfNoEntry: false });
        if (current && !current.isFile()) {
          this.#setAside(path, new Map([[rel, target]]), "in-the-way", shown);
        } else if (current && !(stale.includes(rel) && this.#isAsRead(path, rel))) {
          return this.#wasEdited(isFinal);
        }
        const placed = contentKey(temp);
        let stat = "";
        this.#change(path, shown, rel, entry, () => {
          fs.renameSync(temp, target);
          stat = statKey(target);
        });
        isOurs = placed === contentKey(target) && stat === statKey(target);
        if (isOurs) this.#remember(`${path}/${rel}`, stat, { ...entry, path: rel });
        else this.unfinished.add(path);
      } finally {
        fs.rmSync(temp, { force: true });
      }
    }
    this.#markWritten(path, isAway ? null : head.id, skipped);
    if (row.writing || isAway || row.skipped !== JSON.stringify(skipped)) this.#touch(path);
    return true;
  }

  #wasEdited(isFinal: boolean): false {
    if (isFinal) throw new BusyError();
    return false;
  }

  #isAsRead(path: string, rel: string): boolean {
    const key = `${path}/${rel}`;
    const file = this.dirOf(key);
    return fs.existsSync(file) && this.#cached(key)?.stat === statKey(file);
  }

  /** Creates the directories above a file, with the case they have in the history. */
  #makeDirOf(path: string, rel: string, shown: Map<string, Shown>): void {
    const inside = relative(this.dirOf(path), this.dirOf(`${path}/${rel}`))
      .split(sep)
      .slice(0, -1);
    const above = relative(this.root, this.dirOf(path)).split(sep);
    let dir = this.root;
    for (const [i, name] of [...above, ...inside].entries()) {
      if (i >= above.length && fs.existsSync(dir)) {
        const names = fs.readdirSync(dir);
        const twin = names.includes(name) ? null : names.find((n) => fold(n) === fold(name));
        if (twin) fs.renameSync(join(dir, twin), join(dir, name));
      }
      dir = join(dir, name);
      const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
      if (stat?.isDirectory()) continue;
      if (stat) {
        const at = relative(this.dirOf(path), dir) || name;
        const files = new Map([[at.startsWith("..") ? name : at, dir]]);
        this.#setAside(path, files, "in-the-way", shown);
      }
      // Re-reading every sibling after each folder we create makes a first sync quadratic.
      const parent = dirname(dir);
      const known = this.#directories.get(parent);
      const current = known && known.stat === statKey(parent);
      fs.mkdirSync(dir);
      if (known && current) {
        known.names.set(addressKey(name), [name]);
        known.stat = statKey(parent);
      }
    }
  }

  /** Where files that were moved aside are, when there are any. */
  savedEdits(): string | null {
    const dir = join(this.home, ASIDE);
    return fs.existsSync(dir) ? dir : null;
  }

  /** Moves files that are not in the history out of the way, to `saved-edits`. */
  #setAside(
    path: string,
    files: Map<string, string>,
    why: keyof typeof NOTICES,
    shown?: Map<string, Shown>,
  ): void {
    if (files.size === 0) return;
    const dir = join(this.home, ASIDE, ...path.split("/"), randomId(6));
    const isLitter = [...files.values()].every(holdsOnlyIgnored);
    let notice: Notice | undefined;
    // Stored before the file moves, so that a crash cannot leave a move that nobody hears of.
    const tell = () => {
      if (!isLitter) notice ??= this.#addNotice(why, path, NOTICES[why]);
    };
    let moved = 0;
    try {
      for (const [rel, file] of files) {
        const target = join(dir, ...rel.split("/"));
        fs.mkdirSync(dirname(target), { recursive: true });
        const move = () => moveTo(file, target);
        if (shown) this.#change(path, shown, rel, null, move, tell);
        else {
          tell();
          move();
        }
        moved++;
        this.db.run("DELETE FROM file_cache WHERE path = ?", `${path}/${rel}`);
      }
    } catch (error) {
      if (notice && moved === 0) {
        this.db.run("DELETE FROM notices WHERE id = ?", notice.id);
        notice = undefined;
      }
      throw error;
    } finally {
      if (notice) this.events.emit("notice", notice);
    }
  }

  // Bookkeeping

  #commitAndWrite(
    path: string,
    snapshot: Snapshot,
    actor: string | null,
    restoredFrom?: string,
  ): Revision {
    const parent = this.row(path)?.head ?? null;
    const revision = this.#commit(
      path,
      snapshot,
      { parent, merged: null, actor },
      undefined,
      restoredFrom,
    );
    this.#settle(path);
    return revision;
  }

  #commit(
    path: string,
    snapshot: Snapshot,
    meta: Pick<Revision, "parent" | "merged" | "actor">,
    time = Date.now(),
    restoredFrom?: string,
  ): Revision {
    const { mayReturn, wanted, content, ...rest } = snapshot;
    const revision: Revision = {
      ...rest,
      ...(rest.deleted && mayReturn && { mayReturn, ...(wanted && { wanted }) }),
      ...(rest.deleted && content && { content }),
      id: randomId(20),
      path,
      ...(!legacy(path) && { minFormat: 2 }),
      ...meta,
      device: this.device.id,
      time,
    };
    this.db.transaction(() => {
      if (
        !meta.parent &&
        !meta.merged &&
        revision.kind === "authored" &&
        !revision.deleted &&
        this.db.kv(`observed:${path.split("/")[0]}`)
      ) {
        this.db.setKv(`new:${path}`, revision.id);
      }
      this.#insertRevision(revision);
      this.#setHead(revision);
    });
    this.events.emit("commit", revision, restoredFrom);
    return revision;
  }

  #insertRevision(revision: Revision): void {
    if (revision.minFormat === 2) this.db.sql.exec("PRAGMA user_version = 2");
    this.db.run(
      "INSERT OR IGNORE INTO revisions VALUES (?, ?, ?)",
      revision.id,
      revision.path,
      JSON.stringify(revision),
    );
  }

  #indexText(revision: Revision): string | null {
    const entry = revision.files.find((f) => f.path === INDEX);
    if (!entry) return null;
    const content =
      entry.size > MAX_INDEXED ? this.blobs.get(chunksOf(entry)[0]!) : this.blobs.read(entry);
    return content?.subarray(0, MAX_INDEXED).toString("utf8") ?? null;
  }

  /** What an extension read in a file with this content, as in `Extractors`. */
  extractedOf(hash: string): Extraction | null {
    const row = this.db.get<{ key: string; status: string; reason: string | null; pages: string }>(
      `SELECT extractor || ',' || version AS key, status, reason, pages, truncated
       FROM extracted WHERE hash = ?`,
      hash,
    );
    if (!row) return null;
    const { pages, reason, ...rest } = row as typeof row & { truncated: number };
    return {
      ...rest,
      truncated: rest.truncated === 1,
      pages: JSON.parse(pages) as ExtractedPage[],
      ...(reason && { reason }),
    };
  }

  /** The next time that its resources are indexed, search finds the text. */
  saveExtracted(
    hash: string,
    [extractor, version]: readonly [string, string],
    result: ExtractionResult | { status: "timeout" | "error"; reason?: string },
  ): void {
    const { pages = [], truncated = false } = result.status === "ok" ? result : {};
    this.db.run(
      "INSERT OR REPLACE INTO extracted VALUES (?, ?, ?, ?, ?, ?, ?)",
      hash,
      extractor,
      version,
      result.status,
      "reason" in result ? (result.reason ?? null) : null,
      JSON.stringify(pages),
      Number(truncated),
    );
  }

  /** For files that no text is known of without an extension: whether the index has what one said, by path. */
  extractedInIndex(): Map<string, boolean> {
    const rows = this.db.all<{ file: string; known: number }>(
      `SELECT f.path || '/' || (j.value ->> '$.file') AS file, 1 AS known
       FROM search_files f, json_each(f.parts) j
       WHERE instr(f.parts, '"pages"') AND j.value -> '$.pages' IS NOT NULL
       UNION ALL SELECT f.path || '/' || (j.value ->> '$.file'), j.value ->> '$.reason' != 'binary'
       FROM search_files f, json_each(f.omitted) j
       WHERE f.omitted IS NOT NULL
         AND j.value ->> '$.reason' NOT IN ('original', 'missing', 'encoded', 'partial', 'limit')`,
    );
    return new Map(rows.map(({ file, known }) => [file, known === 1]));
  }

  reindex(path: string): void {
    const row = this.row(path);
    const head = row && this.revision(row.head);
    if (row && !row.deleted && row.kind !== "system" && head)
      this.db.transaction(() => this.#index(head, row.title));
  }

  #textForSearch(revision: Revision, body = parse(this.#indexText(revision) ?? "").body) {
    // The words in there are in the page already.
    const files = filesOf(revision).filter(
      ([, entry]) => revision.kind !== "synced" || entry.path !== SAID,
    );
    return indexedText(this.blobs, body, files, (entry) => this.extractedOf(entry.hash));
  }

  /** Other forms of the words of a query that occur somewhere. */
  #variantsFor(terms: readonly string[]): Map<string, string[]> {
    const map = new Map<string, string[]>();
    for (const term of terms.filter(hasForms)) {
      const word = foldSearch(term);
      const rows = this.db.all<{ term: string; doc: number }>(
        "SELECT term, doc FROM search_w_vocab WHERE term >= ? AND term < ? LIMIT 1000",
        ...wordFormRange(word)!,
      );
      map.set(word, pickWordForms(word, rows));
    }
    return map;
  }

  #matching(filter: Filter) {
    const arePairsReady = !this.#indexing && this.db.kv(WORDS_INDEXED) === true;
    const variants = this.#variantsFor(termsOf(filter.query ?? ""));
    return matching(filter, false, this.#dateFor(filter.prefix ?? ""), arePairsReady, variants);
  }

  /** `search` knows words only as they were written. This adds other spellings, pairs of Chinese characters, and names. */
  #indexWords(path: string, head: string, text: ReturnType<typeof indexedText> | null): void {
    this.db.run(
      "DELETE FROM search_w WHERE rowid = (SELECT id FROM search_w_rows WHERE path = ?)",
      path,
    );
    this.db.run("DELETE FROM search_w_rows WHERE path = ?", path);
    if (!text) return;
    const { id, named, meta } = this.db.get<{ id: number; named: string; meta: string }>(
      `SELECT c.id, c.c1 AS named, r.meta FROM search_content c JOIN resources r ON r.path = c.c0
       WHERE c.c0 = ?`,
      path,
    )!;
    const pairs = (of: string) => withCjkBigrams(foldSearch(of));
    // An older Sowuu can have left another resource under this number.
    this.db.run(
      "INSERT OR REPLACE INTO search_w_rows (id, path, head) VALUES (?, ?, ?)",
      id,
      path,
      head,
    );
    this.db.run(
      "INSERT OR REPLACE INTO search_w(rowid, title, body, files, fields) VALUES (?, ?, ?, ?, ?)",
      id,
      pairs(named),
      pairs(text.body),
      foldSearch(fileNamesOf(text.parts, text.omitted)),
      pairs(indexableFields(JSON.parse(meta) as Values)),
    );
  }

  /** File boundaries and the text they refer to change in one transaction. */
  #index(revision: Revision, title: string, body?: string): boolean {
    const { path, deleted, kind, id } = revision;
    const text = deleted || kind === "system" ? null : this.#textForSearch(revision, body);
    const named = title + "\n" + path.slice(path.indexOf("/") + 1);
    if (text) {
      this.db.run(
        "INSERT OR REPLACE INTO search_files VALUES (?, ?, ?, ?, ?)",
        path,
        id,
        text.size,
        text.parts,
        text.omitted,
      );
      // A session may have megabytes of text and only its file boundaries or `said.jsonl` are new.
      if (
        this.db.get(
          "SELECT 1 FROM search_content WHERE c0 = ? AND c1 = ? AND c2 = ?",
          path,
          named,
          text.body,
        )
      ) {
        this.#indexWords(path, id, text);
        return false;
      }
    } else this.db.run("DELETE FROM search_files WHERE path = ?", path);

    // With `WHERE path = ?`, FTS5 would read everything there is, for each resource that changes.
    this.db.run(
      "DELETE FROM search WHERE rowid IN (SELECT id FROM search_content WHERE c0 = ?)",
      path,
    );
    if (text) {
      this.db.run("INSERT INTO search VALUES (?, ?, ?)", path, named, text.body);
      if (body === undefined) this.#links(path, parse(this.#indexText(revision) ?? ""));
    }
    this.#indexWords(path, id, text);
    return true;
  }

  /** Older versions indexed only Markdown. Leave their results available between small batches.
   * Comparing heads, row numbers and sizes also catches what an older program did since the last run. */
  #indexOthers(after = "", changed = 0, unreadable: readonly string[] = []): void {
    if (!this.db.sql.isOpen) return;
    // Earlier stores read 007 as 7 and a day without a time as midnight in UTC.
    const refresh = !this.db.kv("indexed-fields");
    const rows = this.db.all<{
      path: string;
      title: string;
      head: string;
      missing: number;
      numbered: number | null;
      day: string | null;
    }>(
      `SELECT r.path, r.title, r.head,
           (f.head IS NOT r.head
             OR c.c1 IS NOT r.title || char(10) || substr(r.path,instr(r.path,'/')+1)
             OR ((f.omitted IS NOT NULL OR json_array_length(f.parts) > 1) AND f.parts ->> '$[0].names' IS NULL)
             OR f.size IS NOT octet_length(c.c2)
             OR w.id IS NOT c.id OR w.head IS NOT r.head) AS missing,
           CASE WHEN ? THEN EXISTS (SELECT 1 FROM json_tree(r.meta) WHERE type IN ('integer','real')) END AS numbered,
           CASE WHEN ? AND (r.meta ->> '$.date') GLOB '????-??-??' THEN r.meta ->> '$.date' END AS day
       FROM resources r LEFT JOIN search_files f ON f.path = r.path
       LEFT JOIN search_content c ON c.c0 = r.path LEFT JOIN search_w_rows w ON w.path = r.path
       WHERE r.path > ? AND r.deleted = 0 AND r.kind != 'system'
         AND (missing OR numbered OR day IS NOT NULL)
         AND r.path NOT IN (SELECT value FROM json_each(?))
       ORDER BY r.path LIMIT 64`,
      Number(refresh),
      Number(refresh),
      after,
      JSON.stringify(unreadable),
    );
    if (!rows.length) {
      if (unreadable.length) return void setTimeout(() => this.#indexOthers(), 60_000).unref();
      if (refresh) this.db.setKv("indexed-fields", true);
      if (!this.db.kv(WORDS_INDEXED)) this.db.setKv(WORDS_INDEXED, true);
      if (this.#indexing) {
        this.#indexing = false;
        this.events.emit("change", []);
        if (changed >= 64) this.#mergeIndex(-16);
      }
      return;
    }
    this.#indexing = true;
    const until = Date.now() + 10;
    const before = after;
    let current = "";
    try {
      this.db.transaction(() => {
        // An older Sowuu leaves this set when it writes. A reader has nothing else to go by.
        if (this.db.kv(WORDS_INDEXED)) this.db.setKv(WORDS_INDEXED, undefined);
        for (const row of rows) {
          current = row.path;
          if (row.numbered) {
            const text = this.#indexText(this.revision(row.head)!);
            if (text !== null)
              this.db.run(
                "UPDATE resources SET meta = ? WHERE path = ?",
                JSON.stringify(parse(text).meta),
                row.path,
              );
          }
          if (row.day && DAY.test(row.day)) {
            const time = contentTime({ date: row.day });
            if (time !== null)
              this.db.run("UPDATE resources SET updated = ? WHERE path = ?", time, row.path);
          }
          if (row.missing) {
            this.#index(this.revision(row.head)!, row.title);
            changed++;
          }
          after = row.path;
          if (Date.now() >= until) break;
        }
      });
    } catch (error) {
      // The whole batch was rolled back. A full disk needs time, but one file that cannot be read
      // must not keep everything after it out of the search.
      console.error(`Could not index ${current}`, error);
      if ((error as NodeJS.ErrnoException).code === "ERR_SQLITE_ERROR")
        setTimeout(() => this.#indexOthers(), 60_000).unref();
      else setImmediate(() => this.#indexOthers(before, changed, [...unreadable, current]));
      return;
    }
    setImmediate(() => this.#indexOthers(after, changed, unreadable));
  }

  /** Fold the old FTS entries into the new ones a few pages at a time. Merges that
   * only write the commands themselves (two changes) are finished. */
  #mergeIndex(pages: number): void {
    if (!this.db.sql.isOpen) return;
    const changes = () => this.db.get<{ n: number }>("SELECT total_changes() AS n")!.n;
    const before = changes();
    try {
      this.db.run("INSERT INTO search(search, rank) VALUES ('merge', ?)", pages);
      this.db.run("INSERT INTO search_w(search_w, rank) VALUES ('merge', ?)", pages);
    } catch (error) {
      console.error("Could not compact the search index", error);
      return;
    }
    if (changes() > before + 2) setImmediate(() => this.#mergeIndex(16));
  }

  /** The disk is behind from here on. `writing` says so in the same step, whatever happens next. */
  #setHead(revision: Revision, moveTime?: number): void {
    const { path } = revision;
    const doc = parse(this.#indexText(revision) ?? "");
    const row = this.row(path);
    const prev = row ? this.revision(row.head) : null;
    const quiet = prev !== null && isSaidOnly(prev, revision);
    // Whoever looks for something deleted knows its title and not its ID.
    const title =
      revision.deleted && row ? row.title : titleOf(doc, path.split("/").at(-1) as string);
    let dismissed = false;
    this.db.transaction(() => {
      this.db.run(
        `INSERT INTO resources (path, kind, deleted, head, writing, type, title, meta, conflicts, gone, wanted, updated)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (path) DO UPDATE SET kind = excluded.kind, deleted = excluded.deleted,
           head = excluded.head, writing = excluded.writing, title = excluded.title, meta = excluded.meta,
           conflicts = excluded.conflicts, gone = excluded.gone, wanted = excluded.wanted,
           updated = excluded.updated`,
        path,
        revision.kind,
        Number(revision.deleted),
        revision.id,
        revision.id,
        typeOf(path),
        title,
        JSON.stringify(doc.meta),
        revision.conflicts.length,
        Number(revision.origin?.goneUpstream ?? false),
        this.#isWanted(row, revision),
        quiet ? row!.updated : (contentTime(doc.meta) ?? revision.time),
      );
      if (quiet) {
        const last = this.db.get<{ position: number }>(
          "SELECT max(position) AS position FROM moves WHERE path = ? AND revision = ?",
          path,
          revision.id,
        );
        const before =
          last &&
          this.db.get<{ position: number }>(
            "SELECT max(position) AS position FROM moves WHERE path = ? AND revision = ? AND position < ?",
            path,
            prev.id,
            last.position,
          );
        // `max` of nothing is null. Without the earlier move, the new one is all there is.
        if (last?.position && before?.position) {
          this.db.run("DELETE FROM moves WHERE position = ?", last.position);
          this.db.run(
            "UPDATE moves SET revision = ? WHERE position = ?",
            revision.id,
            before.position,
          );
        }
        this.db.run(
          "UPDATE processed SET revision = ? WHERE path = ? AND revision = ?",
          revision.id,
          path,
          prev.id,
        );
      } else if (revision.kind !== "system" && row?.head !== revision.id) {
        // The trigger has the clock of SQLite. Reminders compare this time with ours.
        this.db.run(
          `UPDATE moves SET time = ?
           WHERE position = (SELECT max(position) FROM moves WHERE path = ? AND revision = ?)`,
          moveTime ?? Date.now(),
          path,
          revision.id,
        );
      }
      if (row && row.conflicts > 0 && revision.conflicts.length === 0) {
        dismissed =
          this.db.run(
            "UPDATE notices SET dismissed = 1 WHERE kind = 'kept-both' AND path = ? AND dismissed = 0",
            path,
          ) > 0;
      }
      this.#index(revision, title, doc.body);
      if (row && !row.deleted && revision.deleted) this.#removed++;
      this.#links(path, revision.deleted || revision.kind === "system" ? undefined : doc);
    });
    if (dismissed) this.events.emit("problems");
    this.#touch(path);
  }

  #links(path: string, doc?: ReturnType<typeof parse>) {
    this.db.run("DELETE FROM links WHERE source = ?", path);
    if (!doc) return;
    for (const target of linksIn(`${JSON.stringify(doc.meta)}\n${doc.body}`)) {
      if (target !== path) this.db.run("INSERT OR IGNORE INTO links VALUES (?, ?)", path, target);
    }
  }

  /**
   * The user deleted something in a way that lets it return, or changed their mind. A source that lists
   * only what is new would not mention it, because it did so before.
   */
  #isWanted(row: ResourceRow | undefined, next: Revision): Wanted {
    if (!row || isHeld(next)) return WANTED.no;
    if (isWanted(next)) return WANTED.fromHere;
    const isPulled = next.kind === "synced";
    if (!row.deleted) return next.deleted && isPulled ? WANTED.fromSource : row.wanted;
    const wasHeld = isHeld(this.revision(row.head) as Revision);
    if (next.deleted) return wasHeld ? WANTED.fromSource : row.wanted;
    return isPulled && (wasHeld || row.wanted) ? WANTED.fromSource : WANTED.no;
  }

  notice(kind: string, path: string | null, message: string): void {
    this.events.emit("notice", this.#addNotice(kind, path, message));
  }

  #addNotice(kind: string, path: string | null, message: string): Notice {
    const time = Date.now();
    this.db.run(
      "INSERT INTO notices (time, path, kind, message) VALUES (?, ?, ?, ?)",
      time,
      path,
      kind,
      message,
    );
    const { id } = this.db.get<{ id: number }>("SELECT last_insert_rowid() AS id")!;
    return { id, time, path, kind, message };
  }

  notices(): Notice[] {
    return this.db.all<Notice>(
      "SELECT id, time, path, kind, message FROM notices WHERE dismissed = 0 ORDER BY id DESC LIMIT 200",
    );
  }

  dismissNotice(id: number): void {
    this.db.run("UPDATE notices SET dismissed = 1 WHERE id = ?", id);
  }

  #touch(path: string): void {
    this.#changed.add(path);
    this.#flush ??= setTimeout(() => this.flush(), 50);
  }

  /** Updates the generated lists and tells listeners what changed. */
  flush(): void {
    clearTimeout(this.#flush);
    this.#flush = undefined;
    if (this.#changed.size === 0 || !this.db.sql.isOpen) return;
    const paths = [...this.#changed];
    this.#changed = new Set();
    if (isMany(this.#removed, this.count() + this.#removed)) this.db.setKv(COMPACT, true);
    this.#writeLists(new Set(paths.map((p) => p.slice(0, p.lastIndexOf("/")))));
    this.events.emit("change", paths);
  }

  #writeLists(dirs: Iterable<string>): void {
    if (!this.rootIsPresent()) return;
    for (const dir of dirs) {
      const problems: Problem[] = [];
      try {
        if (!this.#diskProblem(dir)) this.#writeList(dir);
      } catch {
        problems.push({ path: `${dir}/${LIST}`, message: PROBLEMS.list });
      }
      this.#report(dir, problems, "list");
    }
  }

  #writeList(group: string): void {
    const rows = this.db.all<ResourceRow & { effective: number }>(
      `SELECT r.*, ${RESOURCE_TIME} AS effective FROM resources r
       WHERE r.deleted = 0 AND r.disk IS NOT NULL AND r.kind != 'system'
         AND instr(r.path, ? || '/') = 1 AND r.type = ? ORDER BY effective DESC, r.path`,
      group,
      group.split("/").slice(1).join("/"),
    );
    const file = join(this.dirOf(group), LIST);
    const current = fs.lstatSync(file, { throwIfNoEntry: false });
    if (
      current &&
      (!this.#siblings(dirname(file)).get(addressKey(LIST))?.includes(LIST) ||
        current.isDirectory())
    )
      return;
    if (rows.length === 0) {
      if (fs.existsSync(file) && isGenerated(file)) fs.rmSync(file);
      let dir = this.dirOf(group);
      while (dir !== this.root && fs.existsSync(dir) && fs.readdirSync(dir).length === 0) {
        fs.rmdirSync(dir);
        dir = dirname(dir);
      }
      return;
    }
    const items = rows.map((row) => ({ row, meta: JSON.parse(row.meta) as Values }));
    const typeDate = this.#dateFor(group);
    const lines = (typeDate ? inOrder(items, typeDate) : items).map(({ row: r, meta }) => {
      const status = ["status", "assignee", "project"]
        .filter((key) => typeof meta[key] === "string" && meta[key] !== "")
        .map((key) => `${key}: ${meta[key] as string}`);
      if (r.conflicts > 0) status.push("CONFLICT");
      if (r.gone > 0) status.push(GONE);
      const page = relative(dirname(file), this.dirOf(`${r.path}/${INDEX}`)).replaceAll(sep, "/");
      const own = parseDate(meta.date);
      const date =
        dateText(meta, typeDate) ?? (own && !own.hasTime ? localDate(own) : localDay(r.effective));
      const title = r.title.replace(/[[\]\n]/g, " ").slice(0, 160);
      return `- [${title}](${encodePath(page)}) ${[date, ...status].join(" · ")}`;
    });
    if (current && !(current.isFile() && isGenerated(file))) {
      this.#setAside(group, new Map([[LIST, file]]), "in-the-way");
    }
    const skill = this.#skillFor(group);
    const up = "../".repeat(group.split("/").length);
    const guide = skill
      ? `How to work with these: [${skill}](${up}${SKILLS}/${skill}/SKILL.md)\n\n`
      : "";
    const text = `${GENERATED} Edits are overwritten. -->\n# ${group}\n\n${guide}${lines.join("\n")}\n`;
    if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === text) return;
    fs.mkdirSync(dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }

  /** Much was deleted, so the next collection also makes the database smaller. */
  get shouldCompact(): boolean {
    return this.db.kv(COMPACT) === true;
  }

  /**
   * The search index only marks what was deleted, and keeps its text, until it is merged. The file then
   * still has its size, until it is written anew.
   */
  #compact(): void {
    // Without space on the disk this fails, and must not start again and again.
    this.db.setKv(COMPACT, undefined);
    this.#removed = 0;
    this.db.run("INSERT INTO search(search) VALUES ('optimize')");
    this.db.run("INSERT INTO search_w(search_w) VALUES ('optimize')");
    this.db.sql.exec("VACUUM");
  }

  /**
   * For older versions of collected content, keep when it arrived or was deleted. Also keep the last move of each
   * resource in a past answer, as a later part still has to mention it even when its text is gone. The same goes for
   * the first one after a version that is still here, as that one would otherwise be taken for the state from then.
   */
  #forgetMoves(): void {
    this.db.run(
      `DELETE FROM moves WHERE position IN (
         SELECT position FROM (
           SELECT m.position, m.revision, m.deleted, lag(m.deleted) OVER each AS was,
             lag(m.revision) OVER each AS past, lead(m.position) OVER each AS next
           FROM moves m JOIN resources r ON r.path = m.path WHERE r.kind IN ('synced', 'derived')
           WINDOW each AS (PARTITION BY m.path ORDER BY m.position)
         ) m WHERE was IS deleted AND next IS NOT NULL
           AND revision NOT IN (SELECT id FROM revisions)
           AND past NOT IN (SELECT id FROM revisions)
           AND NOT EXISTS (SELECT 1 FROM marks
             WHERE position >= m.position AND position < m.next AND base < m.position)
       )`,
    );
  }

  /**
   * Drops history that nothing needs. Authored resources keep all of it. Synced and derived ones keep
   * the current version, since upstream or their inputs hold the rest.
   */
  collectGarbage(): number {
    const keep = new Set<string>();
    this.db.transaction(() => {
      this.db.run(
        `INSERT OR IGNORE INTO superseded
           SELECT v.id FROM revisions v JOIN resources r ON r.path = v.path
           WHERE r.kind IN ('synced', 'derived') AND json_extract(v.data, '$.kind') IN ('synced', 'derived')
             AND v.id != r.head AND v.id IS NOT r.server
             AND v.id IS NOT r.disk AND v.id IS NOT r.writing AND v.id IS NOT r.inflight`,
      );
      this.db.run("DELETE FROM revisions WHERE id IN (SELECT id FROM superseded)");
      this.#forgetMoves();
      this.versions.collectGarbage();
      for (const { data } of this.db.sql.prepare("SELECT data FROM revisions").iterate()) {
        for (const entry of allFiles(JSON.parse(data as string) as Revision)) {
          for (const hash of chunksOf(entry)) keep.add(hash);
          keep.add(entry.hash);
        }
      }
      // The text of a file goes with its last version.
      for (const { hash } of this.db.all<{ hash: string }>("SELECT hash FROM extracted")) {
        if (!keep.has(hash)) this.db.run("DELETE FROM extracted WHERE hash = ?", hash);
      }
      // An interrupted scan can cache a file before the revision that would keep it exists.
      for (const { path, entry } of this.db.sql
        .prepare("SELECT path, entry FROM file_cache")
        .iterate()) {
        if (chunksOf(JSON.parse(entry as string) as FileEntry).some((hash) => !keep.has(hash))) {
          this.db.run("DELETE FROM file_cache WHERE path = ?", path as string);
        }
      }
    });
    this.#marked.clear();
    const freed = this.blobs.collect(keep);
    if (this.shouldCompact) this.#compact();
    return freed;
  }
}

const termsOf = searchTerms;
const jsonPath = (field: string) => `$.${JSON.stringify(field)}`;

const WORDS_PER_QUERY = 50;

/** Whether everything here has its entry in `search_w`. */
const WORDS_INDEXED = "search-w";

/**
 * What has every word in its title, its text or its fields. The fields are already in `resources`.
 * CROSS JOIN makes SQLite begin with them, before it opens a text.
 * What needs a field for one of the words comes after everything that has them all in the text.
 * Then comes what has them in another spelling (1), and last what has other forms of them (2).
 */
function withWords(
  terms: string[],
  arePairsReady = false,
  variants?: ReadonlyMap<string, readonly string[]>,
): { sql: string; values: string[] } {
  // SQLite limits the depth of an expression. A long query must match every batch, once per resource.
  if (terms.length > WORDS_PER_QUERY) {
    const batches = [];
    for (let i = 0; i < terms.length; i += WORDS_PER_QUERY)
      batches.push(withWords(terms.slice(i, i + WORDS_PER_QUERY), arePairsReady, variants));
    const all = batches.map(({ sql }) => sql).join(" UNION ALL ");
    return {
      sql: `SELECT id, path, max(tier) AS tier, max(score) AS score FROM (${all}) GROUP BY id HAVING count(*) = ${batches.length}`,
      values: batches.flatMap(({ values }) => values),
    };
  }

  const values: string[] = [];
  const and = (sql: string, ...of: string[]) => {
    values.push(...of);
    return sql;
  };
  const quoted = (term: string) => `"${term.replaceAll('"', '""')}"`;
  /** An older Sowuu can rewrite `search` for the same revision, or a failed re-index can leave `search_files` missing. */
  const inWords = (columns: string, words: readonly string[], join: " OR " | " ") =>
    and(
      `SELECT w.id AS id FROM search_w JOIN search_w_rows w ON w.id = search_w.rowid
       JOIN resources r ON r.path = w.path AND r.head = w.head
       JOIN search_content c ON c.id = w.id AND c.c0 = w.path
       JOIN search_files f ON f.path = w.path AND f.head = w.head AND f.size = octet_length(c.c2)
       WHERE search_w MATCH ? AND c.c1 = r.title || char(10) || substr(r.path, instr(r.path, '/') + 1)`,
      `{${columns}} : (${words.map(quoted).join(join)})`,
    );
  // The index works on three-character pieces, so shorter terms need a plain comparison.
  const isShort = (term: string) => /^.{1,2}$/u.test(term);
  const shortInText = (term: string) => {
    if (arePairsReady && isCjkBigram(term)) return `id IN (${inWords("title body", [term], " ")})`;
    return /[a-z]/i.test(term)
      ? and("instr(lower(c1 || char(10) || c2), lower(?))", term)
      : and("(instr(c1, ?) OR instr(c2, ?))", term, term);
  };
  const inText = (term: string) =>
    isShort(term)
      ? shortInText(term)
      : and("id IN (SELECT rowid FROM search WHERE search MATCH ?)", quoted(term));
  // LIKE alone knows neither names from values nor capitals beyond A-Z, but it rules out nearly everything.
  const inFields = (term: string) =>
    and("CASE WHEN r.meta LIKE ? THEN in_fields(r.meta, ?) ELSE 0 END", likeInJson(term), term);

  const long = terms.filter((t) => !isShort(t));
  const indexed = long.length
    ? and(
        `bm25(search, 0, 8, 1) AS score FROM search JOIN search_content ON id = search.rowid
         WHERE search MATCH ?`,
        long.map(quoted).join(" "),
      )
    : "0 AS score FROM search_content WHERE 1";
  const inAll = [
    "SELECT id, c0 AS path, 0 AS tier, " + indexed,
    ...terms.filter(isShort).map(shortInText),
  ];
  const some = terms.map((t) => and("r.meta LIKE ?", likeInJson(t))).join(" OR ");
  const every = terms.map((t) => `(${inFields(t)} OR ${inText(t)})`).join(" AND ");
  const tiers = [
    inAll.join(" AND "),
    `SELECT id, c0 AS path, 0 AS tier, 1 AS score FROM resources r CROSS JOIN search_content ON c0 = r.path
     WHERE (${some}) AND ${every}`,
  ];

  /** Everything with a word in this tier or a better one. Null if the word has nothing to add. */
  const withWord = (term: string, tier: 1 | 2): string | null => {
    const word = foldSearch(term);
    const isPair = isCjkBigram(word);
    if (isShort(term) && !isPair) return null;
    const ways = [];
    // For a single word, the first tier has these already.
    if (terms.length > 1 && !isPair)
      ways.push(and("SELECT rowid AS id FROM search WHERE search MATCH ?", quoted(term)));
    const pieces = word.match(/[\p{L}\p{N}]+/gu) ?? [];
    const num = numberParts(word);
    if (num) {
      const same = "(has_number(c.c1 || char(10) || c.c2, ?) OR in_fields_num(r.meta, ?))";
      if (num.grouped) {
        ways.push(inWords("title body fields", [num.plain], " ") + and(` AND ${same}`, word, word));
      } else {
        ways.push(inWords("title body fields", [word], " OR "));
      }
      ways.push(inWords("title body fields", num.groups, " ") + and(` AND ${same}`, word, word));
      if (word.includes(".") && pieces.length) {
        ways.push(
          inWords("files", pieces, " ") + and(" AND has_file(f.parts, f.omitted, ?)", word),
        );
      }
    } else if (pieces[0] === word) {
      const forms = (tier === 2 && variants?.get(word)) || [];
      ways.push(inWords("title body fields", [word, ...forms], " OR "));
    } else if (/^\p{L}+(?:[-'’]\p{L}+)+$/u.test(word)) {
      const same = "(instr(fold_search(c.c1 || char(10) || c.c2), ?) OR in_fields(r.meta, ?))";
      ways.push(inWords("title body fields", pieces, " ") + and(` AND ${same}`, word, term));
    } else if (word.includes(".") && pieces.length) {
      ways.push(inWords("files", pieces, " ") + and(" AND has_file(f.parts, f.omitted, ?)", word));
    }
    return ways.length ? `SELECT id FROM (${ways.join(" UNION ")})` : null;
  };
  for (const tier of [1, 2] as const) {
    if (tier === 2 && !terms.some((t) => variants?.get(foldSearch(t))?.length)) continue;
    const sets = terms.flatMap((t) => withWord(t, tier) ?? []);
    if (!sets.length) continue;
    const short = terms
      .filter((t) => isShort(t) && !isCjkBigram(foldSearch(t)))
      .map((t) => {
        const text = and("instr(fold_search(c.c1 || char(10) || c.c2), ?)", foldSearch(t));
        return ` AND (${text} OR ${and("in_fields(r.meta, ?)", t)})`;
      });
    tiers.push(
      `SELECT c.id, c.c0 AS path, ${tier} AS tier, 0 AS score FROM (${sets.join(" INTERSECT ")}) d
       JOIN search_content c ON c.id = d.id JOIN resources r ON r.path = c.c0 WHERE 1${short.join("")}`,
    );
  }
  return {
    sql: `SELECT id, path, tier, score, min(tier * 1000000 + score) AS best
          FROM (${tiers.join(" UNION ALL ")}) GROUP BY id`,
    values,
  };
}

const likeInJson = (term: string) =>
  `%${JSON.stringify(/^.{0,100}/u.exec(term)![0])
    .slice(1, -1)
    .replace(/%|[^\0-\x7f]/g, (c) =>
      c === "%" || c.toLowerCase() !== c.toUpperCase() ? "_" : c,
    )}%`;

/** The directory of a resource has another name now, and the one it had is free or leads to that. */
const MOVED = "moved";

/** The part of a query after its columns. `s` has the text, if there are words to look for. */
function matching(
  filter: Filter,
  system = false,
  date?: TypeDate,
  arePairsReady = false,
  variants?: ReadonlyMap<string, readonly string[]>,
) {
  const {
    prefix = "",
    query = "",
    between,
    where = {},
    among = {},
    authored,
    includeGone,
  } = filter;
  const terms = termsOf(query);
  const values: (string | number)[] = [];
  let from = "resources r";
  if (terms.length > 0) {
    const hits = withWords(terms, arePairsReady, variants);
    from = `(${hits.sql}) s JOIN resources r ON r.path = s.path`;
    values.push(...hits.values);
  }
  const conditions = ["r.deleted = 0", system ? "r.kind = 'system'" : "r.kind != 'system'"];
  if (authored) conditions.push("r.kind = 'authored'");
  if (includeGone === false) conditions.push("r.gone = 0");
  const and = (condition: string, ...of: (string | number)[]) => {
    conditions.push(condition);
    values.push(...of);
  };
  if (prefix) and(BELOW, ...Array<string>(4).fill(prefix.normalize()));
  if (between) {
    if (date) {
      and(
        "date_ms(r.meta ->> ?) >= ? AND date_ms(r.meta ->> ?) < ?",
        jsonPath(date.field),
        between[0],
        jsonPath(date.field),
        between[1],
      );
    } else {
      and(`${RESOURCE_TIME} >= ? AND ${RESOURCE_TIME} < ?`, ...between);
    }
  }
  for (const [field, value] of Object.entries(where)) {
    if (value === "")
      and(`NOT EXISTS (SELECT 1 FROM json_each(r.meta, ?) j WHERE ${HAS_VALUE})`, jsonPath(field));
    else
      and(
        `EXISTS (SELECT 1 FROM json_each(r.meta, ?) j WHERE ${VALUE} = ? AND ${HAS_VALUE})`,
        jsonPath(field),
        value,
      );
  }
  for (const [field, allowed] of Object.entries(among)) {
    const places = allowed.map(() => "?").join(", ");
    and(
      `ifnull(r.meta -> ?, 'null') IN (${places})`,
      jsonPath(field),
      ...allowed.map((value) => JSON.stringify(value)),
    );
  }
  return { sql: `FROM ${from} WHERE ${conditions.join(" AND ")}`, values };
}

/** A value of a field as text. A list has several, and each of them counts. */
const VALUE = "CASE WHEN j.type IN ('true', 'false') THEN j.type ELSE CAST(j.value AS TEXT) END";

/** The date as it is written, if it names only a month or a year. */
const COARSE_DATE = `CASE WHEN length(r.meta ->> '$.date') <= 7 AND date_ms(r.meta ->> '$.date') IS NOT NULL
  THEN r.meta ->> '$.date' END`;

/** The members of an object are no values of its field. Only they have names. */
const HAS_VALUE = `j.type NOT IN ('null', 'object', 'array') AND j.value != '' AND typeof(j.key) != 'text'`;

export const BELOW =
  "(r.path = ? OR instr(r.path, ? || '/') = 1 OR r.type = ? OR instr(r.type, ? || '/') = 1)";

/** Whether somebody looks for a deleted resource, and where. */
const WANTED = { no: 0, fromSource: 1, fromHere: 2 } as const;
type Wanted = (typeof WANTED)[keyof typeof WANTED];

const isMany = (deleted: number, all: number) => deleted > Math.max(MASS_DELETE_MIN, all * 0.2);

/** Replacing or restoring content keeps the current resource's fields and open conflicts. */
function edited(
  head: Revision | null,
  { kind, deleted, files, origin }: Omit<Snapshot, "conflicts">,
  mode: "edit" | "restore" = "edit",
): Snapshot {
  const source =
    mode === "restore" && origin ? originSchema.parse(origin) : (origin ?? head?.origin);
  return {
    ...head,
    kind,
    deleted,
    files: withFileFields(head?.files ?? [], files, mode),
    conflicts: head?.conflicts ?? [],
    ...(source && {
      origin: { ...Object.fromEntries(unknownFields("origin", head?.origin)), ...source },
    }),
  };
}

/** A scan can recover the bytes, but only the revision knows the other fields of that content. */
function withFileFields(
  previous: FileEntry[],
  files: FileEntry[],
  mode: "edit" | "restore" = "edit",
): FileEntry[] {
  const match = matchingFile(previous);
  return files.map((file) => {
    const current = match(file);
    if (!current) return file;
    const fields = mode === "edit" ? Object.fromEntries(unknownFields("file", file)) : {};
    return { ...current, path: file.path, ...fields };
  });
}

/** A file changed while it was being read. The next look will see its final content. */
class BusyError extends Error {}

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code ?? "";
const isDenied = (error: unknown) => ["EACCES", "EPERM"].includes(codeOf(error));

const isGone = (error: unknown) => ["ENOENT", "ENOTDIR"].includes(codeOf(error));

/** Reasons for which nobody can tell whether a file was edited. */
const UNREADABLE = new Set<Reason>([REASONS.permission, REASONS.changing, REASONS.unreadable]);

function reasonFor(error: unknown): Reason {
  if (error instanceof BusyError || isGone(error) || codeOf(error) === "EBUSY") {
    return REASONS.changing;
  }
  return isDenied(error) ? REASONS.permission : REASONS.unreadable;
}

function failure(error: unknown): string {
  if (codeOf(error) === "ENAMETOOLONG") return notSaved(REASONS.long);
  if (error instanceof BusyError) return PROBLEMS.busy;
  if (isDiskFull(error)) return PROBLEMS.full;
  return isDenied(error) ? PROBLEMS.denied : (error as Error).message;
}

export function copyName(copy: ConflictCopy): string {
  return `${copy.device}-${copy.id.slice(0, 6)}`;
}

/** Where the files of a conflict copy are in the resource directory. */
function copyFiles(copy: ConflictCopy): [string, FileEntry][] {
  return copy.files.map((f) => [`${CONFLICTS}/${copyName(copy)}/${f.path}`, f]);
}

function wasShown(shown: Map<string, Shown>, rel: string, file: FileEntry): boolean {
  return (
    shown.get(fold(rel))?.every((entry) => entry?.path === rel && entry.hash === file.hash) ?? false
  );
}

function unshownFiles(copy: ConflictCopy, shown: Map<string, Shown>): FileEntry[] {
  return copyFiles(copy).flatMap(([rel, file]) => (wasShown(shown, rel, file) ? [] : [file]));
}

/** Deleting a copy's directory reports a merge of just the files Sowuu put there. */
function unresolved(copies: ConflictCopy[], places: string[], shown: Map<string, Shown>) {
  return copies.flatMap((copy) => {
    if (isInUse(`${CONFLICTS}/${copyName(copy)}`, places)) return [copy];
    return remainingCopy(copy, unshownFiles(copy, shown));
  });
}

/** All files that a revision puts on the disk, with their places in the resource directory. */
export function filesOf(revision: Snapshot | null): [string, FileEntry][] {
  const files = (revision?.files ?? []).map((f): [string, FileEntry] => [f.path, f]);
  return [...files, ...(revision?.conflicts ?? []).flatMap(copyFiles)];
}

/**
 * Whether Sowuu itself put this file there. `target` is the name in the version that is being written,
 * which can differ by case from the one that the content had before.
 */
function isShown(shown: Map<string, Shown>, file: FileEntry, target: string | undefined): boolean {
  const known = shown.get(fold(file.path)) ?? [];
  return known.some(
    (entry) => entry?.hash === file.hash && [entry.path, target].includes(file.path),
  );
}

function isCopy(rel: string): boolean {
  return rel.startsWith(`${CONFLICTS}/`);
}

/** Someone may be merging in this copy, or next to it, until all devices know that it is resolved. */
function isOpenConflict(rel: string, before: Snapshot | null, after: Snapshot): boolean {
  const name = rel.split("/")[1] as string;
  if (after.conflicts.some((c) => copyName(c) === name)) return true;
  const isResolved = before?.conflicts.some((c) => copyName(c) === name);
  return !isResolved && after.conflicts.length > 0;
}

/** Whether something is in a directory, or in its place. */
function isInUse(dir: string, places: string[]): boolean {
  return places.some((rel) => isWithin(rel, dir) || isWithin(dir, rel));
}

/** Whether something at `place` hides the file at `rel`. */
function covers(place: string, rel: string): boolean {
  return isWithin(fold(rel), fold(place));
}

export function removeEmptyDirs(dir: string): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) removeEmptyDirs(join(dir, entry.name));
    else if (/^\.sowuu-\w+\.tmp$/.test(entry.name)) fs.rmSync(join(dir, entry.name));
  }
  if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
}

function holdsOnlyIgnored(file: string): boolean {
  if (isIgnored(basename(file))) return true;
  if (!fs.lstatSync(file).isDirectory()) return false;
  return fs.readdirSync(file).every((name) => holdsOnlyIgnored(join(file, name)));
}

function moveTo(from: string, to: string): void {
  try {
    fs.renameSync(from, to);
  } catch (error) {
    if (codeOf(error) !== "EXDEV") throw error;
    fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true });
    fs.rmSync(from, { recursive: true });
  }
}

/** Why a resource that Sowuu has is not on this disk, and what to do about it. */
function blocked(issue: Reason | typeof MOVED): string {
  return issue === REASONS.twin || issue === MOVED ? PROBLEMS.sameName : notSaved(issue);
}

function isSameFile(one: string, other: string): boolean {
  const [a, b] = [one, other].map((file) =>
    fs.lstatSync(file, { bigint: true, throwIfNoEntry: false }),
  );
  return !!a && !!b && a.ino === b.ino && a.dev === b.dev;
}

function statKey(file: string): string {
  const s = fs.lstatSync(file, { bigint: true });
  return `${s.size}:${s.mtimeNs}:${s.ctimeNs}:${s.ino}`;
}

/** Without the time of the rename itself. */
function contentKey(file: string): string {
  const s = fs.lstatSync(file, { bigint: true });
  return `${s.size}:${s.mtimeNs}:${s.ino}`;
}

/** A day or time without a zone is read anew, because the person can be in another one than when it was saved. */
const RESOURCE_TIME = "coalesce(date_ms(r.meta ->> '$.date'), r.updated)";
/** The same for a row that is here already. */
export const timeOf = (meta: Values, updated: number): number =>
  parseDate(meta.date)?.start ?? updated;

const DAY = /^\d{4}-\d\d-\d\d$/;

/** Sources record when their content happened, which orders lists better than when it was pulled. */
function contentTime(meta: Values): number | null {
  if (typeof meta.date !== "string") return null;
  const parsed = parseDate(meta.date);
  if (parsed) return parsed.start;
  if (DAY.test(meta.date.trim())) return null;
  const time = Date.parse(meta.date);
  return Number.isNaN(time) ? null : time;
}
