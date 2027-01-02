import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import * as fs from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { Hono } from "hono";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { streamSSE } from "hono/streaming";
import type { z } from "zod";
import * as protocol from "./protocol.ts";
import type { BlobStorage } from "./storage.ts";
import { VERSION } from "./version.ts";

const SCHEMA = `
CREATE TABLE spaces (id TEXT PRIMARY KEY, seq INTEGER NOT NULL) STRICT;
CREATE TABLE devices (
  space TEXT NOT NULL, id TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, record TEXT NOT NULL,
  joined INTEGER NOT NULL, last_seen INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (space, id)
) STRICT;
CREATE TABLE grants (
  id TEXT PRIMARY KEY, space TEXT NOT NULL, auth_hash TEXT NOT NULL, sealed_keys TEXT NOT NULL,
  expires INTEGER, device TEXT
) STRICT;
CREATE TABLE commits (
  space TEXT NOT NULL, seq INTEGER NOT NULL, resource TEXT NOT NULL, revision TEXT NOT NULL,
  parent TEXT, device TEXT NOT NULL, payload TEXT NOT NULL, signature TEXT NOT NULL,
  latest INTEGER NOT NULL, transient INTEGER NOT NULL,
  PRIMARY KEY (space, seq), UNIQUE (space, revision)
) STRICT;
CREATE UNIQUE INDEX commits_latest ON commits(space, resource) WHERE latest = 1;
CREATE INDEX commits_feed ON commits(space, seq) WHERE latest = 1;
CREATE INDEX commits_resource ON commits(space, resource);
CREATE TABLE blobs (
  space TEXT NOT NULL, id TEXT NOT NULL, size INTEGER NOT NULL, added INTEGER NOT NULL,
  PRIMARY KEY (space, id)
) STRICT, WITHOUT ROWID;
CREATE TABLE refs (
  space TEXT NOT NULL, revision TEXT NOT NULL, blob TEXT NOT NULL,
  PRIMARY KEY (space, revision, blob)
) STRICT, WITHOUT ROWID;
CREATE INDEX refs_blob ON refs(space, blob);
CREATE TABLE marks (
  space TEXT NOT NULL, seq INTEGER NOT NULL, mark TEXT NOT NULL, PRIMARY KEY (space, seq)
) STRICT, WITHOUT ROWID;
PRAGMA user_version = 4;
`;

/** What each version added to the one before, starting with the first. */
const UPGRADES = [
  "ALTER TABLE commits ADD COLUMN transient INTEGER NOT NULL DEFAULT 0;",
  "ALTER TABLE grants ADD COLUMN device TEXT;",
  `CREATE TABLE marks (
     space TEXT NOT NULL, seq INTEGER NOT NULL, mark TEXT NOT NULL, PRIMARY KEY (space, seq)
   ) STRICT, WITHOUT ROWID;
   INSERT INTO marks SELECT space, seq, hex(randomblob(9)) FROM commits;`,
];

/** Clients send content in pieces of 4 MiB plus a small header. */
const MAX_BLOB = 5 * 1024 * 1024;
const MAX_JSON = 32 * 1024 * 1024;
/** Uploaded content whose commit has not arrived is kept this long. */
const ORPHAN_AGE = 24 * 3600_000;
/** Anybody can ask for the health, so an answer counts this long. */
const HEALTH_AGE = 10_000;
const HEALTH_TIMEOUT = 10_000;

export interface ServerOptions {
  dataDir: string;
  storage: BlobStorage;
  /** How many changes one answer has at most. */
  page?: number;
}

const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");

