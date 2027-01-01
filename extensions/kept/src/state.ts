/**
 * Device-local SQLite state in `localDir()/kept.db`.
 *
 * Stores what MUST stay on one device:
 * - Approved CLI services on this device (never synced, so synced edits cannot run programs).
 * - Per-URL watch schedule metadata, HTTP ETags, last errors, and staged snapshots awaiting
 *   collector storage.
 * - Incremental session-URL counts used to offer keeping links mentioned in a second conversation.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { DiffReport } from "./diff.ts";
import { urlKey } from "./urls.ts";
import type { SnapshotOrigin, VersionEntry } from "./versions.ts";

export const REVALIDATE_MS = 15 * 60_000;
export const ACTIVE_DAYS = 14;
export const COOLING_DAYS = 30;
export const ACTIVE_INTERVAL_MS = 4 * 3600_000;
export const COOLING_INTERVAL_MS = 24 * 3600_000;

export interface StagedSnapshot {
  receipt: string;
  at: string;
  title: string;
  body: string;
  comments: string;
  origin: SnapshotOrigin;
  notes?: string[];
  extraFiles?: Record<string, string>;
}

export interface StagedStatus {
  receipt: string;
  at: string;
  status: WatchedItem["lastStatus"];
  error?: string;
  loginCommand?: string;
  movedTo?: string;
}

export interface WatchedItem {
  id: string;
  url: string;
  service: string;
  ruleId: string;
  /** False for handed-in-only copies that should not poll automatically. */
  watch: boolean;
  pinned: boolean;
  keptAt: number;
  lastChecked: number;
  lastUsed: number;
  etag?: string;
  lastModified?: string;
  lastStatus: "ok" | "login-expired" | "no-access" | "gone" | "moved" | "unavailable" | "error";
  lastError?: string;
  loginCommand?: string;
  movedTo?: string;
  staged?: StagedSnapshot;
  stagedStatus?: StagedStatus;
  /** Cached latest diff & versions written on last commit for quick script output. */
  lastDiff?: DiffReport;
  lastVersion?: VersionEntry;
}

export type WatchPhase = "active" | "cooling" | "stopped" | "pinned" | "manual";

export function watchPhaseOf(
  item: Pick<WatchedItem, "watch" | "pinned" | "lastUsed">,
  now: number,
): WatchPhase {
  if (!item.watch) return "manual";
  if (item.pinned) return "pinned";
  const ageDays = Math.max(0, now - item.lastUsed) / 86400_000;
  if (ageDays < ACTIVE_DAYS) return "active";
  if (ageDays < COOLING_DAYS) return "cooling";
  return "stopped";
}

export function isDueForBackgroundCheck(item: WatchedItem, now: number): boolean {
  if (item.staged || item.stagedStatus) return true;
  const phase = watchPhaseOf(item, now);
  if (phase === "manual" || phase === "stopped") return false;
  const interval = phase === "cooling" ? COOLING_INTERVAL_MS : ACTIVE_INTERVAL_MS;
  return now - item.lastChecked >= interval;
}

export function isFreshOnRead(item: Pick<WatchedItem, "lastChecked">, now: number): boolean {
  return item.lastChecked > 0 && now - item.lastChecked < REVALIDATE_MS;
}

export class LocalStore {
  readonly #file: string;

