import { join } from "node:path";
import { onTestFinished } from "vite-plus/test";
import { DiskStorage, SyncServer } from "@sowuu/server";
import { allFiles, chunksOf } from "../src/model.ts";
import { randomId } from "../src/names.ts";
import { Store } from "../src/store.ts";
import type { DiskPolicy } from "../src/store.ts";
import { Api, SpaceApi } from "../src/sync/api.ts";
import { createSigningKeys, hideName, parseInvite, seal, signContent } from "../src/sync/crypto.ts";
import { createSpace, joinSpace, SpaceSync } from "../src/sync/space.ts";
import type { SpaceMembership } from "../src/sync/space.ts";
import { openStore, tempDir, write } from "./helpers.ts";

export type Fault = (when: "before" | "after", url: string) => void;

export class Machine {
  store: Store;
  sync!: SpaceSync;
  readonly dir: string;
  readonly name: string;
  readonly world: World;
  membership!: SpaceMembership;

  constructor(world: World, name: string, policy: DiskPolicy = {}) {
    this.world = world;
    this.name = name;
    this.dir = join(world.dir, name);
    this.store = openStore(this.dir, `${name}-device`, { policy });
  }

  connect(membership: SpaceMembership): void {
    this.membership = membership;
    this.sync = new SpaceSync(this.store, membership, this.world.fetch);
  }

  /** Stops the process: nothing more reaches the database, and nothing finishes. */
  kill(): never {
    this.store.db.close();
    throw new Error("killed");
  }

  /** Opens the store again, after closing it unless it was killed. */
  restart(): void {
    const { policy } = this.store;
    if (this.store.db.sql.isOpen) this.store.close();
    this.store = openStore(this.dir, `${this.name}-device`, { policy });
    this.connect(this.membership);
  }

  async cycle(): Promise<void> {
    await this.store.scan();
    await this.sync.sync();
    this.store.flush();
  }
}

export class World {
  readonly dir = tempDir();
  readonly storage = new DiskStorage(join(this.dir, "server/blobs"));
  readonly server: SyncServer;
  fault: Fault = () => {};
  machines: Machine[] = [];
  recoveryCode = "";

  constructor(page?: number) {
    this.server = new SyncServer({
      dataDir: join(this.dir, "server"),
      storage: this.storage,
      page,
    });
    onTestFinished(() => this.server.close());
  }

  readonly fetch = async (url: string, init?: RequestInit): Promise<Response> => {
    this.fault("before", url);
    const response = await this.server.app.request(url, init);
    this.fault("after", url);
    return response;
  };

  async add(name: string, policy?: DiskPolicy): Promise<Machine> {
    const machine = new Machine(this, name, policy);
    const { device } = machine.store;
    const options = { device, signing: createSigningKeys(), fetch: this.fetch };
    const first = this.machines[0];
    if (first) {
      const invite = parseInvite(await first.sync.invite());
      machine.connect(await joinSpace(invite, options));
    } else {
      const token = this.server.accessToken;
      const created = await createSpace("http://server", token, "personal", options);
      this.recoveryCode = created.recoveryCode;
      machine.connect(created.membership);
    }
    this.machines.push(machine);
    return machine;
  }

  /** Runs every machine until nothing moves. */
  async settle(): Promise<void> {
    for (let round = 0; round < 3; round++) for (const m of this.machines) await m.cycle();
  }
}

export const NOTE = "personal/note/n";

/** Two devices with the same note. */
export async function twoMachines(text = "x\n", policy: DiskPolicy = {}, page?: number) {
  const world = new World(page);
  const [a, b] = [await world.add("laptop"), await world.add("desktop", policy)];
  write(a.store, `${NOTE}/index.md`, text);
  await world.settle();
  return { world, a, b };
}

export const full = () => Object.assign(new Error("full"), { code: "ENOSPC" });

/** A newer device changes the revision, using content already on the server. */
export async function publish(
  m: Machine,
  path: string,
  fields: Record<string, unknown>,
  version?: number,
) {
  const { space, device, keyring, server, signing } = m.membership;
  const head = m.store.head(path)!;
  const address = path.replace(/^personal\//, "space/");
  const resource = hideName(keyring, "resource", address);
  const revision = randomId(20);
  const parent = head.id;
  const data = { ...head, path: address, id: revision, device, parent, ...fields };
  const context = `commit|${space}|${resource}|${revision}|${parent}|${device}`;
  const payload = seal(keyring, context, Buffer.from(JSON.stringify(data)));
  if (version !== undefined) payload[0] = version;
  const api = new SpaceApi(new Api(server, m.world.fetch), m.membership);
  const result = await api.commit({
    resource,
    revision,
    parent,
    payload: payload.toString("base64"),
    signature: signContent(signing.privateKey, payload),
    blobs: allFiles(head)
      .flatMap(chunksOf)
      .map((hash) => hideName(keyring, "blob", `${address}\0${hash}`)),
    transient: false,
  });
  if (result.status !== "accepted") throw new Error(result.status);
  return revision;
}
