import type { Db } from "./db.ts";
import { fileMoves } from "./merge.ts";
import type { FileEntry, Revision } from "./model.ts";
import { fold } from "./names.ts";

export interface FileChange {
  file: string;
  change: "added" | "changed" | "deleted" | "moved";
  /** Its name before. Only with `moved`. */
  from?: string;
}

export interface Changes {
  changed: number;
  changes: FileChange[];
  /** What happened to each file. Null if that differs. */
  all: FileChange["change"] | null;
}

/** What is known about a version without reading the list of its files. */
export interface Version {
  seq: number;
  id: string;
  time: number;
  device: string;
  actor: string | null;
  deleted: boolean;
  /** It joins what two devices changed. What each of them did is in the versions before it. */
  merged: boolean;
  /** How many files it has. */
  count: number;
}

/** A version in which one file became what it is. */
export interface FileVersion extends Version {
  /** What the file was called from then on. */
  file: string;
  /** `back`: the whole resource was deleted before. */
  change: FileChange["change"] | "back";
  /** Its name before, or after, if it was moved away. */
  other?: string;
  entry: FileEntry | null;
}

interface Row {
  file: string;
  seq: number;
  entry: string | null;
  other: string | null;
}
type Files = Map<string, FileEntry>;
interface VersionRow extends Omit<Version, "deleted" | "merged"> {
  deleted: number;
  merged: number;
}

const COLUMNS = "v.seq, v.id, v.time, v.device, v.actor, v.deleted, v.merged, v.count";
/** The old name of a moved file is no change of its own. */
const IS_CHANGE = "NOT (entry IS NULL AND other IS NOT NULL)";
const PAUSE = 15;

/**
 * Which files each version changed. A revision lists all files of its resource, so reading a long history
 * of a large one would mean to read millions of entries.
 *
 * It follows from the revisions, and is completed when somebody asks. So saving and syncing do not wait for
 * it, and nothing is wrong after an older Sowuu worked with the same data.
 */
export class History {
  readonly #db: Db;
  readonly #running = new Map<string, Promise<void>>();

  constructor(db: Db) {
    this.#db = db;
  }

