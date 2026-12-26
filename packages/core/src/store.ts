import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import { dirname, join } from "node:path";
import type { FileContent, Resource, ResourceSummary, Values } from "@sowuu/sdk";
import { Blobs } from "./blobs.ts";
import { Db } from "./db.ts";
import { linksIn, parse, titleOf } from "./document.ts";
import { mergeRevisions, sortFiles } from "./merge.ts";
import type { MergeNote } from "./merge.ts";
import type { ConflictCopy, FileEntry, Kind, Origin, Revision, Snapshot } from "./model.ts";
import { allFiles, chunksOf, sameSnapshot } from "./model.ts";
import {
  CONFLICTS,
  fileNameProblem,
  INDEX,
  isIgnored,
  isResourcePath,
  isSystemPath,
  isWithin,
  LIST,
  pathOf,
  randomId,
  typeOf,
  uriOf,
} from "./names.ts";
import { README } from "./readme.ts";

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
  /** The directory agents and people work in. */
  root: string;
  /** Sowuu's own data: history, database, settings. */
  home: string;
  device: Device;
  policy?: DiskPolicy;
  /** Whether new directories at this path are reserved for an extension. */
  isReserved?: (path: string) => boolean;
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
  updated: number;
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
}

export interface WriteOptions {
  kind?: Kind;
  actor?: string | null;
  origin?: Origin;
}

interface Found {
  file: string;
  stat: string;
}

const MARKER = ".sowuu";
const MAX_INDEXED = 1_000_000;
/** Fewer disappearances than this are ordinary deletions. */
const MASS_DELETE_MIN = 10;

const NOTES: Record<MergeNote, string> = {
  "kept-both": "Two devices changed the same content. Both versions were kept.",
  "delete-undone": "Deleted here but changed on another device. The changed version was kept.",
  "edit-restored": "Deleted on another device but changed here. The changed version was kept.",
};

/**
 * Resources, their history, and the files that agents see.
 *
 * Work on one resource is synchronous, so nothing in this process can interleave with it. Before a
 * resource's head moves, `#absorb` first records what is on disk; the files can then be replaced
 * without losing an edit.
 */
export class Store {
  readonly db: Db;
  readonly blobs: Blobs;
  readonly root: string;
  readonly home: string;
  readonly device: Device;
  readonly events = new EventEmitter<{ change: [paths: string[]]; notice: [Notice] }>();
  policy: DiskPolicy;
  readonly #isReserved: (path: string) => boolean;
  #scans = 0;
  #changed = new Set<string>();
  #flush: NodeJS.Timeout | undefined;

