import { randomBytes } from "node:crypto";
import type { Commit, Place, SealedDevice } from "@sowuu/server/protocol";
import { z } from "zod";
import { sha256 } from "../blobs.ts";
import type { Revision } from "../model.ts";
import type { FileEntry } from "../model.ts";
import { isPulled } from "../merge.ts";
import { allFiles, chunksOf } from "../model.ts";
import { fileNameProblem, INDEX, isResourcePath } from "../names.ts";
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

const HASH = z.string().regex(/^[0-9a-f]{64}$/);
const fileSchema = z.object({
  path: z.string().refine((path) => fileNameProblem(path) === null, "Unsafe file name"),
  size: z.number().int().nonnegative(),
  hash: HASH,
  chunks: z.array(HASH).optional(),
});
const revisionSchema = z.object({
  id: z.string(),
  path: z.string().refine((path) => isResourcePath(path), "Unsafe resource path"),
  parent: z.string().nullable(),
  merged: z.string().nullable(),
  device: z.string(),
  actor: z.string().nullable(),
  time: z.number(),
  kind: z.enum(["authored", "synced", "derived", "system"]),
  deleted: z.boolean(),
  files: z.array(fileSchema),
  conflicts: z.array(
    z.object({
      id: z.string().regex(/^[a-z0-9]{6,64}$/),
      device: z.string().regex(/^[a-z0-9-]{1,64}$/),
      files: z.array(fileSchema),
      base: z.array(fileSchema),
    }),
  ),
  origin: z
    .object({
      extension: z.string(),
      source: z.string().optional(),
      relation: z.enum(["own", "followed"]).optional(),
      goneUpstream: z.boolean().optional(),
    })
    .optional(),
});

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

export interface SyncStatus {
  cursor: number;
  unsent: number;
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

/** Keeps one local space and its encrypted copy on a server in step. */
export class SpaceSync {
  readonly membership: SpaceMembership;
  /** Off for devices that only receive. Local changes then stay local. */
  sends = true;
  readonly #store: Store;
  readonly #api: SpaceApi;
  readonly #key: string;
  #retried = 0;
  /** When content that this device wants was last asked for in vain, by resource and revision. */
  readonly #lacking = new Map<string, { revision: string; time: number }>();
  #devices = new Map<string, DeviceRecord>();

  constructor(store: Store, membership: SpaceMembership, fetch?: Fetch) {
    this.membership = membership;
    this.#store = store;
    this.#api = new SpaceApi(new Api(membership.server, fetch), membership);
    this.#key = `sync:${membership.space}`;
  }

  get #position(): Position {
    return this.#store.db.kv<Position>(`${this.#key}:position`) ?? { seq: 0 };
  }

