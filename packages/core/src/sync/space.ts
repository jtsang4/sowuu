import { randomBytes } from "node:crypto";
import type { Commit, SealedDevice } from "@sowuu/server/protocol";
import { z } from "zod";
import { sha256 } from "../blobs.ts";
import type { Revision } from "../model.ts";
import { allFiles, chunksOf } from "../model.ts";
import { fileNameProblem, isResourcePath } from "../names.ts";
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

type Rejected = Record<string, { seq: number; message: string }>;

/** Keeps one local space and its encrypted copy on a server in step. */
export class SpaceSync {
  readonly membership: SpaceMembership;
  /** Off for devices that only receive. Local changes then stay local. */
  sends = true;
  readonly #store: Store;
  readonly #api: SpaceApi;
  readonly #key: string;
  #retried = false;
  #devices = new Map<string, DeviceRecord>();

  constructor(store: Store, membership: SpaceMembership, fetch?: Fetch) {
    this.membership = membership;
    this.#store = store;
    this.#api = new SpaceApi(new Api(membership.server, fetch), membership);
    this.#key = `sync:${membership.space}`;
  }

  get #cursor(): number {
    return this.#store.db.kv<number>(`${this.#key}:cursor`) ?? 0;
  }

  status(): SyncStatus {
    return {
      cursor: this.#cursor,
      unsent: this.sends ? this.#store.unsent(this.membership.name).length : 0,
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
    this.#retryRejected();
    for (let round = 0; round < 20; round++) {
      await this.#pull();
      if (!this.sends || (await this.#push())) return;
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

  /** Sends one change without merging. When another device was first, takes the change back. */
  async sendFirst(path: string): Promise<boolean> {
    if (await this.#send(path)) return true;
    this.#store.undoUnsent(path);
    return false;
  }

  // Receiving

  async #pull(): Promise<void> {
    let retries = 0;
    for (;;) {
      const { commits, more } = await this.#api.changes(this.#cursor);
      try {
        for (const commit of commits) {
          await this.#receive(commit);
          this.#store.db.setKv(`${this.#key}:cursor`, commit.seq);
        }
      } catch (error) {
        // The content of a revision that was just replaced may already be gone. Its successor is
        // in the next answer.
        if (error instanceof ApiError && error.status === 404 && retries++ < 5) continue;
        throw error;
      }
      if (!more) return;
    }
  }

  async #receive(commit: Commit): Promise<void> {
    // Looked up first: a network failure here must not count as a bad commit.
    const sender = await this.#device(commit.device);
    let revision: Revision;
    try {
      revision = this.#decode(commit, sender);
    } catch (error) {
      this.#reject(commit, (error as Error).message);
      return;
    }
    const row = this.#store.row(revision.path);
    if (row?.server === revision.id) return;
    if (row?.head !== revision.id) await this.fetchContent(revision);
    this.#rememberUploaded(revision);
    this.#store.integrate(revision);
    this.#reject(commit, null);
  }

  #rejected(): Rejected {
    return this.#store.db.kv<Rejected>(`${this.#key}:rejected`) ?? {};
  }

  #reject({ resource, seq }: Commit, message: string | null): void {
    const rejected = this.#rejected();
    if (message === null && !(resource in rejected)) return;
    if (message === null) delete rejected[resource];
    else {
      if (rejected[resource]?.message !== message) {
        this.#store.notice("rejected", null, `Refused a change from the server. ${message}`);
      }
      rejected[resource] = { seq, message };
    }
    this.#store.db.setKv(`${this.#key}:rejected`, rejected);
  }

  /** What could not be read before may be readable now, for example after an update. */
  #retryRejected(): void {
    if (this.#retried) return;
    this.#retried = true;
    const earliest = Math.min(...Object.values(this.#rejected()).map((r) => r.seq - 1));
    if (earliest < this.#cursor) this.#store.db.setKv(`${this.#key}:cursor`, earliest);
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
    return { ...data, path: `${name}/${data.path.split("/").slice(1).join("/")}` };
  }

  /** Downloads what this device wants of a revision and does not have yet. */
  async fetchContent(revision: Revision): Promise<void> {
    const wanted = new Set<string>();
    for (const entry of allFiles(revision)) {
      if (!this.#store.wantsContent(revision.path, entry)) continue;
      for (const hash of this.#store.blobs.missing(entry)) wanted.add(hash);
    }
    await each([...wanted], async (hash) => {
      const id = this.#blobId(revision.path, hash);
      const content = crypto.open(
        this.membership.keyring,
        `blob|${id}`,
        await this.#api.download(id),
      );
      if (sha256(content) !== hash) throw new Error("Downloaded content does not match its hash");
      this.#store.blobs.put(content);
    });
  }

  // Sending

  /** Returns false when another device was faster and its changes have to be merged first. */
  async #push(): Promise<boolean> {
    let complete = true;
    await each(this.#store.unsent(this.membership.name), async ({ path }) => {
      if (!(await this.#send(path))) complete = false;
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
      resource: crypto.hideName(keyring, "resource", revision.path),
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
      transient: head.kind === "synced" || head.kind === "derived",
    };
    for (let attempt = 0; attempt < 3; attempt++) {
      await this.#uploadContent(head);
      this.#store.db.run("UPDATE resources SET inflight = ? WHERE path = ?", head.id, path);
      const result = await this.#api.commit(commit);
      if (result.status === "accepted") {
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
        if (!content) throw new Error(`Content of ${revision.path} is not on this device`);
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