  constructor(options: StoreOptions) {
    this.root = options.root;
    this.home = options.home;
    this.device = options.device;
    this.policy = options.policy ?? {};
    this.#isReserved = options.isReserved ?? (() => false);
    fs.mkdirSync(this.home, { recursive: true, mode: 0o700 });
    this.db = new Db(join(this.home, "state.db"));
    this.blobs = new Blobs(join(this.home, "blobs"));
    if (this.db.kv("root") !== this.root) this.#adoptRoot();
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
        throw new Error(`${this.root} is not empty. Choose an empty or new directory.`);
      }
      fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
      this.db.setKv("rootId", randomId(20));
      fs.writeFileSync(marker, this.#rootId());
      fs.writeFileSync(join(this.root, "README.md"), README);
    }
    this.db.setKv("root", this.root);
  }

  #rootId(): string {
    return this.db.kv<string>("rootId") ?? "";
  }

  close(): void {
    this.flush();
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

  /** Live resources below a prefix. The prefix may omit the space: `todo` or `personal/todo`. */
  list(
    prefix = "",
    options: { limit?: number; system?: boolean; between?: [from: number, to: number] } = {},
  ): ResourceSummary[] {
    const [from, to] = options.between ?? [0, Number.MAX_SAFE_INTEGER];
    const rows = this.db.all<ResourceRow>(
      `SELECT * FROM resources WHERE deleted = 0 AND (kind = 'system') = ?
         AND (? = '' OR path = ? OR path LIKE ? || '/%' OR type = ? OR type LIKE ? || '/%')
         AND updated >= ? AND updated < ?
       ORDER BY updated DESC, path LIMIT ?`,
      options.system ? 1 : 0,
      ...([prefix, prefix, prefix, prefix, prefix] as const),
      from,
      to,
      options.limit ?? -1,
    );
    return rows.map(summary);
  }

  count(): number {
    const sql = "SELECT count(*) AS n FROM resources WHERE deleted = 0 AND kind != 'system'";
    return this.db.get<{ n: number }>(sql)!.n;
  }

  /** The directories that directly hold resources. */
  groups(): { path: string; count: number }[] {
    return this.db.all(
      `SELECT rtrim(rtrim(path, replace(path, '/', '')), '/') AS path, count(*) AS count
       FROM resources WHERE deleted = 0 AND kind != 'system' GROUP BY 1 ORDER BY 1`,
    );
  }

  /** When content came to be, by local day and type, and what changed last. */
  overview(): {
    first: number | null;
    days: { day: string; type: string; count: number }[];
    latest: {
      uri: string;
      title: string;
      type: string;
      time: number;
      actor: string | null;
      device: string;
    }[];
  } {
    const live = "deleted = 0 AND kind != 'system'";
    const first = this.db.get<{ first: number | null }>(
      `SELECT min(updated) AS first FROM resources WHERE ${live}`,
    );
    const latest = this.db.all<ResourceRow & { data: string }>(
      `SELECT r.path, r.title, r.type, r.updated, v.data FROM resources r JOIN revisions v ON v.id = r.head
       WHERE ${live} ORDER BY r.updated DESC LIMIT 12`,
    );
    return {
      first: first?.first ?? null,
      days: this.db.all(
        `SELECT date(updated / 1000, 'unixepoch', 'localtime') AS day,
           substr(type || '/', 1, instr(type || '/', '/') - 1) AS type, count(*) AS count
         FROM resources WHERE ${live} AND updated > ? GROUP BY 1, 2`,
        Date.now() - 372 * 86_400_000,
      ),
      latest: latest.map(({ path, title, type, updated, data }) => {
        const { actor, device } = JSON.parse(data) as Revision;
        return { uri: uriOf(path), title, type, time: updated, actor, device };
      }),
    };
  }

  conflicted(): ResourceSummary[] {
    const sql = "SELECT * FROM resources WHERE deleted = 0 AND conflicts > 0 ORDER BY path";
    return this.db.all<ResourceRow>(sql).map(summary);
  }

  search(query: string, options: { prefix?: string; limit?: number } = {}) {
    const terms = query.trim().split(/\s+/).filter(Boolean);
    if (terms.length === 0) return [];
    const prefix = options.prefix ?? "";
    const within = `(? = '' OR r.path = ? OR r.path LIKE ? || '/%' OR r.type = ? OR r.type LIKE ? || '/%')`;
    const scope = [prefix, prefix, prefix, prefix, prefix];
    const limit = options.limit ?? 20;
    // The index works on three-character pieces, so shorter terms need a plain comparison.
    const isShort = (term: string) => /^.{1,2}$/u.test(term);
    const long = terms.filter((t) => !isShort(t));
    const short = terms.filter(isShort);
    const shortSql = short.map(() => "AND instr(lower(s.title || s.body), lower(?))").join(" ");
    const match = long.map((t) => `"${t.replaceAll('"', '""')}"`).join(" ");
    const hits =
      long.length > 0
        ? "SELECT path, title, body, bm25(search, 0, 8, 1) AS score FROM search WHERE search MATCH ?"
        : "SELECT path, title, body, 0 AS score FROM search";
    const rows = this.db.all<ResourceRow & { body: string }>(
      `SELECT r.*, s.body AS body FROM (${hits}) s JOIN resources r ON r.path = s.path
       WHERE ${within} ${shortSql} ORDER BY round(s.score), r.updated DESC LIMIT ?`,
      ...(long.length > 0 ? [match] : []),
      ...scope,
      ...short,
      limit,
    );
    return rows.map((r) => ({ ...summary(r), snippet: snippet(r.body, r.title, terms) }));
  }

  read(address: string): Resource | null {
    const path = pathOf(address);
    const row = this.row(path);
    if (!row || row.deleted) return null;
    const head = this.revision(row.head) as Revision;
    const doc = parse(this.#indexText(head) ?? "");
    return {
      ...summary(row),
      meta: doc.meta,
      body: doc.body,
      dir: this.dirOf(path),
      files: head.files.map(({ path: file, size }) => ({ path: file, size })),
    };
  }

  backlinks(path: string): ResourceSummary[] {
    const rows = this.db.all<ResourceRow>(
      `SELECT r.* FROM links l JOIN resources r ON r.path = l.source
       WHERE l.target = ? AND r.deleted = 0 ORDER BY r.updated DESC`,
      path,
    );
    return rows.map(summary);
  }

  dirOf(path: string): string {
    return join(this.root, ...path.split("/"));
  }

  // Changing

  /** Replaces the whole content of a resource. Returns the new head. */
  put(path: string, files: Record<string, FileContent | FileEntry>, options: WriteOptions = {}) {
    if (!isResourcePath(path)) throw new Error(`Not a valid resource path: ${path}`);
    if (!(INDEX in files)) throw new Error("A resource needs an index.md");
    const entries = Object.entries(files).map(([name, content]) => {
      const problem = fileNameProblem(name);
      if (problem) throw new Error(`Cannot store ${name}: ${problem}`);
      if (typeof content === "string") return this.blobs.putFile(name, Buffer.from(content));
      return content instanceof Uint8Array ? this.blobs.putFile(name, content) : content;
    });
    this.#absorb(path);
    const head = this.head(path);
    const kind = options.kind ?? head?.kind ?? "authored";
    if (isSystemPath(path) !== (kind === "system")) throw new Error(`Not allowed: ${path}`);
    const snapshot: Snapshot = {
      kind,
      deleted: false,
      files: sortFiles(entries),
      conflicts: head?.conflicts ?? [],
      ...(options.origin ? { origin: options.origin } : head?.origin && { origin: head.origin }),
    };
    if (head && sameSnapshot(head, snapshot)) return head;
    return this.#commitAndWrite(path, snapshot, options.actor ?? null);
  }

  delete(path: string, actor: string | null = null): void {
    this.#absorb(path);
    const head = this.head(path);
    if (!head || head.deleted) return;
    this.#commitAndWrite(path, { ...head, deleted: true, files: [], conflicts: [] }, actor);
  }

  /** Records whether the item still exists upstream. */
  markGone(path: string, gone = true): void {
    const { origin, deleted } = this.head(path) ?? {};
    if (!origin || deleted || Boolean(origin.goneUpstream) === gone) return;
    this.#absorb(path);
    const { goneUpstream: _, ...rest } = origin;
    const next = gone ? { ...rest, goneUpstream: true } : rest;
    this.#commitAndWrite(path, { ...(this.head(path) as Revision), origin: next }, null);
  }

  /** Makes an earlier revision current again, as a new revision. */
  restore(path: string, revisionId: string, actor: string | null = null): Revision {
    const old = this.revision(revisionId);
    if (!old || old.path !== path) throw new Error("No such revision");
    const missing = old.files.filter((f) => this.blobs.missing(f).length > 0);
    if (missing.length > 0) throw new Error("This revision's content is not on this device");
    this.#absorb(path);
    const conflicts = this.head(path)?.conflicts ?? [];
    return this.#commitAndWrite(path, { ...old, conflicts }, actor);
  }

  /** `ours` keeps the version in place. Otherwise the copy's files replace it. */
  resolveConflict(path: string, conflictId: string, use: "current" | "copy", actor: string | null) {
    this.#absorb(path);
    const head = this.head(path);
    const copy = head?.conflicts.find((c) => c.id === conflictId);
    if (!head || !copy) throw new Error("No such conflict");
    const replaced = new Map(copy.files.map((f) => [f.path, f]));
    const files =
      use === "current"
        ? head.files
        : [...head.files.filter((f) => !replaced.has(f.path)), ...replaced.values()];
    const conflicts = head.conflicts.filter((c) => c.id !== conflictId);
    return this.#commitAndWrite(path, { ...head, files: sortFiles([...files]), conflicts }, actor);
  }

  /** Takes back a revision the server refused, as if it had never been made. */
  undoUnsent(path: string): void {
    const row = this.row(path);
    if (!row?.server || row.server === row.head) return;
    this.#setHead(this.revision(row.server) as Revision);
    this.#checkout(path);
  }

  // Sync

  /** Another space knows nothing of what the previous one accepted. */
  enterSpace(name: string, id: string): void {
    this.db.transaction(() => {
      if (this.db.kv(`space:${name}`) !== id) {
        this.db.run(
          "UPDATE resources SET server = NULL, inflight = NULL WHERE path LIKE ? || '/%'",
          name,
        );
      }
      this.db.setKv(`space:${name}`, id);
    });
  }

  unsent(space: string): ResourceRow[] {
    return this.db.all<ResourceRow>(
      "SELECT * FROM resources WHERE server IS NOT head AND path LIKE ? || '/%'",
      space,
    );
  }

  /** Records the server's latest revision and combines it with local changes. */
  integrate(theirs: Revision): void {
    const { path } = theirs;
    this.#absorb(path);
    const row = this.row(path);
    this.db.transaction(() => {
      this.#insertRevision(theirs);
      if (row && this.#buildsOn(row, theirs.id)) {
        // Our own earlier revision, whose acceptance we had not heard of.
      } else if (!row || row.head === row.server || row.head === theirs.id) {
        this.#setHead(theirs);
      } else {
        const base = row.server ? this.revision(row.server) : null;
        this.#merge(base, this.revision(row.head) as Revision, theirs);
      }
      this.db.run(
        "UPDATE resources SET server = ?, inflight = NULL WHERE path = ?",
        theirs.id,
        path,
      );
    });
    this.#checkout(path);
  }

  /** Makes the combination of both the head, on top of `theirs`. */
  #merge(base: Snapshot | null, ours: Revision, theirs: Revision): void {
    const { path } = theirs;
    const io = {
      read: (entry: FileEntry) => this.blobs.read(entry),
      put: (name: string, content: Buffer) => this.blobs.putFile(name, content),
    };
    const { snapshot, notes } = mergeRevisions(base, ours, theirs, this.device.slug, io);
    if (sameSnapshot(snapshot, theirs)) this.#setHead(theirs);
    else this.#commit(path, snapshot, { parent: theirs.id, merged: ours.id, actor: null });
    for (const note of notes) this.notice(note, path, NOTES[note]);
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

  markAccepted(path: string, revisionId: string): void {
    this.db.run(
      "UPDATE resources SET server = ?, inflight = NULL WHERE path = ?",
      revisionId,
      path,
    );
    this.#touch(path);
  }

  wantsContent(path: string, entry: FileEntry): boolean {
    const { maxFileSize } = this.policy;
    if (this.#isExcluded(path)) return entry.path === INDEX;
    return maxFileSize === undefined || entry.size <= maxFileSize || this.#isPinned(path);
  }

  /** Downloads of large attachments are per resource and stay in effect for later versions. */
  pin(path: string): void {
    this.db.setKv(`pin:${path}`, true);
  }

  #isPinned(path: string): boolean {
    return this.db.kv(`pin:${path}`) === true;
  }

  /** Writes the current version to disk, for example after more content was downloaded. */
  refresh(path: string): void {
    this.#absorb(path);
    if (this.row(path)) this.#checkout(path);
  }

  // Disk

  get scanning(): boolean {
    return this.#scans > 0;
  }

  /** Finds changes made directly in the context directory. */
  async scan(options: { confirmDeletions?: boolean } = {}): Promise<void> {
    this.#scans++;
    try {
      await this.#scan(options);
    } finally {
      this.#scans--;
    }
  }

  async #scan(options: { confirmDeletions?: boolean }): Promise<void> {
    if (!this.#rootIsPresent()) {
      this.#pause({ reason: "root-missing", count: 0, sample: [] });
      return;
    }
    const found = new Set<string>();
    for (const space of this.#subdirs(this.root)) this.#findResources(space, found);
    const live = this.db.all<{ path: string }>(
      "SELECT path FROM resources WHERE deleted = 0 AND kind != 'system' AND (disk IS NOT NULL OR writing IS NOT NULL)",
    );
    const missing: string[] = [];
    let pauseAt = Date.now() + 15;
    for (const path of new Set([...found, ...live.map((r) => r.path)])) {
      if (this.#absorb(path) === "missing") missing.push(path);
      if (Date.now() > pauseAt) {
        await new Promise((resolve) => setImmediate(resolve));
        pauseAt = Date.now() + 15;
      }
    }
    if (!this.#rootIsPresent()) return;
    const many = missing.length > Math.max(MASS_DELETE_MIN, live.length * 0.2);
    if (many && !options.confirmDeletions) {
      const sample = missing.slice(0, 5).map(uriOf);
      this.#pause({ reason: "many-deletions", count: missing.length, sample });
      return;
    }
    for (const path of missing) {
      if (this.#absorb(path) !== "missing") continue;
      const head = this.head(path) as Revision;
      const gone: Snapshot = { ...head, deleted: true, files: [], conflicts: [] };
      this.db.transaction(() => {
        const { id } = this.#commit(path, gone, { parent: head.id, merged: null, actor: null });
        this.db.run("UPDATE resources SET disk = ?, writing = NULL WHERE path = ?", id, path);
      });
    }
    this.db.setKv("paused", undefined);
  }

  /** Looks only at the resources these files belong to. Returns false when a full scan is needed. */
  scanFiles(files: Iterable<string>): boolean {
    if (this.paused() || !this.#rootIsPresent()) return false;
    const paths = new Set<string>();
    for (const file of files) {
      const segments = file.split("/");
      let depth = segments.length;
      while (depth > 0 && !this.#isResource(segments.slice(0, depth).join("/"))) depth--;
      if (depth === 0 && segments.length > 1) return false;
      if (depth > 0) paths.add(segments.slice(0, depth).join("/"));
    }
    return [...paths].every((path) => this.#absorb(path) !== "missing");
  }

  #isResource(path: string): boolean {
    if (!isResourcePath(path)) return false;
    return this.row(path) !== undefined || fs.existsSync(join(this.dirOf(path), INDEX));
  }

  paused(): Paused | undefined {
    return this.db.kv<Paused>("paused");
  }

  /** Puts back every file that went missing while deletions were paused. */
  restoreMissing(): void {
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    fs.writeFileSync(join(this.root, MARKER), this.#rootId());
    const rows = this.db.all<ResourceRow>("SELECT * FROM resources WHERE deleted = 0");
    for (const { path } of rows) if (this.#absorb(path) === "missing") this.#checkout(path);
    this.db.setKv("paused", undefined);
  }

  /** Applies a changed disk policy. Files leave this device only when they hold no local change. */
  applyPolicy(policy: DiskPolicy): void {
    const wasExcluded = (path: string) => this.#isExcluded(path);
    const before = this.db.all<ResourceRow>("SELECT * FROM resources WHERE deleted = 0");
    for (const { path } of before) if (!wasExcluded(path)) this.#absorb(path);
    this.policy = policy;
    for (const { path } of before) this.#checkout(path);
  }

  #rootIsPresent(): boolean {
    try {
      return fs.readFileSync(join(this.root, MARKER), "utf8") === this.#rootId();
    } catch {
      return false;
    }
  }

  #pause(paused: Paused): void {
    if (this.paused()?.reason !== paused.reason) {
      const message =
        paused.reason === "root-missing"
          ? `${this.root} is not available. Nothing is treated as deleted.`
          : `${paused.count} resources disappeared at once. Confirm before the deletion is recorded.`;
      this.notice("paused", null, message);
    }
    this.db.setKv("paused", paused);
  }

  #subdirs(dir: string, prefix = ""): string[] {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    return entries
      .filter((e) => e.isDirectory() && !isIgnored(e.name))
      .map((e) => (prefix ? `${prefix}/${e.name}` : e.name));
  }

  #findResources(path: string, found: Set<string>): void {
    const dir = this.dirOf(path);
    if (fs.existsSync(join(dir, INDEX))) {
      if (isResourcePath(path)) found.add(path);
      else {
        this.#problem(path, "Use <space>/<type>/<id> with lowercase letters, digits and hyphens.");
      }
      return;
    }
    if (this.row(path)) return;
    const children = this.#subdirs(dir, path);
    const depth = path.split("/").length;
    if (children.length === 0 && depth >= 3 && fs.readdirSync(dir).some((n) => !isIgnored(n))) {
      if (!fs.existsSync(join(dir, LIST))) this.#problem(path, "Not saved: index.md is missing.");
    }
    for (const child of children) this.#findResources(child, found);
  }

  #problem(path: string, message: string | null): void {
    if (message === null) this.db.run("DELETE FROM problems WHERE path = ?", path);
    else this.db.run("INSERT OR REPLACE INTO problems VALUES (?, ?)", path, message);
  }

  problems(): { path: string; message: string }[] {
    const rows = this.db.all<{ path: string; message: string }>("SELECT * FROM problems");
    return rows.filter((p) => {
      if (fs.existsSync(this.dirOf(p.path))) return true;
      this.#problem(p.path, null);
      return false;
    });
  }

  #isExcluded(path: string): boolean {
    const bare = path.split("/").slice(1).join("/");
    return (this.policy.exclude ?? []).some((p) => isWithin(path, p) || isWithin(bare, p));
  }

  /** Regular files of a resource directory. */
  #files(path: string): { found: Map<string, Found>; problem: string | null } {
    const found = new Map<string, Found>();
    let problem: string | null = null;
    const walk = (dir: string, prefix: string) => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch (error) {
        const { code } = error as NodeJS.ErrnoException;
        if (code === "ENOENT" || code === "ENOTDIR") return;
        throw error;
      }
      const lower = new Map<string, string>();
      for (const entry of entries) {
        if (isIgnored(entry.name)) continue;
        const name = entry.name.normalize("NFC");
        if (name !== entry.name) fs.renameSync(join(dir, entry.name), join(dir, name));
        const rel = prefix + name;
        const twin = lower.get(name.toLowerCase());
        const issue =
          fileNameProblem(rel) ??
          (twin ? `it differs from ${twin} only by case` : null) ??
          (entry.isDirectory() || entry.isFile() ? null : "links are not followed");
        if (issue) {
          problem = `Not saved: ${rel} (${issue})`;
          continue;
        }
        lower.set(name.toLowerCase(), name);
        const file = join(dir, name);
        if (entry.isDirectory()) walk(file, `${rel}/`);
        else found.set(rel, { file, stat: statKey(file) });
      }
    };
    walk(this.dirOf(path), "");
    return { found, problem };
  }

  #hash(path: string, rel: string, found: Found): FileEntry {
    const key = `${path}/${rel}`;
    const cached = this.db.get<{ stat: string; entry: string }>(
      "SELECT stat, entry FROM file_cache WHERE path = ?",
      key,
    );
    if (cached?.stat === found.stat) return JSON.parse(cached.entry) as FileEntry;
    const entry = this.blobs.importFile(rel, found.file);
    if (statKey(found.file) !== found.stat) throw new BusyError(key);
    this.#remember(key, found.stat, entry);
    return entry;
  }

  #remember(key: string, stat: string, entry: FileEntry): void {
    this.db.run(
      "INSERT OR REPLACE INTO file_cache VALUES (?, ?, ?)",
      key,
      stat,
      JSON.stringify(entry),
    );
  }

  /**
   * Records what is on disk for one resource. Afterwards every file there belongs to some revision,
   * so the directory can safely be brought to the head revision.
   */
  #absorb(path: string): "ok" | "missing" | "none" {
    const row = this.row(path);
    if (row?.kind === "system") return "ok";
    if (this.#isExcluded(path) && !row?.disk) return "none";
    const { found, problem } = this.#files(path);
    const copies = new Set<string>();
    for (const rel of found.keys()) {
      const [first, second] = rel.split("/");
      if (first !== CONFLICTS) continue;
      found.delete(rel);
      if (second) copies.add(second);
    }
    if (!row) {
      if (!found.has(INDEX)) return "none";
      if (isSystemPath(path)) {
        this.#problem(path, "Not saved: extensions and settings cannot be changed through files.");
        return "none";
      }
      if (this.#isReserved(path)) {
        this.#problem(path, "Not saved: this location belongs to an extension.");
        return "none";
      }
      this.#problem(path, problem);
      const files = sortFiles([...found].map(([rel, f]) => this.#hash(path, rel, f)));
      const snapshot: Snapshot = { kind: "authored", deleted: false, files, conflicts: [] };
      this.#recordDisk(path, snapshot, null);
      return "ok";
    }

    const head = this.revision(row.head) as Revision;
    const wasOnDisk = row.disk ? (this.revision(row.disk)?.files ?? []) : [];
    if (found.size === 0) {
      if (head.deleted || (!row.disk && !row.writing)) return "none";
      if (row.writing && wasOnDisk.length === 0) {
        // The first write was interrupted. Nobody can have deleted what never appeared.
        this.#checkout(path);
        return "ok";
      }
      return "missing";
    }
    if (!found.has(INDEX) && !row.writing) {
      this.#problem(path, "Changes are not saved while index.md is missing.");
      return "ok";
    }
    this.#problem(path, problem);

    const skipped = new Set(JSON.parse(row.skipped) as string[]);
    const onDisk = new Map([...found].map(([rel, f]) => [rel, this.#hash(path, rel, f)]));
    // Deleting a copy's directory is how files-only tools report that they merged it.
    const unresolved = (from: Snapshot | null) =>
      (from?.conflicts ?? []).filter(
        (c) =>
          copies.has(copyName(c)) ||
          c.files.every((f) => skipped.has(`${CONFLICTS}/${copyName(c)}/${f.path}`)),
      );
    if (row.writing) {
      this.#finishWriting(
        path,
        head,
        row.disk ? this.revision(row.disk) : null,
        onDisk,
        unresolved,
      );
      return "ok";
    }
    const files = [...onDisk.values()];
    for (const f of wasOnDisk) if (skipped.has(f.path) && !onDisk.has(f.path)) files.push(f);
    const conflicts = unresolved(head);
    const snapshot: Snapshot = { ...head, deleted: false, files: sortFiles(files), conflicts };
    if (sameSnapshot(snapshot, head)) return "ok";
    const readOnly = head.kind !== "authored" || (this.policy.mirror && row.head === row.server);
    if (readOnly && !head.deleted) {
      const saved = this.#saveAside(path, head, onDisk);
      if (saved) {
        const why =
          head.kind === "authored" ? "This device only mirrors" : "Synced content is read-only";
        this.notice("edit-reverted", path, `${why}. The edit was moved to ${saved}`);
      }
      this.#checkout(path);
      return "ok";
    }
    this.#recordDisk(path, snapshot, head.id);
    if (conflicts.length !== head.conflicts.length) this.#checkout(path);
    return "ok";
  }

  /**
   * Sowuu stopped while replacing `before` with `head`. Files that match either version are its own
   * work. Anything else was edited since, most likely on top of `before`, and is merged on that basis.
   */
  #finishWriting(
    path: string,
    head: Revision,
    before: Revision | null,
    onDisk: Map<string, FileEntry>,
    unresolved: (from: Snapshot | null) => ConflictCopy[],
  ): void {
    const target = new Map(head.files.map((f) => [f.path, f.hash]));
    const files = new Map((before?.files ?? []).map((f) => [f.path, f]));
    let edited = false;
    for (const [rel, entry] of onDisk) {
      if (entry.hash === target.get(rel) || entry.hash === files.get(rel)?.hash) continue;
      files.set(rel, entry);
      edited = true;
    }
    const conflicts = unresolved(before);
    edited ||= conflicts.length !== (before?.conflicts.length ?? 0);
    if (edited && head.kind === "authored") {
      const ours: Revision = {
        ...(before ?? head),
        id: randomId(20),
        parent: before?.id ?? null,
        merged: null,
        device: this.device.id,
        actor: null,
        time: Date.now(),
        deleted: false,
        files: sortFiles([...files.values()]),
        conflicts,
      };
      this.db.transaction(() => {
        this.#insertRevision(ours);
        this.#merge(before, ours, head);
      });
    }
    this.#checkout(path);
  }

  #recordDisk(path: string, snapshot: Snapshot, parent: string | null): void {
    this.db.transaction(() => {
      const { id } = this.#commit(path, snapshot, { parent, merged: null, actor: null });
      this.db.run("UPDATE resources SET disk = ?, writing = NULL WHERE path = ?", id, path);
    });
  }

  #saveAside(path: string, head: Revision, onDisk: Map<string, FileEntry>): string | null {
    const known = new Map(head.files.map((f) => [f.path, f.hash]));
    const edited = [...onDisk.values()].filter((f) => known.get(f.path) !== f.hash);
    if (edited.length === 0) return null;
    const dir = join(this.home, "saved-edits", ...path.split("/"), randomId(6));
    for (const entry of edited) {
      const target = join(dir, ...entry.path.split("/"));
      fs.mkdirSync(dirname(target), { recursive: true });
      this.blobs.exportFile(entry, target);
    }
    return dir;
  }

  /** Brings the directory to the head revision. Attachments first and `index.md` last. */
  #checkout(path: string): void {
    const row = this.row(path) as ResourceRow;
    const head = this.revision(row.head) as Revision;
    if (head.kind === "system") {
      this.db.run("UPDATE resources SET disk = head WHERE path = ?", path);
      return;
    }
    const dir = this.dirOf(path);
    const excluded = this.#isExcluded(path);
    this.db.run("UPDATE resources SET writing = head WHERE path = ?", path);

    const wanted = new Map<string, FileEntry>();
    const skipped: string[] = [];
    if (!excluded && !head.deleted) {
      const want = (rel: string, entry: FileEntry) => {
        const absent = this.blobs.missing(entry).length > 0;
        if (absent && !this.wantsContent(path, entry)) skipped.push(rel);
        else wanted.set(rel, entry);
      };
      for (const copy of head.conflicts) {
        for (const f of copy.files) want(`${CONFLICTS}/${copyName(copy)}/${f.path}`, f);
      }
      for (const f of head.files) if (f.path !== INDEX) want(f.path, f);
      for (const f of head.files) if (f.path === INDEX) want(f.path, f);
    }

    const { found } = this.#files(path);
    for (const [rel, { file }] of found) {
      if (wanted.has(rel)) continue;
      fs.rmSync(file);
      this.db.run("DELETE FROM file_cache WHERE path = ?", `${path}/${rel}`);
    }
    for (const [rel, entry] of wanted) {
      const current = found.get(rel);
      if (current && this.#hash(path, rel, current).hash === entry.hash) continue;
      const target = join(dir, ...rel.split("/"));
      fs.mkdirSync(dirname(target), { recursive: true });
      const temp = join(dirname(target), `.sowuu-${randomId(8)}.tmp`);
      this.blobs.exportFile(entry, temp);
      fs.renameSync(temp, target);
      this.#remember(`${path}/${rel}`, statKey(target), { ...entry, path: rel });
    }
    this.#removeEmptyDirs(dir);
    this.db.run(
      "UPDATE resources SET disk = ?, writing = NULL, skipped = ? WHERE path = ?",
      excluded ? null : head.id,
      JSON.stringify(skipped),
      path,
    );
  }

  #removeEmptyDirs(dir: string): void {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) this.#removeEmptyDirs(join(dir, entry.name));
      else if (/^\.sowuu-\w+\.tmp$/.test(entry.name)) fs.rmSync(join(dir, entry.name));
    }
    if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
  }

  // Bookkeeping

  #commitAndWrite(path: string, snapshot: Snapshot, actor: string | null): Revision {
    const parent = this.row(path)?.head ?? null;
    const revision = this.#commit(path, snapshot, { parent, merged: null, actor });
    this.#checkout(path);
    return revision;
  }

  #commit(
    path: string,
    { kind, deleted, files, conflicts, origin }: Snapshot,
    meta: Pick<Revision, "parent" | "merged" | "actor">,
  ): Revision {
    const revision: Revision = {
      id: randomId(20),
      path,
      ...meta,
      device: this.device.id,
      time: Date.now(),
      kind,
      deleted,
      files,
      conflicts,
      ...(origin && { origin }),
    };
    this.db.transaction(() => {
      this.#insertRevision(revision);
      this.#setHead(revision);
    });
    return revision;
  }

  #insertRevision(revision: Revision): void {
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

  #setHead(revision: Revision): void {
    const { path } = revision;
    const doc = parse(this.#indexText(revision) ?? "");
    const title = titleOf(doc, path.split("/").at(-1) as string);
    this.db.transaction(() => {
      this.db.run(
        `INSERT INTO resources (path, kind, deleted, head, type, title, meta, conflicts, updated)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (path) DO UPDATE SET kind = excluded.kind, deleted = excluded.deleted,
           head = excluded.head, title = excluded.title, meta = excluded.meta,
           conflicts = excluded.conflicts, updated = excluded.updated`,
        path,
        revision.kind,
        Number(revision.deleted),
        revision.id,
        typeOf(path),
        title,
        JSON.stringify(doc.meta),
        revision.conflicts.length,
        contentTime(doc.meta) ?? revision.time,
      );
      this.db.run("DELETE FROM search WHERE path = ?", path);
      this.db.run("DELETE FROM links WHERE source = ?", path);
      if (revision.deleted || revision.kind === "system") return;
      this.db.run("INSERT INTO search VALUES (?, ?, ?)", path, title, doc.body);
      for (const target of linksIn(`${JSON.stringify(doc.meta)}\n${doc.body}`)) {
        if (target !== path) this.db.run("INSERT OR IGNORE INTO links VALUES (?, ?)", path, target);
      }
    });
    this.#touch(path);
  }

  notice(kind: string, path: string | null, message: string): void {
    const time = Date.now();
    this.db.run(
      "INSERT INTO notices (time, path, kind, message) VALUES (?, ?, ?, ?)",
      time,
      path,
      kind,
      message,
    );
    const { id } = this.db.get<{ id: number }>("SELECT last_insert_rowid() AS id")!;
    this.events.emit("notice", { id, time, path, kind, message });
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
    if (this.#changed.size === 0) return;
    const paths = [...this.#changed];
    this.#changed = new Set();
    if (this.#rootIsPresent()) {
      for (const dir of new Set(paths.map((p) => p.slice(0, p.lastIndexOf("/")))))
        this.#writeList(dir);
    }
    this.events.emit("change", paths);
  }

  #writeList(group: string): void {
    const rows = this.db.all<ResourceRow>(
      `SELECT * FROM resources WHERE deleted = 0 AND disk IS NOT NULL AND kind != 'system'
         AND path LIKE ? || '/%' AND type = ? ORDER BY updated DESC, path`,
      group,
      group.split("/").slice(1).join("/"),
    );
    const file = join(this.dirOf(group), LIST);
    if (rows.length === 0) {
      fs.rmSync(file, { force: true });
      let dir = this.dirOf(group);
      while (dir !== this.root && fs.existsSync(dir) && fs.readdirSync(dir).length === 0) {
        fs.rmdirSync(dir);
        dir = dirname(dir);
      }
      return;
    }
    const lines = rows.map((r) => {
      const meta = JSON.parse(r.meta) as Values;
      const status = ["status", "assignee", "project"]
        .filter((key) => typeof meta[key] === "string" && meta[key] !== "")
        .map((key) => `${key}: ${meta[key] as string}`);
      if (r.conflicts > 0) status.push("CONFLICT");
      const id = r.path.slice(group.length + 1);
      const date = localDate(r.updated);
      const title = r.title.replace(/[[\]\n]/g, " ").slice(0, 160);
      return `- [${title}](${id}/${INDEX}) ${[date, ...status].join(" · ")}`;
    });
    const text = `<!-- Generated by Sowuu. Edits are overwritten. -->\n# ${group}\n\n${lines.join("\n")}\n`;
    if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === text) return;
    fs.mkdirSync(dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }

  /**
   * Drops history that nothing needs. Authored resources keep all of it. Synced and derived ones keep
   * the current version, since upstream or their inputs hold the rest.
   */
  collectGarbage(): number {
    const keep = new Set<string>();
    this.db.transaction(() => {
      this.db.run(
        `DELETE FROM revisions WHERE id IN (
           SELECT v.id FROM revisions v JOIN resources r ON r.path = v.path
           WHERE r.kind IN ('synced', 'derived') AND json_extract(v.data, '$.kind') IN ('synced', 'derived')
             AND v.id != r.head AND v.id IS NOT r.server
             AND v.id IS NOT r.disk AND v.id IS NOT r.writing AND v.id IS NOT r.inflight)`,
      );
      for (const { data } of this.db.sql.prepare("SELECT data FROM revisions").iterate()) {
        for (const entry of allFiles(JSON.parse(data as string) as Revision)) {
          for (const hash of chunksOf(entry)) keep.add(hash);
        }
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
    return this.blobs.collect(keep);
  }
}

/** A file changed while it was being read. The next scan will see its final content. */
export class BusyError extends Error {
  constructor(file: string) {
    super(`${file} is still being written`);
  }
}

export function copyName(copy: ConflictCopy): string {
  return `${copy.device}-${copy.id.slice(0, 6)}`;
}

function statKey(file: string): string {
  const s = fs.lstatSync(file, { bigint: true });
  return `${s.size}:${s.mtimeNs}:${s.ctimeNs}:${s.ino}`;
}

function summary(row: ResourceRow): ResourceSummary {
  return {
    uri: uriOf(row.path),
    type: row.type,
    title: row.title,
    revision: row.head,
    updated: row.updated,
    ...(row.conflicts > 0 && { conflicted: true }),
    meta: JSON.parse(row.meta) as Values,
  };
}

/** Sources record when their content happened, which orders lists better than when it was pulled. */
function contentTime(meta: Values): number | null {
  const time = typeof meta.date === "string" ? Date.parse(meta.date) : Number.NaN;
  return Number.isNaN(time) ? null : time;
}

function localDate(time: number): string {
  const d = new Date(time);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

/** The text around the first match. Most texts begin with their title, which is shown beside it. */
function snippet(text: string, title: string, terms: string[]): string {
  const found = text.slice(0, title.length + 100).indexOf(title);
  const body = found < 0 ? text : text.slice(found + title.length).replace(/^[\s.,;:]+/, "");
  const lower = body.toLowerCase();
  const hits = terms.map((t) => lower.indexOf(t.toLowerCase())).filter((at) => at >= 0);
  const at = hits.length > 0 ? Math.min(...hits) : 0;
  const start = Math.max(0, at - 60);
  const part = body
    .slice(start, at + 140)
    // Marks at the start of a line are layout, not text.
    .replace(/^[ \t]*(#{1,6}|>|[-*+])[ \t]+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  return `${start > 0 ? "…" : ""}${part}${at + 140 < body.length ? "…" : ""}`;
}