  constructor(localDir: string) {
    mkdirSync(localDir, { recursive: true, mode: 0o700 });
    this.#file = join(localDir, "kept.db");
    this.#withDb((db) => {
      db.exec(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS approvals (
          service TEXT PRIMARY KEY,
          approved_at INTEGER NOT NULL,
          program TEXT NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS declined (
          service TEXT PRIMARY KEY,
          declined_at INTEGER NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS items (
          id TEXT PRIMARY KEY,
          service TEXT NOT NULL,
          url TEXT NOT NULL UNIQUE,
          data TEXT NOT NULL
        ) STRICT;
        CREATE INDEX IF NOT EXISTS items_service ON items(service);
        CREATE TABLE IF NOT EXISTS mentions (
          url_key TEXT NOT NULL,
          full_url TEXT NOT NULL,
          service TEXT NOT NULL,
          session_uri TEXT NOT NULL,
          seen_at INTEGER NOT NULL,
          PRIMARY KEY (url_key, session_uri)
        ) STRICT, WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS mentions_service ON mentions(service);
      `);
    });
  }

  #withDb<T>(fn: (db: DatabaseSync) => T): T {
    const db = new DatabaseSync(this.#file, { timeout: 5000 });
    try {
      db.exec("PRAGMA busy_timeout = 5000;");
      return fn(db);
    } finally {
      db.close();
    }
  }

  isApproved(service: string): boolean {
    if (service === "web") return true;
    return this.#withDb((db) =>
      Boolean(db.prepare("SELECT 1 FROM approvals WHERE service = ?").get(service)),
    );
  }

  approve(service: string, program: string): void {
    this.#withDb((db) => {
      db.prepare(
        "INSERT OR REPLACE INTO approvals (service, approved_at, program) VALUES (?, ?, ?)",
      ).run(service, Date.now(), program);
      db.prepare("DELETE FROM declined WHERE service = ?").run(service);
    });
  }

  revokeApproval(service: string): void {
    this.#withDb((db) => {
      db.prepare("DELETE FROM approvals WHERE service = ?").run(service);
    });
  }

  isDeclined(service: string): boolean {
    return this.#withDb((db) =>
      Boolean(db.prepare("SELECT 1 FROM declined WHERE service = ?").get(service)),
    );
  }

  decline(service: string): void {
    this.#withDb((db) => {
      db.prepare("INSERT OR REPLACE INTO declined (service, declined_at) VALUES (?, ?)").run(
        service,
        Date.now(),
      );
    });
  }

  getByUrl(url: string): WatchedItem | null {
    const key = urlKey(url);
    return this.#withDb((db) => {
      const row = db.prepare("SELECT data FROM items WHERE url = ?").get(key) as
        | { data: string }
        | undefined;
      return row ? (JSON.parse(row.data) as WatchedItem) : null;
    });
  }

  getById(id: string): WatchedItem | null {
    return this.#withDb((db) => {
      const row = db.prepare("SELECT data FROM items WHERE id = ?").get(id) as
        | { data: string }
        | undefined;
      return row ? (JSON.parse(row.data) as WatchedItem) : null;
    });
  }

  listByService(service: string): WatchedItem[] {
    return this.#withDb((db) =>
      (
        db.prepare("SELECT data FROM items WHERE service = ? ORDER BY id").all(service) as {
          data: string;
        }[]
      ).map((r) => JSON.parse(r.data) as WatchedItem),
    );
  }

  listAll(): WatchedItem[] {
    return this.#withDb((db) =>
      (db.prepare("SELECT data FROM items ORDER BY service, id").all() as { data: string }[]).map(
        (r) => JSON.parse(r.data) as WatchedItem,
      ),
    );
  }

  saveItem(item: WatchedItem): void {
    const key = urlKey(item.url);
    this.#withDb((db) => {
      db.prepare("INSERT OR REPLACE INTO items (id, service, url, data) VALUES (?, ?, ?, ?)").run(
        item.id,
        item.service,
        key,
        JSON.stringify(item),
      );
    });
  }

  deleteItem(id: string): void {
    this.#withDb((db) => {
      db.prepare("DELETE FROM items WHERE id = ?").run(id);
    });
  }

  touchUsed(url: string, at: number): boolean {
    const item = this.getByUrl(url);
    if (!item || item.lastUsed >= at) return false;
    item.lastUsed = at;
    this.saveItem(item);
    return true;
  }

  recordMention(url: string, service: string, sessionUri: string, seenAt: number): void {
    const key = urlKey(url);
    this.#withDb((db) => {
      db.prepare(
        "INSERT OR REPLACE INTO mentions (url_key, full_url, service, session_uri, seen_at) VALUES (?, ?, ?, ?, ?)",
      ).run(key, url, service, sessionUri, seenAt);
    });
  }

  removeSessionMentions(sessionUri: string): void {
    this.#withDb((db) => {
      db.prepare("DELETE FROM mentions WHERE session_uri = ?").run(sessionUri);
    });
  }

  /**
   * Returns URLs mentioned in at least 2 distinct conversations, grouped by service,
   * excluding URLs already kept in `items`.
   */
  repeatedUnkeptByService(): Map<string, { url: string; sessions: number; lastSeen: number }[]> {
    return this.#withDb((db) => {
      const rows = db
        .prepare(
          `SELECT m.service, max(m.full_url) AS url, count(DISTINCT m.session_uri) AS sessions, max(m.seen_at) AS lastSeen
           FROM mentions m
           LEFT JOIN items i ON i.url = m.url_key
           WHERE i.id IS NULL
           GROUP BY m.service, m.url_key
           HAVING count(DISTINCT m.session_uri) >= 2
           ORDER BY lastSeen DESC, m.url_key ASC`,
        )
        .all() as { service: string; url: string; sessions: number; lastSeen: number }[];
      const grouped = new Map<string, { url: string; sessions: number; lastSeen: number }[]>();
      for (const row of rows) {
        const list = grouped.get(row.service) ?? [];
        list.push({ url: row.url, sessions: row.sessions, lastSeen: row.lastSeen });
        grouped.set(row.service, list);
      }
      return grouped;
    });
  }
}
