import { statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { OutOfReach } from "./messages.ts";

const SCHEMA = `
CREATE TABLE revisions (
  id TEXT PRIMARY KEY,
  path TEXT NOT NULL,
  data TEXT NOT NULL
) STRICT;
CREATE INDEX revisions_path ON revisions(path);

-- head:     revision this device considers current
-- server:   last server revision that head builds on. Differs from head while there is something to send
-- disk:     revision the files on disk came from. Null while nothing of the resource is there
-- writing:  revision that still has to be written to disk. It is set together with head, so files that are
--           not there yet are never taken for edits
-- inflight: revision sent to the server whose answer has not arrived
CREATE TABLE resources (
  path TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  deleted INTEGER NOT NULL,
  head TEXT NOT NULL,
  server TEXT,
  disk TEXT,
  writing TEXT,
  inflight TEXT,
  skipped TEXT NOT NULL DEFAULT '[]',
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  meta TEXT NOT NULL,
  conflicts INTEGER NOT NULL DEFAULT 0,
  updated INTEGER NOT NULL
) STRICT;
CREATE INDEX resources_type ON resources(type);
CREATE INDEX resources_unsent ON resources(path) WHERE server IS NOT head;

CREATE TABLE links (source TEXT NOT NULL, target TEXT NOT NULL, PRIMARY KEY (source, target)) STRICT, WITHOUT ROWID;
CREATE INDEX links_target ON links(target);
CREATE TABLE file_cache (path TEXT PRIMARY KEY, stat TEXT NOT NULL, entry TEXT NOT NULL) STRICT;
CREATE TABLE upstream (path TEXT PRIMARY KEY, version TEXT NOT NULL) STRICT;
-- Which revision of a resource each processor of an extension has seen.
CREATE TABLE processed (processor TEXT NOT NULL, path TEXT NOT NULL, revision TEXT NOT NULL, PRIMARY KEY (processor, path)) STRICT, WITHOUT ROWID;
CREATE TABLE uploaded (space TEXT NOT NULL, blob TEXT NOT NULL, PRIMARY KEY (space, blob)) STRICT, WITHOUT ROWID;
CREATE TABLE notices (
  id INTEGER PRIMARY KEY, time INTEGER NOT NULL, path TEXT, kind TEXT NOT NULL,
  message TEXT NOT NULL, dismissed INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
CREATE VIRTUAL TABLE search USING fts5(path UNINDEXED, title, body, tokenize = 'trigram');
PRAGMA user_version = 1;
`;

function historyTables(schema: "main" | "temp"): string {
  return `
-- What follows from the revisions, completed for a resource when somebody asks for its history.
-- entry: the file from then on, or null if it went. other: its name before, or after if it went.
CREATE TABLE IF NOT EXISTS ${schema}.versions (
  seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, path TEXT NOT NULL, time REAL NOT NULL,
  device TEXT NOT NULL, actor TEXT, deleted INTEGER NOT NULL, parent TEXT, merged TEXT, count INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS ${schema}.versions_path ON versions(path);
CREATE TABLE IF NOT EXISTS ${schema}.changed_files (
  path TEXT NOT NULL, file TEXT NOT NULL, seq INTEGER NOT NULL, entry TEXT, other TEXT,
  PRIMARY KEY (path, file, seq)
) STRICT, WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS ${schema}.changed_files_seq ON changed_files(seq);
`;
}

/** Added since, for stores that exist already. */
const ADDITIONS = `
-- Reading settings on every status change should cost the same with thousands of notes.
CREATE INDEX IF NOT EXISTS resources_system ON resources(path) WHERE kind = 'system' AND deleted = 0;
-- Revisions whose content is gone, so that a server cannot offer them as new.
CREATE TABLE IF NOT EXISTS superseded (id TEXT PRIMARY KEY) STRICT, WITHOUT ROWID;
-- Pieces of content that a power failure could still damage.
CREATE TABLE IF NOT EXISTS unflushed (hash TEXT PRIMARY KEY) STRICT, WITHOUT ROWID;
-- Files that Sowuu changed since the revision in resources.disk was complete: what can be there now.
-- That is one entry, or two while a file is being replaced. The entry null stands for no file.
CREATE TABLE IF NOT EXISTS shown (path TEXT NOT NULL, file TEXT NOT NULL, entries TEXT NOT NULL, PRIMARY KEY (path, file)) STRICT, WITHOUT ROWID;
DROP TABLE IF EXISTS problems;
-- FTS5 cannot look up a path. It keeps its rows in this ordinary table, which can have an index.
CREATE INDEX IF NOT EXISTS search_path ON search_content(c0);
-- Where each file ends in the indexed text, and what the index could not cover. An older Sowuu changes
-- the text without this table. \`size\` tells, in bytes, whether it is still the same text.
CREATE TABLE IF NOT EXISTS search_files (
  path TEXT PRIMARY KEY, head TEXT NOT NULL, size INTEGER NOT NULL, parts TEXT NOT NULL, omitted TEXT
) STRICT, WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS search_omitted ON search_files(path) WHERE omitted IS NOT NULL;
-- Folded word index, CJK pairs, and full file names, derived from search and resources.
-- Leaving search and user_version alone lets older Sowuu versions keep using the same store.
CREATE VIRTUAL TABLE IF NOT EXISTS search_w USING fts5(
  title, body, files, fields, content = '', contentless_delete = 1, detail = column, tokenize = 'unicode61'
);
CREATE VIRTUAL TABLE IF NOT EXISTS search_w_vocab USING fts5vocab(search_w, row);
CREATE TABLE IF NOT EXISTS search_w_rows (
  id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, head TEXT NOT NULL
) STRICT;
-- Each time a resource got another current version here, in that order. Times cannot say it, because a change from
-- another device can be old. Row numbers of other tables cannot either, because VACUUM changes them.
CREATE TABLE IF NOT EXISTS moves (
  position INTEGER PRIMARY KEY, path TEXT NOT NULL, revision TEXT NOT NULL,
  deleted INTEGER NOT NULL, time INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS moves_path ON moves(path, position);
-- One random name per position used in a mark. A restored backup can reach that position by a different history.
-- base: the earliest start of an answer that can be continued up to this position.
CREATE TABLE IF NOT EXISTS marks (position INTEGER PRIMARY KEY, name TEXT NOT NULL, base INTEGER NOT NULL) STRICT;
-- Triggers, so that an older Sowuu that opens this store notes its changes too.
-- Accepting a version or starting over ends the proof that a page exists only here.
CREATE TRIGGER IF NOT EXISTS end_first_write AFTER UPDATE OF server ON resources BEGIN
  DELETE FROM kv WHERE key = 'new:' || NEW.path;
END;
-- Until the next complete sync, even a page created after the reset has no known starting point.
CREATE TRIGGER IF NOT EXISTS forget_observation AFTER UPDATE OF server ON resources WHEN NEW.server IS NULL BEGIN
  DELETE FROM kv WHERE key = 'observed:' || substr(NEW.path, 1, instr(NEW.path, '/') - 1);
END;
CREATE TRIGGER IF NOT EXISTS moves_first AFTER INSERT ON resources WHEN NEW.kind != 'system' BEGIN
  INSERT INTO moves (path, revision, deleted, time)
  VALUES (NEW.path, NEW.head, NEW.deleted, CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
CREATE TRIGGER IF NOT EXISTS moves_next AFTER UPDATE OF head ON resources
WHEN NEW.kind != 'system' AND NEW.head IS NOT OLD.head BEGIN
  INSERT INTO moves (path, revision, deleted, time)
  VALUES (NEW.path, NEW.head, NEW.deleted, CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
${historyTables("main")}
CREATE TABLE IF NOT EXISTS bases (id TEXT PRIMARY KEY, base TEXT NOT NULL) STRICT, WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS extracted (
  hash TEXT PRIMARY KEY, extractor TEXT NOT NULL, version TEXT NOT NULL,
  status TEXT NOT NULL, reason TEXT, pages TEXT, truncated INTEGER NOT NULL DEFAULT 0
) STRICT, WITHOUT ROWID;
`;

/** `gone`: the item no longer exists at its source. Programs without the column still work with it. */
const GONE = `
ALTER TABLE resources ADD COLUMN gone INTEGER NOT NULL DEFAULT 0;
UPDATE resources SET gone = 1
WHERE head IN (SELECT id FROM revisions WHERE json_extract(data, '$.origin.goneUpstream'));
`;

/** `wanted`: its source should offer it again, although this device has already seen it there. */
const WANTED = `
ALTER TABLE resources ADD COLUMN wanted INTEGER NOT NULL DEFAULT 0;
CREATE INDEX resources_wanted ON resources(path) WHERE wanted != 0;
UPDATE resources SET wanted = 1
WHERE deleted = 1 AND head IN (SELECT id FROM revisions WHERE json_extract(data, '$.mayReturn'));
`;

/** `seq`, `mark`: the server's number and random mark for this change, when synced. Older Sowuu leaves them null. */
const MOVE_SEQ = "ALTER TABLE moves ADD COLUMN seq INTEGER;";
const MOVE_MARK = "ALTER TABLE moves ADD COLUMN mark TEXT;";

export class Db {
  readonly sql: DatabaseSync;
  readonly readOnly: boolean;
  readonly #prepared = new Map<string, ReturnType<DatabaseSync["prepare"]>>();
  #depth = 0;
  #temporaryHistory = false;

  constructor(file: string, readOnly = false) {
    this.readOnly = readOnly;
    if (readOnly) {
      this.sql = openToRead(file);
      try {
        // All queries for one answer, including the saved state, must see the same commit.
        this.sql.exec("PRAGMA query_only = ON; PRAGMA temp_store = MEMORY; BEGIN");
        if (this.#checkVersion() === 0) throw new OutOfReach();
      } catch (error) {
        this.sql.close();
        throw error;
      }
      return;
    }
    this.sql = new DatabaseSync(file, { timeout: 5000 });
    this.sql.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
    if (this.#checkVersion() === 0) this.sql.exec(SCHEMA);
    this.sql.exec(ADDITIONS);
    const columns = this.all<{ name: string }>("PRAGMA table_info(resources)");
    for (const [column, change] of [
      ["gone", GONE],
      ["wanted", WANTED],
    ] as const) {
      if (!columns.some(({ name }) => name === column)) {
        this.transaction(() => this.sql.exec(change));
      }
    }
    const moveColumns = this.all<{ name: string }>("PRAGMA table_info(moves)");
    for (const [column, change] of [
      ["seq", MOVE_SEQ],
      ["mark", MOVE_MARK],
    ] as const) {
      if (!moveColumns.some(({ name }) => name === column)) {
        this.transaction(() => this.sql.exec(change));
      }
    }
  }

  #checkVersion(): number {
    const { user_version } = this.get<{ user_version: number }>("PRAGMA user_version")!;
    // The second has addresses that the first release cannot read.
    if (user_version <= 2) return user_version;
    throw new Error("This data was created by a newer version of Sowuu. Update Sowuu to open it.");
  }

  #statement(sql: string) {
    let statement = this.#prepared.get(sql);
    if (!statement) this.#prepared.set(sql, (statement = this.sql.prepare(sql)));
    return statement;
  }

  #run(sql: string, ...params: (string | number | null)[]): number {
    return Number(this.#statement(sql).run(...params).changes);
  }

  run(sql: string, ...params: (string | number | null)[]): number {
    if (this.readOnly) throw new OutOfReach();
    return this.#run(sql, ...params);
  }

  /** When an index needs work, a reader shadows just the two derived tables in memory.
   * The original database stays open read-only, in the same snapshot as the revisions. */
  indexHistory(path: string, edit: (run: Db["run"]) => void): void {
    const run = this.#run.bind(this);
    if (!this.readOnly) return this.transaction(() => edit(run));
    this.sql.exec("PRAGMA query_only = OFF");
    try {
      if (!this.#temporaryHistory) {
        this.sql.exec(historyTables("temp"));
        for (const table of ["versions", "changed_files"]) {
          run(`INSERT INTO temp.${table} SELECT * FROM main.${table} WHERE path = ?`, path);
        }
        this.#temporaryHistory = true;
      }
      edit(run);
    } finally {
      this.sql.exec("PRAGMA query_only = ON");
    }
  }

  get<T>(sql: string, ...params: (string | number | null)[]): T | undefined {
    return this.#statement(sql).get(...params) as T | undefined;
  }

  all<T>(sql: string, ...params: (string | number | null)[]): T[] {
    return this.#statement(sql).all(...params) as T[];
  }

  /** Nested calls join the outer transaction. The callback must be synchronous. */
  transaction<T>(body: () => T): T {
    if (this.#depth > 0) return body();
    if (this.readOnly) throw new OutOfReach();
    this.sql.exec("BEGIN IMMEDIATE");
    this.#depth++;
    try {
      const result = body();
      this.sql.exec("COMMIT");
      return result;
    } catch (error) {
      // Errors such as SQLITE_FULL roll the transaction back themselves; do not hide the original error.
      try {
        this.sql.exec("ROLLBACK");
      } catch {}
      throw error;
    } finally {
      this.#depth--;
    }
  }

  /** Makes sure that everything stored so far survives a power failure. Transactions alone do not. */
  flush(): void {
    this.sql.exec("PRAGMA synchronous = FULL");
    try {
      this.setKv("flushed", Date.now());
    } finally {
      this.sql.exec("PRAGMA synchronous = NORMAL");
    }
  }

  kv<T>(key: string): T | undefined {
    const row = this.get<{ value: string }>("SELECT value FROM kv WHERE key = ?", key);
    return row && (JSON.parse(row.value) as T);
  }

  setKv(key: string, value: unknown): void {
    if (value === undefined) this.run("DELETE FROM kv WHERE key = ?", key);
    else this.run("INSERT OR REPLACE INTO kv VALUES (?, ?)", key, JSON.stringify(value));
  }

  close(): void {
    this.sql.close();
  }
}

/** For a process that may not write next to the file, also while another one has it open. */
function openToRead(file: string): DatabaseSync {
  const url = pathToFileURL(file);
  // Even a read-only connection normally writes the shared index, especially after a crash.
  url.searchParams.set("readonly_shm", "1");
  const exists = (suffix: string) => !!statSync(file + suffix, { throwIfNoEntry: false });
  const wal = exists("-wal");
  // A missing or hidden log is not a clean shutdown if its index is still there.
  if (wal !== exists("-shm") || exists("-journal")) {
    throw new Error("Sowuu's database is busy or incomplete. Try again shortly.");
  }
  if (!wal) url.searchParams.set("immutable", "1");
  return new DatabaseSync(url, { readOnly: true, timeout: 1000 });
}
