import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { FileContent } from "@sowuu/sdk";
import type { Config } from "./config.ts";
import { readConfig, Secrets, writeConfig } from "./config.ts";
import type { Revision } from "./model.ts";
import { INDEX, isWithin, pathOf, uriOf } from "./names.ts";
import { copyName, Store } from "./store.ts";
import type { DiskPolicy, Notice } from "./store.ts";
import { parseInvite, recoverySecret } from "./sync/crypto.ts";
import { SyncRunner } from "./sync/runner.ts";
import type { SpaceStatus } from "./sync/runner.ts";
import { createSpace, joinSpace, membershipSchema, SpaceSync } from "./sync/space.ts";
import type { SpaceMembership } from "./sync/space.ts";
import { VERSION } from "./version.ts";
import { Watcher } from "./watcher.ts";

export interface CoreEvents {
  /** Addresses of changed resources. */
  change: [uris: string[]];
  status: [];
}

export interface RevisionSummary {
  id: string;
  time: number;
  device: string;
  actor: string | null;
  deleted: boolean;
  files: { path: string; size: number }[];
  /** False when this device would have to download the content first. */
  available: boolean;
}

const SPACE_SECRET = "space:";

export class NotSetUpError extends Error {
  constructor() {
    super(
      "Sowuu is not set up on this device. Run `sowuu init`, or `sowuu join` with an invitation.",
    );
  }
}

/** One device's complete Sowuu, without any user interface. */
export class Core {
  readonly home: string;
  readonly store: Store;
  readonly secrets: Secrets;
  readonly events = new EventEmitter<CoreEvents>();
  readonly #lock: DatabaseSync;
  readonly #watcher: Watcher;
  readonly #spaces = new Map<string, SyncRunner>();
  #config: Config;

  constructor(home: string) {
    const config = readConfig(home);
    if (!config) throw new NotSetUpError();
    this.home = home;
    this.#config = config;
    this.#lock = lockHome(home);
    this.secrets = new Secrets(home);
    this.store = new Store({
      root: config.root,
      home,
      device: config.device,
      policy: config.policy,
    });
    this.#watcher = new Watcher(this.store);
    this.store.events.on("change", (paths) => {
      this.events.emit("change", paths.map(uriOf));
      for (const runner of this.#spaces.values()) {
        if (runner.status().unsent > 0) runner.kick();
      }
    });
    this.store.events.on("notice", () => this.events.emit("status"));
  }

  async start(): Promise<void> {
    await this.#watcher.start();
    for (const name of this.secrets.names(SPACE_SECRET)) {
      const secret = this.secrets.get(SPACE_SECRET + name) as string;
      this.#connect(membershipSchema.parse(JSON.parse(secret)));
    }
  }