  /** Lets other work go on in between. The first time, there can be thousands of versions. */
  async complete(path: string): Promise<void> {
    for (let running; (running = this.#running.get(path));) await running;
    const work = this.#complete(path).finally(() => this.#running.delete(path));
    this.#running.set(path, work);
    await work;
  }

  async #complete(path: string): Promise<void> {
    this.#dropIncomplete(path);
    let state: Files | undefined;
    let pauseAt = Date.now() + PAUSE;
    // While this goes on, more can be saved.
    for (let missing; (missing = this.#missing(path)).length > 0;) {
      state ??= this.#state(path);
      let next = this.#revision(missing[0]!.id);
      for (const i of missing.keys()) {
        const revision = next;
        const after = missing[i + 1];
        next = after ? this.#revision(after.id) : null;
        if (revision) this.#add(revision, next, state);
        if (Date.now() < pauseAt) continue;
        await new Promise((resolve) => setImmediate(resolve));
        if (!this.#db.sql.isOpen) return;
        pauseAt = Date.now() + PAUSE;
      }
    }
  }

  #missing(path: string): { id: string }[] {
    return this.#db.all(
      `SELECT id FROM revisions WHERE path = ? AND id NOT IN (SELECT id FROM versions WHERE path = ?)
       ORDER BY rowid`,
      path,
      path,
    );
  }

  /** Each file as the last version that changed it left it. */
  #state(path: string): Files {
    const rows = this.#db.all<{ file: string; entry: string | null }>(
      "SELECT file, entry, max(seq) FROM changed_files WHERE path = ? GROUP BY file",
      path,
    );
    return new Map(
      rows.flatMap(({ file, entry }) =>
        entry === null ? [] : [[file, JSON.parse(entry) as FileEntry] as const],
      ),
    );
  }

  /** What remains after old versions were deleted tells too little: the first has to name all files. */
  #dropIncomplete(path: string): void {
    const gone = this.#db.get(
      `SELECT 1 FROM versions WHERE path = ? AND id NOT IN (SELECT id FROM revisions WHERE path = ?)`,
      path,
      path,
    );
    if (!gone) return;
    this.#db.transaction(() => {
      this.#db.run("DELETE FROM changed_files WHERE path = ?", path);
      this.#db.run("DELETE FROM versions WHERE path = ?", path);
    });
  }

  /** Forgets what was known about resources whose old versions are gone. */
  collectGarbage(): void {
    const gone = this.#db.all<{ path: string }>(
      "SELECT DISTINCT path FROM versions WHERE id NOT IN (SELECT id FROM revisions)",
    );
    for (const { path } of gone) if (!this.#running.has(path)) this.#dropIncomplete(path);
    this.#db.run("DELETE FROM bases WHERE id NOT IN (SELECT id FROM revisions)");
  }

  /** What another device sent is joined with changes made here. `base` is the last version that both knew. */
  noteBase(id: string, base: string): void {
    this.#db.run("INSERT OR REPLACE INTO bases (id, base) VALUES (?, ?)", id, base);
  }

  /** What such a version was made from, as far as this device has it. Not what was here before it arrived. */
  baseOf(id: string): string | null {
    const base = this.#db.get<{ base: string }>(
      "SELECT base FROM bases WHERE id = ? AND base IN (SELECT id FROM revisions)",
      id,
    );
    return base?.base ?? null;
  }

  #add(revision: Revision, next: Revision | null, state: Files): void {
    const { id, path, deleted } = revision;
    // What another device sent stands beside what was changed here, until the merge that follows joins both.
    // An older Sowuu did not note on what it was based.
    const isSide = next?.merged != null && next.parent === id;
    const base = this.baseOf(id) ?? (isSide ? revision.parent : null);
    const parent = base === null ? null : this.#revision(base);
    const before = parent && !parent.deleted ? byPath(parent.files) : state;
    // A deletion concerns all files alike. The version after it is compared with the one before it.
    const rows = deleted ? [] : rowsOf(before, byPath(revision.files));
    this.#db.transaction(() => {
      this.#db.run(
        `INSERT INTO versions (id, path, time, device, actor, deleted, merged, count)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        path,
        revision.time,
        revision.device,
        revision.actor,
        Number(deleted),
        Number(revision.merged !== null),
        revision.files.length,
      );
      const { seq } = this.#db.get<{ seq: number }>("SELECT seq FROM versions WHERE id = ?", id)!;
      for (const { file, entry, other } of rows) {
        this.#db.run(
          "INSERT INTO changed_files (path, file, seq, entry, other) VALUES (?, ?, ?, ?, ?)",
          path,
          file,
          seq,
          entry && JSON.stringify(entry),
          other ?? null,
        );
      }
    });
    for (const { file, entry } of rows) {
      if (entry) state.set(file, entry);
      else state.delete(file);
    }
  }

  #revision(id: string): Revision | null {
    const row = this.#db.get<{ data: string }>("SELECT data FROM revisions WHERE id = ?", id);
    return row ? (JSON.parse(row.data) as Revision) : null;
  }

  /** Newest first. */
  versions(path: string, limit = -1, end = Number.MAX_SAFE_INTEGER): Version[] {
    const rows = this.#db.all<VersionRow>(
      `SELECT ${COLUMNS} FROM versions v WHERE v.path = ? AND v.seq < ? ORDER BY v.seq DESC LIMIT ?`,
      path,
      end,
      limit,
    );
    return rows.map(toVersion);
  }

  version(path: string, id: string): Version {
    this.#seqOf(path, id);
    return toVersion(
      this.#db.get<VersionRow>(`SELECT ${COLUMNS} FROM versions v WHERE v.id = ?`, id)!,
    );
  }

  /** The version that another one changed. */
  before(path: string, { id, seq }: Version): Version | null {
    const base = this.baseOf(id);
    if (base !== null) return this.version(path, base);
    return this.versions(path, 1, seq)[0] ?? null;
  }

  /** The last version that changed a file. */
  lastChange(path: string): Version | null {
    const { seq } = this.#db.get<{ seq: number | null }>(
      "SELECT max(seq) AS seq FROM changed_files WHERE path = ?",
      path,
    )!;
    return seq === null ? null : (this.versions(path, 1, seq + 1)[0] ?? null);
  }

  countOf(path: string): number {
    return this.#db.get<{ n: number }>("SELECT count(*) AS n FROM versions WHERE path = ?", path)!
      .n;
  }

  /** How many versions a list has that ends with this one. */
  countSince(path: string, id: string): number {
    return this.#db.get<{ n: number }>(
      "SELECT count(*) AS n FROM versions WHERE path = ? AND seq >= ?",
      path,
      this.#seqOf(path, id),
    )!.n;
  }

  #seqOf(path: string, id: string): number {
    const row = this.#db.get<{ seq: number }>(
      "SELECT seq FROM versions WHERE id = ? AND path = ?",
      id,
      path,
    );
    if (!row) throw new Error("No such revision");
    return row.seq;
  }

  /** What a version changed: how many files, the first of them, and what it did if that is the same for all. */
  changes(path: string, { seq }: Version, limit = -1): Changes {
    const rows = this.#db.all<Row>(
      `SELECT file, seq, entry, other FROM changed_files
       WHERE seq = ? AND ${IS_CHANGE} ORDER BY file LIMIT ?`,
      seq,
      limit,
    );
    const { n } = this.#db.get<{ n: number }>(
      `SELECT count(*) AS n FROM changed_files WHERE seq = ? AND ${IS_CHANGE}`,
      seq,
    )!;
    const changes = rows.map((row) => this.#change(path, row));
    const kind = changes[0]?.change ?? null;
    let isSame = changes.every(({ change }) => change === kind);
    if (isSame && n > changes.length) {
      const others = this.#db.all<Row>(
        `SELECT file, seq, entry, other FROM changed_files
         WHERE seq = ? AND ${IS_CHANGE} ORDER BY file LIMIT -1 OFFSET ?`,
        seq,
        changes.length,
      );
      isSame = others.every((row) => this.#change(path, row).change === kind);
    }
    return { changed: n, changes, all: isSame ? kind : null };
  }

  /** What a version changed, with each file before and after. */
  entries(path: string, { id, seq }: Version): ChangedFile[] {
    const read = (entry: string | null | undefined) =>
      entry ? (JSON.parse(entry) as FileEntry) : undefined;
    const rows = this.#db.all<Row>(
      `SELECT file, seq, entry, other FROM changed_files WHERE seq = ? AND ${IS_CHANGE} ORDER BY file`,
      seq,
    );
    const base = this.baseOf(id);
    const old = base === null ? null : byPath(this.#revision(base)?.files ?? []);
    return rows.map((row) => {
      const change = this.#change(path, row);
      const name = change.from ?? change.file;
      const before = old ? old.get(name) : read(this.#last(path, name, seq)?.entry);
      return { ...change, before, after: read(row.entry) };
    });
  }

  #last(path: string, file: string, seq: number): { entry: string | null } | undefined {
    return this.#db.get(
      "SELECT entry FROM changed_files WHERE path = ? AND file = ? AND seq < ? ORDER BY seq DESC LIMIT 1",
      path,
      file,
      seq,
    );
  }

  #change(path: string, { file, seq, entry, other }: Row): FileChange {
    return describe(file, entry, other, !!this.#last(path, file, seq)?.entry);
  }

  /** The name as it was written, if only its case differs. Null if no version has such a file. */
  nameOf(path: string, file: string): string | null {
    if (this.#last(path, file, Number.MAX_SAFE_INTEGER)?.entry) return file;
    const names = this.#db.all<{ file: string }>(
      "SELECT file, max(seq) AS seq FROM changed_files WHERE path = ? GROUP BY file ORDER BY seq DESC, entry IS NULL",
      path,
    );
    return names.find((known) => fold(known.file) === fold(file))?.file ?? null;
  }

  /** Whether some version had files in this directory. */
  hasDir(path: string, dir: string): boolean {
    const names = this.#db.all<{ file: string }>(
      "SELECT DISTINCT file FROM changed_files WHERE path = ?",
      path,
    );
    return names.some(({ file }) => fold(file).startsWith(`${fold(dir)}/`));
  }

  /**
   * The versions in which one file changed, newest first. Where it was moved here, they go on with its old name,
   * back to when another file had this one. So a name means one file in each version.
   */
  ofFile(path: string, file: string): FileVersion[] {
    const found = new Map<number, FileVersion>();
    const collect = (name: string, from: number, end: number): void => {
      const rows = this.#db.all<VersionRow & Row>(
        `SELECT ${COLUMNS}, c.file, c.entry, c.other FROM changed_files c JOIN versions v ON v.seq = c.seq
         WHERE c.path = ? AND c.file = ? AND c.seq >= ? AND c.seq < ? ORDER BY c.seq DESC`,
        path,
        name,
        from,
        end,
      );
      for (const [i, row] of rows.entries()) {
        const { entry, other, file: at, ...version } = row;
        const known = found.get(row.seq);
        // Seen from the new name, leaving the old one is the same step.
        if (known?.entry) continue;
        const change = other !== null ? "moved" : this.#change(path, row).change;
        found.set(row.seq, {
          ...toVersion(version),
          file: at,
          change,
          ...(other !== null && { other }),
          entry: entry === null ? null : (JSON.parse(entry) as FileEntry),
        });
        if (entry !== null && other !== null) collect(other, rows[i + 1]?.seq ?? from, row.seq);
        // Follow only the occupant that moved here, not everyone who ever had its former name.
        if (name !== file && (change === "added" || change === "moved")) break;
      }
    };
    collect(file, 0, Number.MAX_SAFE_INTEGER);
    const steps = [...found.values()].toSorted((a, b) => b.seq - a.seq);
    return this.#withDeletions(path, steps);
  }

  /** Adds when the whole resource went away and came back while it had the file. */
  #withDeletions(path: string, found: FileVersion[]): FileVersion[] {
    const turns = this.#db.all<VersionRow>(
      `SELECT ${COLUMNS} FROM (
         SELECT *, lag(deleted, 1, 0) OVER (ORDER BY seq) AS was FROM versions WHERE path = ?
       ) v WHERE v.deleted != v.was`,
      path,
    );
    const added = turns.flatMap((row): FileVersion[] => {
      const version = toVersion(row);
      const last = found.find(({ seq }) => seq <= version.seq);
      if (!last?.entry || last.seq === version.seq) return [];
      const { file, entry } = last;
      return version.deleted
        ? [{ ...version, file, change: "deleted", entry: null }]
        : [{ ...version, file, change: "back", entry }];
    });
    return [...found, ...added].toSorted((a, b) => b.seq - a.seq);
  }

  /**
   * A file in a version: the one that had this name, or else the one that came to have it. `steps` come from
   * `ofFile`. They know the names, and the version itself knows what it has.
   */
  fileIn(
    path: string,
    steps: FileVersion[],
    id: string,
  ): { file: string; entry: FileEntry } | null {
    const seq = this.#seqOf(path, id);
    const files = byPath(this.#revision(id)?.files ?? []);
    const at = steps.findIndex((s) => s.seq <= seq);
    const later = at < 0 ? steps.at(-1) : steps[at - 1];
    const names = [
      steps[0]?.file,
      steps[at]?.file,
      // It was moved only after this version, where it did not change.
      later?.entry && later.change !== "added" ? (later.other ?? later.file) : undefined,
    ];
    const entry = names.map((name) => files.get(name ?? "")).find((found) => found);
    return entry ? { file: entry.path, entry } : null;
  }
}

export const byPath = (files: readonly FileEntry[]): Files =>
  new Map(files.map((f) => [f.path, f]));

const toVersion = (row: VersionRow): Version => ({
  ...row,
  deleted: row.deleted === 1,
  merged: row.merged === 1,
});

interface Changed {
  file: string;
  entry: FileEntry | null;
  other?: string;
}

function rowsOf(before: Files, after: Files): Changed[] {
  const gone = [...before.keys()].filter((file) => !after.has(file));
  // A conflict copy has a place of its own, different from the path of the file it copies.
  const originals = (files: Files, names: string[]) =>
    names.flatMap((file) => (files.get(file)?.path === file ? [files.get(file)!] : []));
  const added = gone.length ? [...after.keys()].filter((file) => !before.has(file)) : [];
  const to = fileMoves(originals(before, gone), originals(after, added));
  const from = new Map([...to].map(([old, now]) => [now, old]));
  const rows: Changed[] = gone.map((file) => ({ file, entry: null, other: to.get(file) }));
  for (const [file, entry] of after) {
    if (before.get(file)?.hash !== entry.hash) rows.push({ file, entry, other: from.get(file) });
  }
  return rows;
}

export interface ChangedFile extends FileChange {
  before?: FileEntry;
  after?: FileEntry;
}

/** The files that differ between two complete versions, by name. */
export function changedFiles(before: Files, after: Files): ChangedFile[] {
  return rowsOf(before, after)
    .filter(({ entry, other }) => entry !== null || other === undefined)
    .map(({ file, entry, other }): ChangedFile => ({
      ...describe(file, entry, other, before.has(file)),
      before: before.get(other ?? file),
      after: entry ?? undefined,
    }))
    .toSorted((a, b) => (a.file < b.file ? -1 : 1));
}

function describe(
  file: string,
  entry: unknown,
  from: string | null | undefined,
  existed: boolean,
): FileChange {
  if (entry === null) return { file, change: "deleted" };
  if (from) return { file, change: "moved", from };
  return { file, change: existed ? "changed" : "added" };
}
