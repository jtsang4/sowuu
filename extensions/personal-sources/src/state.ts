import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { local } from "./input.ts";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Input } from "./input.ts";
import type { Result } from "./convert.ts";

export interface DetailEntry {
  /** Hash of the Pass 1 summary row when this detail was read. */
  sig: string;
  text?: string;
  error?: string;
}

export interface Sample extends Result {
  text: string;
  details?: Record<string, string>;
  detailErrors?: Record<string, string>;
}
export interface Source {
  input: Input;
  name: string;
  /** The context directory at the time of the approval. */
  context: string;
  empty: boolean;
  sample?: string;
  detailCache?: Record<string, DetailEntry>;
  preview?: {
    code: string;
    token: string;
    result: Result;
    details?: Record<string, string>;
    detailErrors?: Record<string, string>;
  };
  live?: {
    device: string;
    prefix: string;
    /** All that a check or a repair has accepted. */
    forms: string[];
    code: string;
    good: Sample;
    detailCache?: Record<string, DetailEntry>;
    failed?: {
      text: string;
      details?: Record<string, string>;
      detailErrors?: Record<string, string>;
      reason: string;
    };
    /** Why the last read brought no input at all. */
    unread?: string;
    pending?: { receipt: string; sample: Sample };
  };
}

export function reader(file: string) {
  const code = new TextDecoder("utf-8", { fatal: true }).decode(local(realpathSync(file)));
  if (Buffer.byteLength(code) > 65536) throw new Error("The reader exceeds 64 KiB.");
  return code;
}

export function checkName(name: string) {
  if (!/^[a-z][a-z0-9-]{0,39}$/.test(name))
    throw new Error("Use a short name in lowercase letters, digits and hyphens, such as club.");
}

// A pull and a script run in different processes. Neither may replace a newer decision.
export function open(dir: string, name: string) {
  checkName(name);
  const db = new DatabaseSync(join(dir, "sources.db"));
  try {
    db.exec(
      "PRAGMA busy_timeout=3000; PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS sources (name TEXT PRIMARY KEY, revision TEXT, data TEXT)",
    );
    const row = db.prepare("SELECT revision,data FROM sources WHERE name=?").get(name) as
      | { revision: string; data: string }
      | undefined;
    const source = row ? (JSON.parse(row.data) as Source) : undefined;
    return {
      source,
      forget() {
        const store = new DatabaseSync(join(dir, "sources.db"));
        try {
          store.exec("PRAGMA busy_timeout=3000; PRAGMA secure_delete=ON");
          store.prepare("DELETE FROM sources WHERE name=?").run(name);
        } finally {
          store.close();
        }
      },
      save(next: Source) {
        const store = new DatabaseSync(join(dir, "sources.db"));
        try {
          store.exec("PRAGMA busy_timeout=3000; PRAGMA secure_delete=ON");
          const args = [randomUUID(), JSON.stringify(next), name];
          const changed = row
            ? store
                .prepare("UPDATE sources SET revision=?,data=? WHERE name=? AND revision=?")
                .run(...args, row.revision)
            : store
                .prepare("INSERT OR IGNORE INTO sources(revision,data,name) VALUES (?,?,?)")
                .run(...args);
          if (!changed.changes)
            throw new Error("The source changed during this operation. Try again.");
        } finally {
          store.close();
        }
      },
    };
  } finally {
    db.close();
  }
}