  #remember({ seq, mark }: Place, received = false): void {
    const before = this.#position;
    const position: Position = {
      seq: received ? seq : before.seq,
      newest: seq > (before.newest?.seq ?? 0) ? { seq, mark } : before.newest,
    };
    this.#store.db.setKv(`${this.#key}:position`, position);
  }

  status(): SyncStatus {
    return {
      cursor: this.#position.seq,
      // What the device says about itself is nothing that the user waits for.
      unsent: this.sends
        ? this.#store
            .unsent(this.membership.name)
            .filter(({ path }) => !path.startsWith(`${this.membership.name}/system/device/`)).length
        : 0,
      rejected: Object.entries(this.#rejected()).map(([resource, r]) => ({
        resource,
        message: r.message,
      })),
    };
  }

  listen(onChange: () => void, signal: AbortSignal): Promise<void> {
    return this.#api.listen(onChange, signal);
  }

  /** Receives, merges and sends until neither side has anything new. */
  async sync(): Promise<void> {
    await this.#settle();
    await this.#retryRejected();
    for (let round = 0; round < 20; round++) {
      await this.#pull();
      if (!this.sends || (await this.#push())) return this.#complete();
    }
    throw new Error("Other devices keep changing the same content. Trying again later.");
  }

  /** Whether each commit was accepted must be known before anything is merged on top of it. */
  async #settle(): Promise<void> {
    const rows = this.#store.db.all<ResourceRow>(
      "SELECT * FROM resources WHERE inflight IS NOT NULL AND path LIKE ? || '/%'",
      this.membership.name,
    );
    await each(rows, async ({ path, inflight }) => {
      if (await this.#api.isAccepted(inflight as string)) {
        this.#store.markAccepted(path, inflight as string);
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

  async #pull(): Promise<void> {
    for (;;) {
      const { commits, more, isRestored } = await this.#api.changes(this.#position);
      if (isRestored) {
        // The server came back from a backup and lacks changes that it had before.
        this.#store.startOver(this.membership.name, this.membership.space);
        continue;
      }
      let isBehind = more;
      for (const commit of commits) {
        if ((await this.#receive(commit)) === "replaced") isBehind = true;
        this.#remember(commit, true);
      }
      if (!isBehind) return;
    }
  }

  async #receive(commit: Commit): Promise<"replaced" | void> {
    // Looked up first: a network failure here must not count as a bad commit.
    const sender = await this.#device(commit.device);
    let revision: Revision;
    try {
      revision = this.#decode(commit, sender);
    } catch (error) {
      this.#reject(commit, (error as Error).message);
      return;
    }
    const { path } = revision;
    const row = this.#store.row(path);
    if (row?.server === revision.id) return this.#reject(commit, null);
    if (this.#store.isSuperseded(path, revision.id)) {
      return this.#reject(commit, "It is older than what this device already received");
    }
    const lacking = row?.head === revision.id ? [] : (await this.fetchContent(revision)).lacking;
    // The content of a revision that was just replaced may be gone. Its successor follows.
    if (lacking.length > 0 && !(await this.#find(commit))) return "replaced";
    const index = revision.files.find((f) => f.path === INDEX);
    if (index && lacking.includes(index)) {
      this.#store.reportSync(path, PROBLEMS.unavailable);
      return this.#reject(commit, PROBLEMS.unavailable);
    }
    this.#rememberUploaded(revision);
    this.#store.integrate(revision);
    this.#store.reportSync(path, null);
    this.#reject(commit, null);
  }

  /** Asks for a commit again. Undefined when the server has replaced it since. */
  async #find({ resource, seq }: Pick<Commit, "resource" | "seq">): Promise<Commit | undefined> {
    const { commits } = await this.#api.changes({ seq: seq - 1 });
    return commits.find((c) => c.seq === seq && c.resource === resource);
  }

  #rejected(): Rejected {
    return this.#store.db.kv<Rejected>(`${this.#key}:rejected`) ?? {};
  }

  #reject({ resource, seq }: Pick<Commit, "resource" | "seq">, message: string | null): void {
    const rejected = this.#rejected();
    if (message === null && !(resource in rejected)) return;
    if (message === null) delete rejected[resource];
    else {
      if (rejected[resource]?.message !== message) {
        this.#store.notice("rejected", null, NOTICES.refused);
      }
      rejected[resource] = { seq, message };
    }
    this.#store.db.setKv(`${this.#key}:rejected`, rejected);
  }

  /** What could not be read before may be readable now, for example after an update. */
  async #retryRejected(): Promise<void> {
    if (Date.now() - this.#retried < RETRY) return;
    for (const [resource, { seq }] of Object.entries(this.#rejected())) {
      const commit = await this.#find({ resource, seq });
      if (commit) await this.#receive(commit);
      else this.#reject({ resource, seq }, null);
    }
    this.#retried = Date.now();
  }

  #decode(commit: Commit, sender: DeviceRecord | undefined): Revision {
    const { keyring, space, name } = this.membership;
    const payload = Buffer.from(commit.payload, "base64");
    if (!sender || !crypto.isSignedBy(sender.publicKey, payload, commit.signature)) {
      throw new Error("It is not signed by a known device");
    }
    const plain = crypto.open(keyring, commitContext(space, commit), payload);
    const data = revisionSchema.parse(JSON.parse(plain.toString()));
    const consistent =
      data.id === commit.revision &&
      data.parent === commit.parent &&
      data.device === commit.device &&
      crypto.hideName(keyring, "resource", data.path) === commit.resource;
    if (!consistent) throw new Error("Its content does not match its address");
    // Devices may call the same space by different local names.
    const path = `${name}/${data.path.split("/").slice(1).join("/")}`;
    if (!isResourcePath(path)) throw new Error("Its address is not valid");
    return { ...data, path };
  }

  /**
   * Downloads what this device wants of a revision and does not have yet. Returns the number of
   * new pieces, and the files that the server cannot deliver intact.
   */
  async fetchContent(revision: Revision): Promise<{ fetched: number; lacking: FileEntry[] }> {
    const wanted = allFiles(revision).filter((f) => this.#store.wantsContent(revision.path, f));
    const missing = new Set(wanted.flatMap((f) => this.#store.blobs.missing(f)));
    let fetched = 0;
    await each([...missing], async (hash) => {
      const content = await this.#download(this.#blobId(revision.path, hash));
      if (!content || sha256(content) !== hash) return;
      this.#store.blobs.put(content);
      fetched++;
    });
    if (fetched === missing.size) return { fetched, lacking: [] };
    return { fetched, lacking: wanted.filter((f) => this.#store.blobs.missing(f).length > 0) };
  }

  /** Returns null when the server has no intact copy. */
  async #download(id: string): Promise<Buffer | null> {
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
    } catch {
      return null;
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
      const { fetched, lacking } = await this.fetchContent(revision);
      if (lacking.length === 0) this.#lacking.delete(path);
      else this.#lacking.set(path, { revision: id, time: Date.now() });
      this.#store.reportSync(path, lacking.length > 0 ? PROBLEMS.unavailable : null);
      if (fetched > 0) this.#store.refresh(path);
    }
  }

  // Sending

  /** Returns false when another device was faster and its changes have to be merged first. */
  async #push(): Promise<boolean> {
    let complete = true;
    await each(this.#store.unsent(this.membership.name), async ({ path }) => {
      try {
        if (await this.#send(path)) this.#store.reportSync(path, null);
        // What the server has instead cannot be merged while this device refuses it.
        else if (!(this.#resourceId(path) in this.#rejected())) complete = false;
      } catch (error) {
        const message = problemOf(error);
        if (message === null) throw error;
        this.#store.reportSync(path, message);
      }
    });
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
        this.#store.markAccepted(path, head.id);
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

  async devices() {
    const { keyring, space } = this.membership;
    const devices = [];
    for (const { id, record, ...rest } of await this.#api.devices()) {
      try {
        const sealed = Buffer.from(record, "base64");
        const plain = crypto.open(keyring, `device|${space}|${id}`, sealed);
        const known = deviceRecordSchema.parse(JSON.parse(plain.toString()));
        this.#devices.set(id, known);
        devices.push({ id, name: known.name, slug: known.slug, ...rest });
      } catch {
        // Added by someone without the space key. Its commits will be refused.
      }
    }
    return devices;
  }

  revoke(device: string): Promise<unknown> {
    return this.#api.revoke(device);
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