  async stop(): Promise<void> {
    await this.#watcher.stop();
    await Promise.all([...this.#spaces.values()].map((runner) => runner.stop()));
    this.store.close();
    this.#lock.close();
  }

  // Overview

  status() {
    return {
      version: VERSION,
      pid: process.pid,
      root: this.store.root,
      device: this.store.device,
      policy: this.store.policy,
      receiveOnly: this.#config.receiveOnly,
      resources: this.store.count(),
      paused: this.store.paused() ?? null,
      conflicts: this.store.conflicted(),
      problems: this.store.problems(),
      notices: this.store.notices(),
      spaces: [...this.#spaces.values()].map((runner): SpaceStatus => runner.status()),
    };
  }

  dismissNotice({ id }: { id: Notice["id"] }): void {
    this.store.dismissNotice(id);
    this.events.emit("status");
  }

  // Resources

  list({ prefix = "", limit = 200 }: { prefix?: string; limit?: number }) {
    return this.store.list(prefix, { limit });
  }

  groups() {
    return this.store.groups();
  }

  search({ query, prefix, limit }: { query: string; prefix?: string; limit?: number }) {
    return this.store.search(query, { prefix, limit });
  }

  read({ uri }: { uri: string }) {
    const resource = this.store.read(uri);
    if (!resource) return null;
    const path = pathOf(uri);
    const head = this.store.head(path) as Revision;
    return {
      ...resource,
      kind: head.kind,
      origin: head.origin ?? null,
      conflicts: head.conflicts.map((c) => ({
        id: c.id,
        device: c.device,
        dir: join(resource.dir, "conflicts", copyName(c)),
        files: c.files.map((f) => f.path),
      })),
      backlinks: this.store.backlinks(path),
    };
  }

  history({ uri }: { uri: string }): RevisionSummary[] {
    return this.store.history(pathOf(uri)).map((r) => ({
      id: r.id,
      time: r.time,
      device: r.device,
      actor: r.actor,
      deleted: r.deleted,
      files: r.files.map(({ path, size }) => ({ path, size })),
      available: r.files.every((f) => this.store.blobs.missing(f).length === 0),
    }));
  }

  /** Text of one file in one revision. */
  readRevision({ uri, revision, file = INDEX }: { uri: string; revision: string; file?: string }) {
    const found = this.store.revision(revision);
    if (found?.path !== pathOf(uri)) throw new Error("No such revision");
    const entry = found.files.find((f) => f.path === file);
    return entry ? (this.store.blobs.read(entry)?.toString("utf8") ?? null) : null;
  }

  restore({ uri, revision, actor }: { uri: string; revision: string; actor?: string }): void {
    this.store.restore(pathOf(uri), revision, actor ?? null);
  }

  /** Creates or replaces files of a resource the user writes. Other files stay as they are. */
  write({
    uri,
    files,
    actor,
  }: {
    uri: string;
    files: Record<string, FileContent>;
    actor?: string;
  }) {
    const path = pathOf(uri);
    const head = this.store.head(path);
    if (head && !head.deleted && head.kind !== "authored") {
      throw new Error(
        "This content comes from an extension and is read-only. Write a note instead.",
      );
    }
    const current = Object.fromEntries((head?.files ?? []).map((f) => [f.path, f]));
    const revision = this.store.put(path, { ...current, ...files }, { actor: actor ?? null });
    return { uri: uriOf(path), revision: revision.id };
  }

  remove({ uri, actor }: { uri: string; actor?: string }): void {
    this.store.delete(pathOf(uri), actor ?? null);
  }

  resolve(request: {
    uri: string;
    conflict: string;
    use: "current" | "copy";
    actor?: string;
  }): void {
    const { uri, conflict, use, actor } = request;
    this.store.resolveConflict(pathOf(uri), conflict, use, actor ?? null);
  }

  /** Downloads attachments that this device skipped because of their size. */
  async fetch({ uri }: { uri: string }): Promise<void> {
    const path = pathOf(uri);
    const head = this.store.head(path);
    if (!head) throw new Error("No such resource");
    this.store.pin(path);
    const runner = [...this.#spaces.values()].find((r) => isWithin(path, r.space.membership.name));
    await runner?.space.fetchContent(head);
    this.store.refresh(path);
  }

  async scan({ confirmDeletions }: { confirmDeletions?: boolean } = {}): Promise<void> {
    await this.store.scan({ confirmDeletions });
    this.store.flush();
    this.events.emit("status");
  }

  restoreMissing(): void {
    this.store.restoreMissing();
    this.events.emit("status");
  }

  // This device

  configure({ policy, receiveOnly }: { policy?: DiskPolicy; receiveOnly?: boolean }): void {
    this.#config = {
      ...this.#config,
      ...(policy && { policy }),
      ...(receiveOnly !== undefined && { receiveOnly }),
    };
    writeConfig(this.home, this.#config);
    if (policy) this.store.applyPolicy(policy);
    for (const runner of this.#spaces.values()) {
      runner.space.sends = !this.#config.receiveOnly;
      runner.kick();
    }
    this.events.emit("status");
  }

  // Sync

  #connect(membership: SpaceMembership): SyncRunner {
    const space = new SpaceSync(this.store, membership);
    space.sends = !this.#config.receiveOnly;
    const runner = new SyncRunner(space, () => this.events.emit("status"));
    this.#spaces.set(membership.name, runner);
    runner.start();
    return runner;
  }

  #remember(membership: SpaceMembership): SyncRunner {
    this.secrets.set(SPACE_SECRET + membership.name, JSON.stringify(membership));
    return this.#connect(membership);
  }

  #assertUnconnected(name: string): void {
    if (this.#spaces.has(name)) throw new Error(`The space "${name}" is already connected`);
    const cloud = /(^|[\\/])(Mobile Documents|CloudStorage|Dropbox|OneDrive|Google Drive)([\\/]|$)/;
    if (cloud.test(this.store.root)) {
      throw new Error(`${this.store.root} is already synced by another service. Move it first.`);
    }
  }

  #runner(space = "personal"): SyncRunner {
    const runner = this.#spaces.get(space);
    if (!runner) throw new Error("This device is not connected to a sync server");
    return runner;
  }

  /** Starts syncing a space through a server. The returned recovery code is shown only once. */
  async connect(request: { server: string; token: string; space?: string }) {
    const { server, token, space = "personal" } = request;
    this.#assertUnconnected(space);
    const options = { device: this.store.device };
    const { membership, recoveryCode } = await createSpace(server, token, space, options);
    this.#remember(membership);
    return { recoveryCode };
  }

  async join(
    request: { invite: string } | { server: string; recoveryCode: string; space?: string },
  ) {
    const invite =
      "invite" in request
        ? parseInvite(request.invite)
        : {
            server: request.server,
            name: request.space ?? "personal",
            secret: recoverySecret(request.recoveryCode),
          };
    this.#assertUnconnected(invite.name);
    const membership = await joinSpace(invite, { device: this.store.device });
    this.#remember(membership);
    return { space: membership.name, server: membership.server };
  }

  async sync(): Promise<void> {
    await this.scan();
    await Promise.all([...this.#spaces.values()].map((runner) => runner.now()));
  }

  invite({ space }: { space?: string } = {}): Promise<string> {
    return this.#runner(space).space.invite();
  }

  renewRecoveryCode({ space }: { space?: string } = {}): Promise<string> {
    return this.#runner(space).space.renewRecoveryCode();
  }

  devices({ space }: { space?: string } = {}) {
    return this.#runner(space).space.devices();
  }

  async revoke({ device, space }: { device: string; space?: string }): Promise<void> {
    await this.#runner(space).space.revoke(device);
  }

  /** Stops syncing on this device. Local files stay. */
  async disconnect({ space = "personal" }: { space?: string } = {}): Promise<void> {
    await this.#runner(space).stop();
    this.#spaces.delete(space);
    this.secrets.set(SPACE_SECRET + space, null);
    this.events.emit("status");
  }
}

/** Two processes working on the same directory would undo each other's work. */
function lockHome(home: string): DatabaseSync {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const lock = new DatabaseSync(join(home, "lock.db"), { timeout: 0 });
  try {
    lock.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT;");
  } catch {
    lock.close();
    throw new Error("Sowuu is already running on this device");
  }
  return lock;
}
