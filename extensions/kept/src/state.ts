/**
 * What this device knows and never syncs: which addresses it checks, which programs it may run, and the
 * texts that it found itself. Scripts and the collector write at the same time, so each change is one
 * statement.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Trouble } from "./fetch.ts";

const HOUR = 3600_000;
const DAY = 24 * HOUR;
/** Somebody named it in this time. */
const IN_USE = 14 * DAY;
const QUIET = 30 * DAY;

export interface Row {
  id: string;
  url: string;
  /** What reads it, as the person was asked about it. Empty for the web. */
  program: string;
  /** When somebody asked for a check that has not happened yet. */
  due: number | null;
  /** Take the next answer, even if it looks like an error. */
  accept: number;
  tried: number;
  /** The last check that got an answer. */
  ok: number;
  /** When somebody named it last. Far in the future if it is watched. */
  used: number;
  /** Sowuu had it at some time. If it is gone then, the person deleted it. */
  stored: number;
  /** What the server calls the text with this hash. */
  etag: string | null;
  modified: string | null;
  tagged: string | null;
  /** Why the last check failed, as JSON. */
  trouble: string | null;
}

export const isQuiet = (row: Row, now: number): boolean => now - row.used >= QUIET;

/** A few times a day while somebody uses it, then once a day, then no more. */
export const isTime = (row: Row, now: number): boolean =>
  !isQuiet(row, now) &&
  (now < row.tried || now - row.tried >= (now - row.used < IN_USE ? 4 * HOUR : DAY));

export const troubleOf = (row: Row | undefined): Trouble | null =>
  row?.trouble ? (JSON.parse(row.trouble) as Trouble) : null;

export class State {
  readonly #db: DatabaseSync;

  constructor(localDir: string) {
    mkdirSync(localDir, { recursive: true, mode: 0o700 });
    this.#db = new DatabaseSync(join(localDir, "kept.db"), { timeout: 5000 });
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS pages (
        id TEXT PRIMARY KEY, url TEXT NOT NULL, program TEXT NOT NULL, due INTEGER, accept INTEGER NOT NULL DEFAULT 0,
        tried INTEGER NOT NULL DEFAULT 0, ok INTEGER NOT NULL DEFAULT 0, used INTEGER NOT NULL,
        stored INTEGER NOT NULL DEFAULT 0, etag TEXT, modified TEXT, tagged TEXT, trouble TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS found (
        id TEXT NOT NULL, path TEXT NOT NULL, text TEXT NOT NULL, PRIMARY KEY (id, path)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS allowed (program TEXT PRIMARY KEY, path TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
    `);
  }

  get(key: string): string | undefined {
    const row = this.#db.prepare("SELECT value FROM kv WHERE key = ?").get(key);
    return row?.value as string | undefined;
  }

  set(key: string, value: string): void {
    this.#db.prepare("INSERT OR REPLACE INTO kv VALUES (?, ?)").run(key, value);
  }

  close(): void {
    this.#db.close();
  }

  get isEmpty(): boolean {
    return !this.#db.prepare("SELECT 1 FROM pages LIMIT 1").get();
  }

  pages(program: string): Row[] {
    const rows = this.#db.prepare("SELECT * FROM pages WHERE program = ? ORDER BY id").all(program);
    return rows as unknown as Row[];
  }

  page(id: string): Row | undefined {
    return this.#db.prepare("SELECT * FROM pages WHERE id = ?").get(id) as Row | undefined;
  }

  /** From now on, this device takes care of it. */
  add(id: string, url: string, program: string, now: number): void {
    this.#db
      .prepare(
        "INSERT INTO pages (id, url, program, used) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET used = max(used, excluded.used), program = excluded.program",
      )
      .run(id, url, program, now);
  }

  /** The person wants it current for good, so it counts as used until they stop the checks. */
  watch(id: string): void {
    this.use(id, Number.MAX_SAFE_INTEGER);
  }

  ask(id: string, now: number, accept: boolean): void {
    this.#db
      .prepare("UPDATE pages SET due = ?, accept = ? WHERE id = ?")
      .run(now, Number(accept), id);
  }

  use(id: string, at: number): void {
    this.#db.prepare("UPDATE pages SET used = ? WHERE id = ? AND used < ?").run(at, id, at);
  }

  markStored(id: string): void {
    this.#db.prepare("UPDATE pages SET stored = 1 WHERE id = ?").run(id);
  }

  /** A check is over. What somebody asked for since it began stays due, unless the clock jumped back. */
  checked(id: string, began: number, trouble: Trouble | null): void {
    const finished = Date.now();
    this.#db
      .prepare(
        "UPDATE pages SET tried = ?1, trouble = ?2, ok = iif(?2 IS NULL, ?1, ok), due = iif(due <= ?3 OR due > ?1, NULL, due) WHERE id = ?4",
      )
      .run(finished, trouble && JSON.stringify(trouble), began, id);
  }

  tag(id: string, tagged: string, etag?: string, modified?: string): void {
    this.#db
      .prepare("UPDATE pages SET tagged = ?, etag = ?, modified = ? WHERE id = ?")
      .run(tagged, etag ?? null, modified ?? null, id);
  }

  /** The files that this device added to a copy. Another device can replace the copy before it has seen them. */
  found(id: string): Map<string, string> {
    const rows = this.#db.prepare("SELECT path, text FROM found WHERE id = ?").all(id);
    return new Map((rows as { path: string; text: string }[]).map((r) => [r.path, r.text]));
  }

  remember(id: string, files: Record<string, string>): void {
    const insert = this.#db.prepare("INSERT OR REPLACE INTO found VALUES (?, ?, ?)");
    for (const [path, text] of Object.entries(files)) insert.run(id, path, text);
  }

  drop(id: string, path: string): void {
    this.#db.prepare("DELETE FROM found WHERE id = ? AND path = ?").run(id, path);
  }

  clear(id: string): void {
    this.#db.prepare("DELETE FROM found WHERE id = ?").run(id);
  }

  forget(id: string): void {
    this.clear(id);
    this.#db.prepare("DELETE FROM pages WHERE id = ?").run(id);
  }

  /** Where the program is that the person allowed, by what they were asked about. */
  allowed(program: string): string | undefined {
    const row = this.#db.prepare("SELECT path FROM allowed WHERE program = ?").get(program);
    return row?.path as string | undefined;
  }

  allow(program: string, path: string): void {
    this.#db.prepare("INSERT OR REPLACE INTO allowed VALUES (?, ?)").run(program, path);
  }

  allowedAll(): { program: string; path: string }[] {
    return this.#db.prepare("SELECT program, path FROM allowed ORDER BY program").all() as {
      program: string;
      path: string;
    }[];
  }

  /** Takes back permission to run a program here and wipes its row from the database file and WAL. */
  disallow(program: string): boolean {
    const { changes } = this.#db.prepare("DELETE FROM allowed WHERE program = ?").run(program);
    if (changes) {
      this.#db.exec("VACUUM");
      this.#db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    }
    return changes > 0;
  }
}