function sameHash(a: string, b: string): boolean {
  return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

/** Stores sealed revisions and decides their order. It cannot read what it stores. */
export class SyncServer {
  readonly app = new Hono();
  readonly #db: DatabaseSync;
  readonly #storage: BlobStorage;
  readonly #tokenFile: string;
  readonly #page: number;
  readonly #started = new Date().toISOString();
  #health: { asked: number; answer: Promise<protocol.Health> } | null = null;
  #collecting: Promise<unknown> = Promise.resolve();
  readonly #pending = new Map<string, Promise<void>>();
  readonly #listeners = new Map<string, Set<(seq?: number) => void>>();

  constructor({ dataDir, storage, page = 200 }: ServerOptions) {
    this.#page = page;
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    this.#storage = storage;
    this.#db = new DatabaseSync(join(dataDir, "server.db"), { timeout: 5000 });
    this.#db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;");
    const { user_version: version } = this.#get<{ user_version: number }>("PRAGMA user_version")!;
    const newest = UPGRADES.length + 1;
    if (version > newest) throw new Error("This database needs a newer Sowuu server");
    if (version === 0) this.#transaction(() => this.#db.exec(SCHEMA));
    else if (version < newest) {
      const upgrades = [...UPGRADES.slice(version - 1), `PRAGMA user_version = ${newest};`];
      this.#transaction(() => this.#db.exec(upgrades.join("\n")));
    }
    this.#tokenFile = join(dataDir, "access-token");
    if (!fs.existsSync(this.#tokenFile)) {
      // A leading dash looks like an option to older command line clients.
      let token: string;
      do {
        token = randomBytes(24).toString("base64url");
      } while (token.startsWith("-"));
      fs.writeFileSync(this.#tokenFile, token, { mode: 0o600 });
    }
    this.#routes();
  }

  /** Allows creating spaces. Devices that join an existing space do not need it. */
  get accessToken(): string {
    return fs.readFileSync(this.#tokenFile, "utf8").trim();
  }

  close(): void {
    this.#db.close();
  }

  #get<T>(sql: string, ...args: (string | number | null)[]): T | undefined {
    return this.#db.prepare(sql).get(...args) as T | undefined;
  }

  #all<T>(sql: string, ...args: (string | number | null)[]): T[] {
    return this.#db.prepare(sql).all(...args) as T[];
  }

  #run(sql: string, ...args: (string | number | null)[]): void {
    this.#db.prepare(sql).run(...args);
  }

  #transaction<T>(body: () => T): T {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const result = body();
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      if (this.#db.isTransaction) this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  /** Tries what a device needs. The reason of a failure is only in the log, since anybody can ask. */
  async #examine(): Promise<protocol.Health> {
    const attempt = async (part: string, use: () => unknown): Promise<protocol.PartHealth> => {
      const late = sleep(HEALTH_TIMEOUT, null, { ref: false }).then(() => {
        throw new Error("No answer in time");
      });
      try {
        await Promise.race([use(), late]);
        return "ok";
      } catch (error) {
        console.error(`The ${part} does not work`, error);
        return "failing";
      }
    };
    const [database, storage] = await Promise.all([
      attempt("database", async () =>
        this.#transaction(() => this.#get("SELECT 1 FROM spaces LIMIT 1")),
      ),
      attempt("storage", async () => {
        // No space has such a short ID.
        const key = "health/probe";
        await this.#storage.put(key, new Uint8Array([1]));
        if (!(await this.#storage.get(key))) throw new Error("It lost what was just written");
        await this.#storage.delete(key);
      }),
    ]);
    const status = database === "ok" && storage === "ok" ? "ok" : "failing";
    return { status, version: VERSION, started: this.#started, database, storage };
  }

  #routes(): void {
    const { app } = this;
    app.onError((error, c) => {
      if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
      console.error(error);
      const { code, errcode } = error as NodeJS.ErrnoException & { errcode?: number };
      if (code === "ENOSPC" || (code === "ERR_SQLITE_ERROR" && errcode === 13)) {
        return c.json({ error: "The server disk is full" }, 507);
      }
      return c.json({ error: "Internal error" }, 500);
    });
    app.use("*", (c, next) =>
      bodyLimit({ maxSize: c.req.method === "PUT" ? MAX_BLOB : MAX_JSON })(c, next),
    );
    app.get("/v1", (c) =>
      c.json({ service: "sowuu", protocol: protocol.PROTOCOL, minProtocol: protocol.MIN_PROTOCOL }),
    );

    app.get("/health", async (c) => {
      const now = Date.now();
      if (!this.#health || now - this.#health.asked >= HEALTH_AGE) {
        this.#health = { asked: now, answer: this.#examine() };
      }
      const health = await this.#health.answer;
      return c.json(health, health.status === "ok" ? 200 : 503, { "cache-control": "no-store" });
    });

    app.get("/v1/spaces", (c) => {
      if (!sameHash(sha256(bearer(c)), sha256(this.accessToken))) deny(401, "Wrong access token");
      const { count } = this.#get<{ count: number }>("SELECT COUNT(*) AS count FROM spaces")!;
      return c.json({ count });
    });

    app.post("/v1/spaces", async (c) => {
      const token = bearer(c);
      if (!sameHash(sha256(token), sha256(this.accessToken))) deny(401, "Wrong access token");
      const { space, device, recovery } = await body(c, protocol.createSpaceSchema);
      return c.json(
        this.#transaction(() => {
          if (this.#get("SELECT 1 FROM spaces WHERE id = ?", space)) deny(409, "Space exists");
          this.#run("INSERT INTO spaces VALUES (?, 0)", space);
          this.#addGrant(space, device.id, recovery);
          return this.#addDevice(space, device);
        }),
      );
    });

    app.post("/v1/grants/open", async (c) => {
      const grant = this.#grant(await body(c, protocol.openGrantSchema));
      const opened: protocol.OpenedGrant = { space: grant.space, sealedKeys: grant.sealed_keys };
      return c.json(opened);
    });

    app.post("/v1/join", async (c) => {
      const request = await body(c, protocol.joinSchema);
      return c.json(
        this.#transaction(() => {
          const grant = this.#grant(request);
          if (grant.expires !== null) this.#run("DELETE FROM grants WHERE id = ?", grant.id);
          return this.#addDevice(grant.space, request.device);
        }),
      );
    });

    const space = new Hono<{ Variables: { device: string; space: string } }>();
    space.use("*", async (c, next) => {
      const device = this.#get<{ id: string; space: string }>(
        "SELECT id, space FROM devices WHERE token_hash = ? AND revoked = 0",
        sha256(bearer(c)),
      );
      if (!device || device.space !== c.req.param("space")) deny(401, "This device has no access");
      this.#run(
        "UPDATE devices SET last_seen = ? WHERE space = ? AND id = ?",
        Date.now(),
        device.space,
        device.id,
      );
      c.set("device", device.id);
      c.set("space", device.space);
      await next();
    });

    space.post("/grants", async (c) => {
      const grant = await body(c, protocol.grantSchema);
      this.#transaction(() => {
        if (grant.expiresIn === undefined) {
          this.#run("DELETE FROM grants WHERE space = ? AND expires IS NULL", c.get("space"));
        }
        this.#addGrant(c.get("space"), c.get("device"), grant);
      });
      return c.json({});
    });

    space.get("/devices", (c) => {
      const rows = this.#all<Record<string, string | number>>(
        "SELECT id, record, joined, last_seen AS lastSeen, revoked FROM devices WHERE space = ?",
        c.get("space"),
      );
      return c.json({ devices: rows.map((r) => ({ ...r, revoked: r.revoked === 1 })) });
    });

    space.delete("/devices/:id", (c) => {
      const [space, device] = [c.get("space"), c.req.param("id")];
      this.#transaction(() => {
        this.#run("UPDATE devices SET revoked = 1 WHERE space = ? AND id = ?", space, device);
        // It must not come back with an invitation that it made for itself.
        this.#run(
          "DELETE FROM grants WHERE space = ? AND device = ? AND expires IS NOT NULL",
          space,
          device,
        );
      });
      for (const listener of this.#listeners.get(space) ?? []) listener();
      return c.json({});
    });

    space.get("/changes", (c) => {
      const after = Number(c.req.query("after") ?? 0);
      if (!Number.isSafeInteger(after) || after < 0) deny(400, "Invalid cursor");
      if (this.#wasRestored(c.get("space"), Number(c.req.query("newest")), c.req.query("mark"))) {
        return c.json({ commits: [], more: false, isRestored: true } satisfies protocol.Changes);
      }
      const rows = this.#db
        .prepare(
          `SELECT seq, mark, resource, revision, parent, device, payload, signature
         FROM commits JOIN marks USING (space, seq)
         WHERE space = ? AND latest = 1 AND seq > ? ORDER BY seq LIMIT ?`,
        )
        .iterate(c.get("space"), after, this.#page + 1);
      const changes: protocol.Changes = { commits: [], more: false };
      let bytes = 0;
      for (const row of rows) {
        const commit = row as unknown as protocol.Commit;
        bytes += commit.payload.length + commit.signature.length;
        const { length } = changes.commits;
        if (length === this.#page || (length > 0 && bytes > MAX_JSON)) {
          changes.more = true;
          break;
        }
        changes.commits.push(commit);
      }
      const lastSeq = changes.commits.at(-1)?.seq ?? after;
      changes.remaining = changes.more
        ? this.#get<{ n: number }>(
            "SELECT count(*) AS n FROM commits WHERE space = ? AND latest = 1 AND seq > ?",
            c.get("space"),
            lastSeq,
          )!.n
        : 0;
      return c.json(changes);
    });

    space.get("/revisions/:id", (c) => {
      const row = this.#get<{ seq: number }>(
        "SELECT seq FROM commits WHERE space = ? AND revision = ?",
        c.get("space"),
        c.req.param("id"),
      );
      return row ? c.json(row) : c.json({ error: "Unknown revision" }, 404);
    });

    space.post("/commits", async (c) => {
      const commit = await body(c, protocol.commitSchema);
      const missing = this.#missing(c.get("space"), commit.blobs);
      if (missing.length > 0) return c.json({ missing }, 422);
      const result = this.#transaction(() => this.#commit(c.get("space"), c.get("device"), commit));
      if (result.status === "behind") return c.json(result, 409);
      for (const listener of this.#listeners.get(c.get("space")) ?? []) listener(result.seq);
      return c.json(result);
    });

    space.post("/blobs/missing", async (c) => {
      const { blobs } = await body(c, protocol.commitSchema.pick({ blobs: true }));
      const result: protocol.MissingBlobs = { missing: this.#missing(c.get("space"), blobs) };
      return c.json(result);
    });

    space.put("/blobs/:id", async (c) => {
      const id = c.req.param("id");
      if (!protocol.deviceSchema.shape.id.safeParse(id).success) deny(400, "Invalid content ID");
      const content = new Uint8Array(await c.req.arrayBuffer());
      const space = c.get("space");
      const key = `${space}/${id}`;
      while (this.#pending.has(key)) await this.#pending.get(key);
      if (this.#missing(space, [id]).length === 0) return c.json({});
      // A negative size keeps interrupted puts and deletes discoverable, but not committable.
      this.#run("INSERT OR REPLACE INTO blobs VALUES (?, ?, -1, ?)", space, id, Date.now());
      await this.#track(key, async () => {
        await this.#storage.put(key, content);
        this.#run(
          "UPDATE blobs SET size = ?, added = ? WHERE space = ? AND id = ?",
          content.length,
          Date.now(),
          space,
          id,
        );
      });
      return c.json({});
    });

    space.get("/blobs/:id", async (c) => {
      const id = c.req.param("id");
      if (this.#missing(c.get("space"), [id]).length > 0) deny(404, "No such content");
      const content = await this.#storage.get(`${c.get("space")}/${id}`);
      if (!content) deny(404, "No such content");
      return c.body(content as Uint8Array<ArrayBuffer>, 200, {
        "content-type": "application/octet-stream",
      });
    });

    space.get("/usage", (c) => {
      const { used, leaving } = this.#get<{ used: number | null; leaving: number | null }>(
        `SELECT sum(size) FILTER (WHERE needed) AS used, sum(size) FILTER (WHERE NOT needed) AS leaving
         FROM (SELECT size, EXISTS (SELECT 1 FROM refs r WHERE r.space = b.space AND r.blob = b.id)
                 AS needed FROM blobs b WHERE space = ? AND size >= 0)`,
        c.get("space"),
      )!;
      return c.json({ used: used ?? 0, leaving: leaving ?? 0 } satisfies protocol.Usage);
    });

    // Tells devices that something changed. They read the change itself from `/changes`.
    space.get("/events", (c) => {
      c.header("X-Accel-Buffering", "no");
      return streamSSE(c, async (stream) => {
        const key = c.get("space");
        const listeners = this.#listeners.get(key) ?? new Set();
        this.#listeners.set(key, listeners);
        let latest: number | undefined;
        let wake: (() => void) | undefined;
        const listener = (seq?: number) => {
          latest = seq ?? latest;
          wake?.();
        };
        listeners.add(listener);
        stream.onAbort(() => wake?.());
        try {
          while (!stream.aborted && this.#isMember(key, c.get("device"))) {
            const next = Promise.withResolvers<void>();
            wake = next.resolve;
            const seq = latest;
            latest = undefined;
            await stream.writeSSE(seq ? { data: String(seq) } : { event: "ping", data: "" });
            const timer = setTimeout(wake, 25_000);
            await next.promise;
            clearTimeout(timer);
          }
        } finally {
          listeners.delete(listener);
          if (!listeners.size) this.#listeners.delete(key);
        }
      });
    });

    app.route("/v1/spaces/:space", space);
  }

  async #track(key: string, work: () => Promise<void>): Promise<void> {
    const operation = work();
    this.#pending.set(key, operation);
    try {
      await operation;
    } finally {
      this.#pending.delete(key);
    }
  }

  /** Whether this database is older than the one in which the number `seq` had this mark. */
  #wasRestored(space: string, seq: number, mark: string | undefined): boolean {
    return mark !== undefined && this.#mark(space, seq) !== mark;
  }

  #mark(space: string, seq: number): string | undefined {
    const sql = "SELECT mark FROM marks WHERE space = ? AND seq = ?";
    return this.#get<{ mark: string }>(sql, space, seq)?.mark;
  }

  #isMember(space: string, device: string): boolean {
    const sql = "SELECT 1 FROM devices WHERE space = ? AND id = ? AND revoked = 0";
    return this.#get(sql, space, device) !== undefined;
  }

  #missing(space: string, blobs: string[]): string[] {
    const statement = this.#db.prepare(
      "SELECT 1 FROM blobs WHERE space = ? AND id = ? AND size >= 0",
    );
    return [...new Set(blobs)].filter((id) => !statement.get(space, id));
  }

  #grant({ id, auth }: z.infer<typeof protocol.openGrantSchema>) {
    const grant = this.#get<{
      id: string;
      space: string;
      auth_hash: string;
      sealed_keys: string;
      expires: number | null;
    }>("SELECT * FROM grants WHERE id = ?", id);
    const valid =
      grant &&
      sameHash(grant.auth_hash, sha256(Buffer.from(auth, "base64"))) &&
      (grant.expires === null || grant.expires > Date.now());
    if (!valid) deny(403, "This code is wrong, expired or already used");
    return grant;
  }

  #addGrant(space: string, device: string, grant: protocol.Grant): void {
    this.#run("DELETE FROM grants WHERE expires < ?", Date.now());
    this.#run(
      `INSERT INTO grants (id, space, auth_hash, sealed_keys, expires, device)
       VALUES (?, ?, ?, ?, ?, ?)`,
      grant.id,
      space,
      grant.authHash,
      grant.sealedKeys,
      grant.expiresIn === undefined ? null : Date.now() + grant.expiresIn * 1000,
      device,
    );
  }

  #addDevice(space: string, device: protocol.SealedDevice): protocol.Membership {
    const token = randomBytes(32).toString("base64url");
    const now = Date.now();
    // A device that left the space, or was removed, comes back under its own ID.
    this.#run(
      "INSERT OR REPLACE INTO devices VALUES (?, ?, ?, ?, ?, ?, 0)",
      space,
      device.id,
      sha256(token),
      device.record,
      now,
      now,
    );
    return { space, token };
  }

  #commit(space: string, device: string, commit: protocol.NewCommit): protocol.CommitResult {
    // The answer to an earlier attempt may have been lost, so a repeated commit succeeds again.
    const repeated = this.#get<{ seq: number }>(
      "SELECT seq FROM commits WHERE space = ? AND revision = ?",
      space,
      commit.revision,
    );
    if (repeated) {
      return { status: "accepted", ...repeated, mark: this.#mark(space, repeated.seq)! };
    }
    const latest = this.#get<{ revision: string }>(
      "SELECT revision FROM commits WHERE space = ? AND resource = ? AND latest = 1",
      space,
      commit.resource,
    );
    if ((latest?.revision ?? null) !== commit.parent) return { status: "behind" };

    this.#run("UPDATE spaces SET seq = seq + 1 WHERE id = ?", space);
    const { seq } = this.#get<{ seq: number }>("SELECT seq FROM spaces WHERE id = ?", space)!;
    if (latest) {
      this.#run(
        "UPDATE commits SET latest = 0 WHERE space = ? AND revision = ?",
        space,
        latest.revision,
      );
    }
    this.#run(
      "INSERT INTO commits VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)",
      space,
      seq,
      commit.resource,
      commit.revision,
      commit.parent,
      device,
      commit.payload,
      commit.signature,
      Number(commit.transient),
    );
    for (const blob of new Set(commit.blobs)) {
      this.#run("INSERT INTO refs VALUES (?, ?, ?)", space, commit.revision, blob);
    }
    if (commit.transient) {
      const old =
        "SELECT revision FROM commits WHERE space = ? AND resource = ? AND latest = 0 AND transient = 1";
      // A slow reader may have just received the previous revision, even if it was uploaded years ago.
      this.#run(
        `UPDATE blobs SET added = ? WHERE space = ? AND id IN
           (SELECT blob FROM refs WHERE space = ? AND revision IN (${old}))`,
        Date.now(),
        space,
        space,
        space,
        commit.resource,
      );
      this.#run(
        `DELETE FROM refs WHERE space = ? AND revision IN (${old})`,
        space,
        space,
        commit.resource,
      );
      this.#run(
        "DELETE FROM commits WHERE space = ? AND resource = ? AND latest = 0 AND transient = 1",
        space,
        commit.resource,
      );
    }
    const mark = randomBytes(9).toString("base64url");
    this.#run("INSERT INTO marks VALUES (?, ?, ?)", space, seq, mark);
    return { status: "accepted", seq, mark };
  }

  /** Deletes content that no stored revision refers to. */
  collectGarbage(now = Date.now()): Promise<number> {
    const run = this.#collecting.then(() => this.#deleteOrphans(now));
    this.#collecting = run.catch(() => {});
    return run;
  }

  async #deleteOrphans(now: number): Promise<number> {
    const orphans = this.#all<{ space: string; id: string }>(
      `SELECT space, id FROM blobs b WHERE added < ?
         AND NOT EXISTS (SELECT 1 FROM refs r WHERE r.space = b.space AND r.blob = b.id)`,
      now - ORPHAN_AGE,
    );
    const claim = this.#db.prepare(
      `UPDATE blobs SET size = -1 WHERE space = ? AND id = ? AND added < ?
         AND NOT EXISTS (SELECT 1 FROM refs WHERE space = blobs.space AND blob = blobs.id)`,
    );
    let deleted = 0;
    for (const { space, id } of orphans) {
      const key = `${space}/${id}`;
      // A commit or upload can have arrived during the previous delete.
      if (this.#pending.has(key) || !claim.run(space, id, now - ORPHAN_AGE).changes) continue;
      await this.#track(key, async () => {
        await this.#storage.delete(key);
        this.#run("DELETE FROM blobs WHERE space = ? AND id = ?", space, id);
      });
      deleted++;
    }
    return deleted;
  }
}

function deny(status: 400 | 401 | 403 | 404 | 409, message: string): never {
  throw new HTTPException(status, { message });
}

function bearer(c: Context): string {
  const match = /^Bearer (\S+)$/.exec(c.req.header("authorization") ?? "");
  if (!match) deny(401, "Missing access token");
  return match[1] as string;
}

async function body<T extends z.ZodType>(c: Context, schema: T): Promise<z.output<T>> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) deny(400, `Invalid request: ${parsed.error.issues[0]?.message ?? ""}`);
  return parsed.data;
}
