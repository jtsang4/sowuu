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
    const missing = this.#db.all<{ id: string }>(
      `SELECT id FROM revisions WHERE path = ? AND id NOT IN (SELECT id FROM versions WHERE path = ?)
       ORDER BY rowid`,
      path,
      path,
    );
    if (missing.length === 0) return;
    const state = this.#state(path);
    let pauseAt = Date.now() + PAUSE;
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
  }

  #add(revision: Revision, next: Revision | null, state: Files): void {
    const { id, path, deleted } = revision;
    // What another device sent stands beside what was changed here, until the merge that follows joins both.
    const isSide = next?.merged != null && next.parent === id;
    const parent = isSide && revision.parent ? this.#revision(revision.parent) : null;
    const before = parent && !parent.deleted ? filesOf(parent.files) : state;
    // A deletion concerns all files alike. The version after it is compared with the one before it.
    const rows = deleted ? [] : rowsOf(before, filesOf(revision.files));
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
  versions(
    path: string,
    { limit = -1, before }: { limit?: number; before?: string } = {},
    end = before === undefined ? Number.MAX_SAFE_INTEGER : this.#seqOf(path, before),
  ): Version[] {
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

  /** What this device had before a version. */
  before(path: string, { seq }: Version): Version | null {
    return this.versions(path, { limit: 1 }, seq)[0] ?? null;
  }

  /** The last version that changed a file. */
  lastChange(path: string): Version | null {
    const { seq } = this.#db.get<{ seq: number | null }>(
      "SELECT max(seq) AS seq FROM changed_files WHERE path = ?",
      path,
    )!;
    return seq === null ? null : (this.versions(path, { limit: 1 }, seq + 1)[0] ?? null);
  }

  countOf(path: string): number {
    return this.#db.get<{ n: number }>("SELECT count(*) AS n FROM versions WHERE path = ?", path)!
      .n;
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

  /** What a version changed: how many files, and the first of them. */
  changes(path: string, { seq }: Version, limit = -1): { changed: number; changes: FileChange[] } {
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
    return { changed: n, changes: rows.map((row) => this.#change(path, row)) };
  }

  /** What a version changed, with each file before and after. */
  entries(
    path: string,
    { seq }: Version,
  ): (FileChange & { before?: FileEntry; after?: FileEntry })[] {
    const read = (entry: string | null | undefined) =>
      entry ? (JSON.parse(entry) as FileEntry) : undefined;
    const rows = this.#db.all<Row>(
      `SELECT file, seq, entry, other FROM changed_files WHERE seq = ? AND ${IS_CHANGE} ORDER BY file`,
      seq,
    );
    return rows.map((row) => {
      const change = this.#change(path, row);
      const old = this.#last(path, change.from ?? change.file, seq);
      return { ...change, before: read(old?.entry), after: read(row.entry) };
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
    if (entry === null) return { file, change: "deleted" };
    if (other !== null) return { file, change: "moved", from: other };
    return { file, change: this.#last(path, file, seq)?.entry ? "changed" : "added" };
  }

  /** The name as it was written, if only its case differs. Null if no version has such a file. */
  nameOf(path: string, file: string): string | null {
    const has = "SELECT 1 FROM changed_files WHERE path = ? AND file = ? LIMIT 1";
    if (this.#db.get(has, path, file)) return file;
    const names = this.#db.all<{ file: string }>(
      "SELECT file, max(seq) AS seq FROM changed_files WHERE path = ? GROUP BY file ORDER BY seq DESC",
      path,
    );
    return names.find((known) => fold(known.file) === fold(file))?.file ?? null;
  }

  /** The versions in which one file changed, newest first. Goes on with the old name where it was moved. */
  ofFile(path: string, file: string): FileVersion[] {
    const found: FileVersion[] = [];
    const names = new Set<string>();
    let name: string | null = file;
    let end = Number.MAX_SAFE_INTEGER;
    while (name !== null) {
      names.add(name);
      const rows: (VersionRow & Row)[] = this.#db.all(
        `SELECT ${COLUMNS}, c.file, c.entry, c.other FROM changed_files c JOIN versions v ON v.seq = c.seq
         WHERE c.path = ? AND c.file = ? AND c.seq < ? ORDER BY c.seq DESC`,
        path,
        name,
        end,
      );
      name = null;
      for (const row of rows) {
        const { entry, other, file: at, ...version } = row;
        // Seen from the new name, leaving the old one is the same step.
        if (entry === null && other !== null && names.has(other)) continue;
        found.push({
          ...toVersion(version),
          file: at,
          change: entry === null && other !== null ? "moved" : this.#change(path, row).change,
          ...(other !== null && { other }),
          entry: entry === null ? null : (JSON.parse(entry) as FileEntry),
        });
        if (entry === null || other === null) continue;
        name = other;
        end = row.seq;
        break;
      }
    }
    return this.#withDeletions(path, found);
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
   * A file in a version, whatever it was called then. `steps` come from `ofFile`. They know the names, and the
   * version itself knows what it has.
   */
  fileIn(
    path: string,
    steps: FileVersion[],
    id: string,
  ): { file: string; entry: FileEntry } | null {
    const seq = this.#seqOf(path, id);
    const files = filesOf(this.#revision(id)?.files ?? []);
    const names = [steps.find((s) => s.seq <= seq) ?? steps.at(-1), steps[0]];
    const entry = names.map((step) => files.get(step?.file ?? "")).find((found) => found);
    return entry ? { file: entry.path, entry } : null;
  }
}

const filesOf = (files: readonly FileEntry[]): Files => new Map(files.map((f) => [f.path, f]));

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
  const gone = [...before.values()].filter((f) => !after.has(f.path));
  const added = [...after.values()].filter((f) => !before.has(f.path));
  const to = fileMoves(gone, added);
  const from = new Map([...to].map(([old, now]) => [now, old]));
  return [
    ...gone.map(({ path }) => ({ file: path, entry: null, other: to.get(path) })),
    ...[...after.values()]
      .filter((f) => before.get(f.path)?.hash !== f.hash)
      .map((entry) => ({ file: entry.path, entry, other: from.get(entry.path) })),
  ];
}

/** The files that differ between two complete versions, by name. */
export function differences(before: FileEntry[], after: FileEntry[]): FileChange[] {
  const old = filesOf(before);
  return rowsOf(old, filesOf(after))
    .filter(({ entry, other }) => entry !== null || other === undefined)
    .map(({ file, entry, other }): FileChange => {
      if (entry === null) return { file, change: "deleted" };
      if (other !== undefined) return { file, change: "moved", from: other };
      return { file, change: old.has(file) ? "changed" : "added" };
    })
    .toSorted((a, b) => (a.file < b.file ? -1 : 1));
}
