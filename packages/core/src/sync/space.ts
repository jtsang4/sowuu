import { randomBytes } from "node:crypto";
import type { Commit, Place, SealedDevice } from "@sowuu/server/protocol";
import { z } from "zod";
import { sha256 } from "../blobs.ts";
import type { FileEntry, Revision } from "../model.ts";
import { isPulled } from "../merge.ts";
import { allFiles, chunksOf, REVISION_FORMAT, revisionSchema } from "../model.ts";
import { INDEX, isPause, isResourcePath, legacy } from "../names.ts";
import { NOTICES, PROBLEMS } from "../messages.ts";
import type { Device, ResourceRow, Store } from "../store.ts";
import { Api, ApiError, SpaceApi } from "./api.ts";
import type { Fetch } from "./api.ts";
import * as crypto from "./crypto.ts";

/** Everything a device needs to take part in a space. Secret. */
export const membershipSchema = z.object({
  /** Local name, the first segment of resource paths. */
  name: z.string(),
  server: z.string(),
  space: z.string(),
  token: z.string(),
  device: z.string(),
  signing: z.object({ publicKey: z.string(), privateKey: z.string() }),
  keyring: crypto.keyringSchema,
});
export type SpaceMembership = z.infer<typeof membershipSchema>;

const formatSchema = z.object({ minFormat: revisionSchema.shape.minFormat });
const deviceRecordSchema = z.object({ name: z.string(), slug: z.string(), publicKey: z.string() });
export type DeviceRecord = z.infer<typeof deviceRecordSchema>;

const PARALLEL = 8;
/** Content that the server cannot deliver is asked for again after this time. */
const RETRY = 10 * 60_000;

/** One object cannot be sent or received as it is. The others can. */
class ContentError extends Error {}

/** What is wrong with one resource, or null when the error concerns the whole connection. */
function problemOf(error: unknown): string | null {
  if (error instanceof ContentError) return error.message;
  const isDeclined = error instanceof ApiError && [400, 413].includes(error.status);
  return isDeclined ? PROBLEMS.declined : null;
}

/** Works on several items at once. After a failure it waits for running work, so none outlives the call. */
async function each<T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
  const queue = items.values();
  const errors: unknown[] = [];
  const worker = async () => {
    for (const item of queue) {
      if (errors.length > 0) return;
      try {
        await work(item);
      } catch (error) {
        errors.push(error);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, items.length) }, worker));
  if (errors.length > 0) throw errors[0];
}

function sealDevice(
  keyring: crypto.Keyring,
  space: string,
  device: Device,
  signing: crypto.SigningKeys,
): SealedDevice {
  const record: DeviceRecord = {
    name: device.name,
    slug: device.slug,
    publicKey: signing.publicKey,
  };
  const sealed = crypto.seal(
    keyring,
    `device|${space}|${device.id}`,
    Buffer.from(JSON.stringify(record)),
  );
  return { id: device.id, record: sealed.toString("base64") };
}

export interface ConnectOptions {
  device: Device;
  /** The device keeps its keys, so that it can leave a space and join it again. */
  signing: crypto.SigningKeys;
  fetch?: Fetch;
}

/** Creates a space on a server. Returns the recovery code, which is shown once and stored nowhere. */
export async function createSpace(
  server: string,
  accessToken: string,
  name: string,
  { device, signing, fetch }: ConnectOptions,
): Promise<{ membership: SpaceMembership; recoveryCode: string }> {
  const api = new Api(server, fetch);
  await api.check();
  const space = randomBytes(16).toString("base64url");
  const keyring = crypto.createKeyring();
  const recoveryCode = crypto.createRecoveryCode();
  const secret = crypto.recoverySecret(recoveryCode);
  const { id, authHash } = crypto.accessOf(secret);
  const { token } = await api.createSpace(accessToken, {
    space,
    device: sealDevice(keyring, space, device, signing),
    recovery: { id, authHash, sealedKeys: crypto.sealKeyring(secret, space, keyring) },
  });
  const membership = { name, server, space, token, device: device.id, signing, keyring };
  return { membership, recoveryCode };
}

/** Joins with the secret from an invitation or a recovery code. */
export async function joinSpace(
  { server, name, secret }: crypto.Invite,
  { device, signing, fetch }: ConnectOptions,
): Promise<SpaceMembership> {
  const api = new Api(server, fetch);
  await api.check();
  const { id, auth } = crypto.accessOf(secret);
  const { space, sealedKeys } = await api.openGrant({ id, auth });
  const keyring = crypto.openKeyring(secret, space, sealedKeys);
  const { token } = await api.join({
    id,
    auth,
    device: sealDevice(keyring, space, device, signing),
  });
  return { name, server, space, token, device: device.id, signing, keyring };
}

export interface SyncProgress {
  /** Changes received in the current sync so far. */
  received: number;
  /** Total expected in the current sync, when the server reports how many remain. */
  total?: number;
}

export interface SyncStatus {
  cursor: number;
  unsent: number;
  /** Present while pulling changes from the server. */
  progress?: SyncProgress;
  /** Changes from the server that this device refused, with the reason. */
  rejected: { resource: string; message: string }[];
}

interface Position {
  /** Every commit up to this number was received. */
  seq: number;
  /** The newest commit that this device knows the server has, its own included. */
  newest?: Place;
}

type Rejected = Record<string, { seq: number; message: string }>;

/** How far a sync has got, also between two reports of a long exchange. */
export function syncStatus(store: Store, name: string, space: string, sends: boolean): SyncStatus {
  const rejected = store.db.kv<Rejected>(`sync:${space}:rejected`) ?? {};
  return {
    cursor: store.db.kv<Position>(`sync:${space}:position`)?.seq ?? 0,
    // What the device says about itself is nothing that the user waits for.
    unsent: outgoing(store, name, sends).filter(
      ({ path }) => !path.startsWith(`${name}/system/device/`),
    ).length,
    rejected: Object.entries(rejected).map(([resource, r]) => ({ resource, message: r.message })),
  };
}

/** Even a mirror can stop the other devices and confirm that it has stopped. */
function outgoing(store: Store, name: string, sends: boolean): ResourceRow[] {
  const rows = store.unsent(name);
  return sends ? rows : rows.filter(({ path }) => isPause(path));
}

/** Keeps one local space and its encrypted copy on a server in step. */
export class SpaceSync {
  readonly membership: SpaceMembership;
  /** Off for devices that only receive. Only pause, resume and confirmations go out then. */
  sends = true;
  /** Called while pulling changes from the server, and once with `undefined` when done. */
  onProgress?: (progress: SyncProgress | undefined) => void;
  readonly #store: Store;
  readonly #api: SpaceApi;
  readonly #key: string;
  #retried?: number;
  #progress?: SyncProgress;
  /** When content that this device wants was last asked for in vain, by resource and revision. */
  readonly #lacking = new Map<string, { revision: string; time: number }>();
  #devices = new Map<string, DeviceRecord & { lastSeen: number }>();

  constructor(store: Store, membership: SpaceMembership, fetch?: Fetch) {
    this.membership = membership;
    this.#store = store;
    this.#api = new SpaceApi(new Api(membership.server, fetch), membership);
    this.#key = `sync:${membership.space}`;
  }

  get #position(): Position {
    return this.#store.db.kv<Position>(`${this.#key}:position`) ?? { seq: 0 };
  }

  /** Remember the server's mark even if we stop before the whole page is processed. */
  #remember({ seq, mark }: Place): void {
    const position = this.#position;
    if (seq <= (position.newest?.seq ?? 0)) return;
    position.newest = { seq, mark };
    this.#store.db.setKv(`${this.#key}:position`, position);
  }

  status(): SyncStatus {
    return {
      ...syncStatus(this.#store, this.membership.name, this.membership.space, this.sends),
      ...(this.#progress && { progress: this.#progress }),
    };
  }

  lastSync(): number | null {
    return this.#store.db.kv<number>(`${this.#key}:lastSync`) ?? null;
  }

  noteSynced(time: number): void {
    if (this.#store.db.sql.isOpen) this.#store.db.setKv(`${this.#key}:lastSync`, time);
  }

  /** Highest server change shown up to `upto`, with its random mark and no earlier commit missing or refused. */
  syncedPlace(upto: number): Place | null {
    let ceiling = this.#position.seq;
    for (const { seq } of Object.values(this.#rejected())) ceiling = Math.min(ceiling, seq - 1);
    const { name } = this.membership;
    const unseen = this.#store.db.get<{ seq: number | null }>(
      "SELECT min(seq) AS seq FROM moves WHERE position > ? AND seq IS NOT NULL AND instr(path, ? || '/') = 1",
      upto,
      name,
    )?.seq;
    if (unseen != null) ceiling = Math.min(ceiling, unseen - 1);
    const row = this.#store.db.get<Place>(
      "SELECT seq, mark FROM moves WHERE position <= ? AND seq IS NOT NULL AND mark IS NOT NULL AND seq <= ? AND instr(path, ? || '/') = 1 ORDER BY seq DESC LIMIT 1",
      upto,
      ceiling,
      name,
    );
    return row && row.seq > 0 ? row : null;
  }

  listen(onChange: () => void, signal: AbortSignal): Promise<void> {
    return this.#api.listen(onChange, signal);
  }

  /** Receives, merges and sends until neither side has anything new. */
  async sync(): Promise<void> {
    await this.#settle();
    for (let round = 0; round < 20; round++) {
      const rejected = await this.#pull();
      this.#store.observed(this.membership.name, Object.keys(rejected).length === 0);
      if (await this.#push(rejected)) return this.#complete();
    }
    throw new Error("Other devices keep changing the same content. Trying again later.");
  }

  /** Whether each commit was accepted must be known before anything is merged on top of it. */
  async #settle(): Promise<void> {
    const rows = this.#store.db.all<ResourceRow>(
      "SELECT * FROM resources WHERE inflight IS NOT NULL AND instr(path, ? || '/') = 1",
      this.membership.name,
    );
    await each(rows, async ({ path, inflight }) => {
      const seq = await this.#api.isAccepted(inflight as string);
      if (seq !== null) {
        this.#store.markAccepted(path, inflight as string, seq);
      } else {
        this.#store.db.run("UPDATE resources SET inflight = NULL WHERE path = ?", path);
      }
    });
  }

  /** Sends without merging. When another device was first, takes back the given change. */
  async sendFirst(path: string, change: string | null): Promise<boolean> {
    if (await this.#send(path)) return true;
    if (change) this.#store.undo(path, change);
    return false;
  }

  // Receiving

  async #pull(): Promise<Rejected> {
    let cursor = this.#position.seq;
    const rejected = this.#rejected();
    const before = Object.values(rejected);
    const due = this.#retried === undefined || Date.now() - this.#retried >= RETRY;
    // A restart may bring a reader that understands a newer format.
    const retry = due
      ? before
          .filter((r) => this.#retried === undefined || r.message !== PROBLEMS.newer)
          .map((r) => r.seq)
          .sort((a, b) => a - b)
      : [];
    const initial =
      !this.#store.db.kv<boolean>(`${this.#key}:synced`) &&
      this.lastSync() === null &&
      !this.#store.db.kv(`observed:${this.membership.name}`);
    let next = 0;
    let received = 0;
    let lastEmit = 0;
    const emitProgress = (total: number | undefined, force = false) => {
      if (total !== undefined ? total <= 0 : received <= 0) return;
      const now = performance.now();
      if (!force && now - lastEmit < 150) return;
      lastEmit = now;
      this.#progress = total !== undefined ? { received, total } : { received };
      this.onProgress?.(this.#progress);
    };
    const reasons = new Set(before.map((r) => r.message));
    try {
      for (;;) {
        // Each page covers all refusals in its range. Skip the gaps between pages.
        const seq = next < retry.length ? retry[next]! - 1 : cursor;
        const { commits, more, remaining, isRestored } = await this.#api.changes({
          seq,
          newest: this.#position.newest,
        });
        if (isRestored) {
          this.#store.startOver(this.membership.name, this.membership.space);
          this.#progress = undefined;
          return this.#pull();
        }
        const last = commits.at(-1);
        if (last) this.#remember(last);
        const start = cursor;
        let changed = false;
        let isBehind = more;
        let probe = next;
        let pageCount = 0;
        for (const commit of commits) {
          while (probe < retry.length && retry[probe]! < commit.seq) probe++;
          if (commit.seq <= start) {
            if (retry[probe] !== commit.seq) continue;
            if (rejected[commit.resource]?.seq !== commit.seq) {
              probe++;
              continue;
            }
            probe++;
          }
          pageCount++;
        }
        const total = remaining !== undefined ? received + pageCount + remaining : undefined;
        emitProgress(total, true);
        try {
          for (const commit of commits) {
            const { resource, seq } = commit;
            // Replaced revisions disappear from the feed. Their successors arrive as new changes.
            while (next < retry.length && retry[next]! < seq) next++;
            if (seq <= start) {
              if (retry[next] !== seq) continue;
              if (rejected[resource]?.seq !== seq) {
                next++;
                continue;
              }
            }
            const message = await this.#receive(commit, initial);
            received++;
            emitProgress(total);
            if (seq <= start) next++;
            else {
              cursor = seq;
              // Its index might already have been replaced. One more page checks all such changes.
              if (message === PROBLEMS.unavailable) isBehind = true;
            }
            if (message === "replaced") {
              isBehind = true;
              continue;
            }
            const previous = rejected[resource];
            if (message === null) {
              if (!previous) continue;
              delete rejected[resource];
            } else {
              if (previous?.seq === seq && previous.message === message) continue;
              rejected[resource] = { seq, message };
            }
            changed = true;
          }
        } finally {
          // A failed download leaves the rest of this page for the next attempt.
          if (changed || cursor !== start)
            this.#saveProgress(cursor, changed ? rejected : null, reasons);
          if (due && next === retry.length) this.#retried = Date.now();
        }
        if (!isBehind) {
          if (initial && this.#store.db.sql.isOpen) {
            this.#store.db.setKv(`${this.#key}:synced`, true);
          }
          emitProgress(total, true);
          return rejected;
        }
      }
    } finally {
      if (this.#progress !== undefined) {
        this.#progress = undefined;
        this.onProgress?.(undefined);
      }
    }
  }

  /** The cursor must never get ahead of the refusals, even after a crash. */
  #saveProgress(cursor: number, rejected: Rejected | null, reasons: Set<string>): void {
    const db = this.#store.db;
    if (!db.sql.isOpen) return;
    db.transaction(() => {
      db.setKv(`${this.#key}:position`, { ...this.#position, seq: cursor });
      if (!rejected) return;
      db.setKv(`${this.#key}:rejected`, rejected);
      for (const { message } of Object.values(rejected)) {
        if (reasons.has(message)) continue;
        reasons.add(message);
        this.#store.notice("rejected", null, NOTICES.refused);
      }
    });
  }

  /** Returns the reason for refusing a change, or null on success. */
  async #receive(commit: Commit, initial = false): Promise<string | null> {
    // Looked up first: a network failure here must not count as a bad commit.
    const sender = await this.#device(commit.device);
    let revision: Revision;
    try {
      revision = this.#decode(commit, sender);
    } catch (error) {
      return error instanceof crypto.NewerContent ? PROBLEMS.newer : PROBLEMS.invalid;
    }
    const { path } = revision;
    const row = this.#store.row(path);
    if (row?.server === revision.id) {
      this.#store.noteSeq(path, revision.id, commit.seq, commit.mark);
      return null;
    }
    if (this.#store.isSuperseded(path, revision.id)) {
      return PROBLEMS.older;
    }
    const content = row?.head === revision.id ? null : await this.fetchContent(revision);
    if (content?.newer) return PROBLEMS.newer;
    const lacking = content?.lacking ?? [];
    const index = revision.files.find((f) => f.path === INDEX);
    if (index && lacking.includes(index)) {
      this.#store.reportSync(path, PROBLEMS.unavailable);
      return PROBLEMS.unavailable;
    }
    // The content of a revision that was just replaced may be gone. Its successor follows.
    if (lacking.length > 0 && !(await this.#find(commit))) return "replaced";
    this.#rememberUploaded(revision);
    this.#store.integrate(revision, commit.seq, commit.mark, initial);
    if (isPause(path)) this.#store.flush();
    this.#store.reportSync(path, null);
    return null;
  }

  /** Asks for a commit again. Undefined when the server has replaced it since. */
  async #find({ resource, seq }: Pick<Commit, "resource" | "seq">): Promise<Commit | undefined> {
    const { commits } = await this.#api.changes({ seq: seq - 1 });
    return commits.find((c) => c.seq === seq && c.resource === resource);
  }

  #rejected(): Rejected {
    return this.#store.db.kv<Rejected>(`${this.#key}:rejected`) ?? {};
  }

  #decode(commit: Commit, sender: DeviceRecord | undefined): Revision {
    const { keyring, space, name } = this.membership;
    const payload = Buffer.from(commit.payload, "base64");
    if (!sender || !crypto.isSignedBy(sender.publicKey, payload, commit.signature)) {
      throw new Error("It is not signed by a known device");
    }
    const plain = crypto.open(keyring, commitContext(space, commit), payload);
    const value = JSON.parse(plain.toString(), (key, item) =>
      key === "__proto__" ? undefined : item,
    );
    const { minFormat = 1 } = formatSchema.parse(value);
    if (minFormat > REVISION_FORMAT) throw new crypto.NewerContent();
    const data = revisionSchema.parse(value);
    if (minFormat === 1) delete data.minFormat;
    const consistent =
      data.id === commit.revision &&
      data.parent === commit.parent &&
      data.device === commit.device &&
      crypto.hideName(keyring, "resource", data.path) === commit.resource;
    if (!consistent) throw new Error("Its content does not match its address");
    // Devices may call the same space by different local names.
    const path = `${name}/${data.path.split("/").slice(1).join("/")}`;
    if (!isResourcePath(path) || (!legacy(path) && minFormat < 2))
      throw new Error("Its address is not valid");
    return { ...data, path };
  }

  /**
   * Downloads what this device wants of a revision and does not have yet. Returns the number of
   * new pieces, and the files that the server cannot deliver intact.
   */
  async fetchContent(
    revision: Revision,
    wanted = allFiles(revision).filter((f) => this.#store.wantsContent(revision.path, f)),
  ): Promise<{ fetched: number; lacking: FileEntry[]; newer?: boolean }> {
    const missing = new Set(wanted.flatMap((f) => this.#store.blobs.missing(f)));
    let fetched = 0;
    let newer = false;
    await each([...missing], async (hash) => {
      const content = await this.#download(this.#blobId(revision.path, hash));
      if (content instanceof crypto.NewerContent) {
        newer = true;
        return;
      }
      if (!content || sha256(content) !== hash) return;
      this.#store.blobs.put(content);
      fetched++;
    });
    if (fetched === missing.size) return { fetched, lacking: [] };
    return {
      fetched,
      newer,
      lacking: wanted.filter((f) => this.#store.blobs.missing(f).length > 0),
    };
  }

  /** Returns null when the server has no intact copy. */
  async #download(id: string): Promise<Buffer | crypto.NewerContent | null> {
    let sealed: Uint8Array;
    try {
      sealed = await this.#api.download(id);
    } catch (error) {
      // 500: the server is there, but cannot read this object.
      if (error instanceof ApiError && [404, 500].includes(error.status)) return null;
      throw error;
    }
    try {
      return crypto.open(this.membership.keyring, `blob|${id}`, sealed);
    } catch (error) {
      return error instanceof crypto.NewerContent ? error : null;
    }
  }

  /** Downloads what the server could not deliver before, or what this device wants only now. */
  async #complete(): Promise<void> {
    const incomplete = this.#store.incomplete(this.membership.name);
    for (const path of this.#lacking.keys()) {
      if (incomplete.some((r) => r.path === path)) continue;
      this.#lacking.delete(path);
      this.#store.reportSync(path, null);
    }
    for (const revision of incomplete) {
      const { path, id } = revision;
      const last = this.#lacking.get(path);
      if (last?.revision === id && Date.now() - last.time < RETRY) continue;
      const { fetched, lacking, newer } = await this.fetchContent(revision);
      if (lacking.length === 0) this.#lacking.delete(path);
      else this.#lacking.set(path, { revision: id, time: newer ? Infinity : Date.now() });
      this.#store.reportSync(
        path,
        newer ? PROBLEMS.newer : lacking.length > 0 ? PROBLEMS.unavailable : null,
      );
      if (fetched > 0) this.#store.refresh(path);
    }
  }

  // Sending

  /** Returns false when another device was faster and its changes have to be merged first. */
  async #push(rejected: Rejected): Promise<boolean> {
    let complete = true;
    const send = async ({ path }: ResourceRow) => {
      // Leave local edits pending until we can merge the server's version.
      if (this.#resourceId(path) in rejected) return;
      try {
        if (await this.#send(path)) this.#store.reportSync(path, null);
        else complete = false;
      } catch (error) {
        const message = problemOf(error);
        if (message === null) throw error;
        this.#store.reportSync(path, message);
      }
    };
    const unsent = outgoing(this.#store, this.membership.name, this.sends);
    const controls = unsent.filter(({ path }) => isPause(path));
    await each(controls, send);
    if (!complete) return false;
    // Whoever asks who has stopped must not miss a new device, or wait for a removed one.
    const { name } = this.membership;
    if (this.#store.list(`${name}/system/pause`, { system: true, limit: 1 }).length > 0)
      await this.devices();
    // A device that still collects would bring back what was cleared with the subscription, so it hears
    // of the subscription first.
    await each(
      unsent.filter((row) => row.kind === "system" && !isPause(row.path)),
      send,
    );
    if (!complete) return false;
    await each(
      unsent.filter((row) => row.kind !== "system"),
      send,
    );
    return complete;
  }

  async #send(path: string): Promise<boolean> {
    const row = this.#store.row(path) as ResourceRow;
    const head = this.#store.revision(row.head) as Revision;
    if (row.server === row.head) return true;
    const { keyring, space, signing, device } = this.membership;
    // Intermediate local revisions stay local. The server gets one change on top of what it has.
    const revision: Revision = { ...head, path: canonicalPath(path), parent: row.server, device };
    const ids = {
      resource: this.#resourceId(path),
      revision: revision.id,
      parent: revision.parent,
      device,
    };
    const context = commitContext(space, ids);
    const payload = crypto.seal(keyring, context, Buffer.from(JSON.stringify(revision)));
    const commit = {
      resource: ids.resource,
      revision: ids.revision,
      parent: ids.parent,
      payload: payload.toString("base64"),
      signature: crypto.signContent(signing.privateKey, payload),
      blobs: [...this.#blobIds(head).keys()],
      transient: isPulled(head),
    };
    for (let attempt = 0; attempt < 3; attempt++) {
      await this.#uploadContent(head);
      this.#store.db.run("UPDATE resources SET inflight = ? WHERE path = ?", head.id, path);
      const result = await this.#api.commit(commit);
      if (result.status === "accepted") {
        this.#remember(result);
        this.#store.markAccepted(path, head.id, result.seq, result.mark);
        return true;
      }
      this.#store.db.run("UPDATE resources SET inflight = NULL WHERE path = ?", path);
      if (result.status === "behind") return false;
      for (const blob of result.missing) {
        this.#store.db.run("DELETE FROM uploaded WHERE space = ? AND blob = ?", space, blob);
      }
    }
    throw new Error(`Could not upload the content of ${path}`);
  }

  async #uploadContent(revision: Revision): Promise<void> {
    const blobs = this.#blobIds(revision);
    const known = (id: string) =>
      this.#store.db.get(
        "SELECT 1 FROM uploaded WHERE space = ? AND blob = ?",
        this.membership.space,
        id,
      );
    const unknown = [...blobs.keys()].filter((id) => !known(id));
    if (unknown.length === 0) return;
    const missing = new Set(await this.#api.missing(unknown));
    await each(unknown, async (id) => {
      if (missing.has(id)) {
        const content = this.#store.blobs.get(blobs.get(id) as string);
        if (!content) throw new ContentError(PROBLEMS.absent);
        await this.#api.upload(id, crypto.seal(this.membership.keyring, `blob|${id}`, content));
      }
      this.#markUploaded(id);
    });
  }

  #markUploaded(id: string): void {
    this.#store.db.run("INSERT OR IGNORE INTO uploaded VALUES (?, ?)", this.membership.space, id);
  }

  #rememberUploaded(revision: Revision): void {
    this.#store.db.transaction(() => {
      for (const id of this.#blobIds(revision).keys()) this.#markUploaded(id);
    });
  }

  #blobIds(revision: Revision): Map<string, string> {
    const hashes = allFiles(revision).flatMap(chunksOf);
    return new Map(hashes.map((hash) => [this.#blobId(revision.path, hash), hash]));
  }

  #resourceId(path: string): string {
    return crypto.hideName(this.membership.keyring, "resource", canonicalPath(path));
  }

  /** Includes the address, so the server cannot see that two resources share content. */
  #blobId(path: string, hash: string): string {
    return crypto.hideName(this.membership.keyring, "blob", `${canonicalPath(path)}\0${hash}`);
  }

  // Devices

  async #device(id: string): Promise<DeviceRecord | undefined> {
    if (!this.#devices.has(id)) await this.devices();
    return this.#devices.get(id);
  }

  /** Includes devices that have never sent a report, such as a mirror. */
  members(): { id: string; name: string }[] {
    return this.#store.db.kv<{ id: string; name: string }[]>(`${this.#key}:members`) ?? [];
  }

  /** Compare two observations on the same server clock. Neither device needs the right time. */
  unseenSince(device: string, duration: number): number | undefined {
    const now = this.#devices.get(this.membership.device)?.lastSeen;
    const seen = this.#devices.get(device)?.lastSeen;
    return now && seen && now - seen >= duration ? seen : undefined;
  }

  async devices() {
    const { keyring, space } = this.membership;
    const devices = [];
    for (const { id, record, ...rest } of await this.#api.devices()) {
      try {
        const sealed = Buffer.from(record, "base64");
        const plain = crypto.open(keyring, `device|${space}|${id}`, sealed);
        const known = deviceRecordSchema.parse(JSON.parse(plain.toString()));
        this.#devices.set(id, { ...known, lastSeen: rest.lastSeen });
        devices.push({ id, name: known.name, slug: known.slug, ...rest });
      } catch {
        // Added by someone without the space key. Its commits will be refused.
      }
    }
    const members = devices.filter((d) => !d.revoked).map(({ id, name }) => ({ id, name }));
    if (this.#store.db.sql.isOpen) this.#store.db.setKv(`${this.#key}:members`, members);
    return devices;
  }

  usage() {
    return this.#api.usage();
  }

  async revoke(device: string): Promise<void> {
    await this.#api.revoke(device);
    this.#store.db.setKv(
      `${this.#key}:members`,
      this.members().filter(({ id }) => id !== device),
    );
  }

  /** Text that lets one more device join within ten minutes. */
  async invite(): Promise<string> {
    const { space, keyring, server, name } = this.membership;
    const secret = randomBytes(32);
    const { id, authHash } = crypto.accessOf(secret);
    const sealedKeys = crypto.sealKeyring(secret, space, keyring);
    await this.#api.grant({ id, authHash, sealedKeys, expiresIn: 600 });
    return crypto.formatInvite({ server, name, secret });
  }

  /** Replaces the recovery code. The old one stops working. */
  async renewRecoveryCode(): Promise<string> {
    const { space, keyring } = this.membership;
    const code = crypto.createRecoveryCode();
    const secret = crypto.recoverySecret(code);
    const { id, authHash } = crypto.accessOf(secret);
    await this.#api.grant({ id, authHash, sealedKeys: crypto.sealKeyring(secret, space, keyring) });
    return code;
  }
}

/** The space's local name can differ between devices, so shared data uses a fixed one. */
function canonicalPath(path: string): string {
  return `space/${path.split("/").slice(1).join("/")}`;
}

function commitContext(
  space: string,
  commit: Pick<Commit, "resource" | "revision" | "parent" | "device">,
): string {
  const { resource, revision, parent, device } = commit;
  return `commit|${space}|${resource}|${revision}|${parent ?? ""}|${device}`;
}
