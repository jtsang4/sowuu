import { z } from "zod";
import { sameJson } from "./document.ts";
import type { ExtensionManager } from "./extensions/manager.ts";
import type { Processors } from "./extensions/processors.ts";
import type { Subscriptions } from "./extensions/subscriptions.ts";
import { randomId } from "./names.ts";
import type { DeviceReport } from "./reports.ts";
import { Settings } from "./settings.ts";
import type { Store } from "./store.ts";

const request = z.object({ device: z.string(), since: z.number() });
const confirmation = z.object({ requests: z.array(z.string()) });

export interface PauseStatus {
  device: string;
  since: number;
  stopping: boolean;
  sending: boolean;
  confirmed: number;
  pending: string[];
  older: string[];
}

/** Each pause has its own address. A resume can only remove the requests this device has seen. */
export class Pause {
  readonly #requests: Settings<z.infer<typeof request>>;
  readonly #confirmed: Settings<z.infer<typeof confirmation>>;
  readonly #store: Store;
  readonly #subscriptions: Subscriptions;
  readonly #processors: Processors;
  readonly #extractors: { pause(): void; resume(): void };
  readonly #extensions: ExtensionManager;
  readonly #onChange: () => void;
  #held = false;
  #stopping?: Promise<void>;
  #waiting = false;

  constructor(
    store: Store,
    subscriptions: Subscriptions,
    processors: Processors,
    extractors: { pause(): void; resume(): void },
    extensions: ExtensionManager,
    onChange: () => void,
  ) {
    this.#requests = new Settings(store, "pause", request);
    this.#confirmed = new Settings(store, "paused", confirmation);
    this.#store = store;
    this.#subscriptions = subscriptions;
    this.#processors = processors;
    this.#extractors = extractors;
    this.#extensions = extensions;
    this.#onChange = onChange;
  }

  async pause(): Promise<void> {
    const id = randomId(20);
    this.#requests.set(id, { device: this.#store.device.name, since: Date.now() });
    this.update();
    const files = this.#store.head(`personal/system/pause/${id}`)!.files;
    const hashes = files.map((file) => file.hash);
    await Promise.all([this.#stopping, this.#store.blobs.flush(hashes)]);
    this.#store.db.flush();
  }

  async resume(): Promise<void> {
    this.#store.db.transaction(() => {
      for (const id of this.#requests.all().keys()) this.#requests.delete(id);
    });
    this.#store.db.flush();
    this.update();
    await this.#stopping;
  }

  settled(): Promise<void> | undefined {
    return this.#stopping;
  }

  /** At startup, give a connected device a chance to hear a pause before its first run. */
  waitForSync(): void {
    this.#waiting = true;
    this.update();
  }

  synced(): void {
    this.#waiting = false;
    this.update();
  }

  /** A sync can deliver the end of one pause before the beginning of another. */
  update(syncing = false): void {
    const requests = [...this.#requests.all().keys()].sort();
    if (syncing && this.#held) this.#waiting = true;
    if (requests.length || this.#waiting) {
      if (!this.#held) {
        this.#held = true;
        const stopped = this.#extensions.stopAutomatic();
        this.#subscriptions.pause();
        this.#processors.pause();
        this.#extractors.pause();
        this.#stopping = stopped.then(() => {
          this.#stopping = undefined;
          this.update();
          this.#onChange();
        });
      }
      if (requests.length && !this.#stopping) {
        const { id } = this.#store.device;
        if (!sameJson(this.#confirmed.get(id)?.requests, requests))
          this.#confirmed.set(id, { requests });
      }
    } else if (this.#held && !this.#stopping) {
      this.#held = false;
      this.#subscriptions.resume();
      this.#processors.resume();
      this.#extractors.resume();
    }
  }

  /** Whether a device has confirmed since its last report. Both times come from its own clock. */
  #isLatest(device: string): boolean {
    const time = (name: string) => this.#store.head(`personal/system/${name}/${device}`)?.time ?? 0;
    return time("paused") > time("device");
  }

  status(
    others: Map<string, DeviceReport>,
    members?: { id: string; name: string }[],
  ): PauseStatus | null {
    const requests = this.#requests.all();
    const first = [...requests.values()].sort((a, b) => a.since - b.since)[0];
    if (!first) return null;
    const replies = this.#confirmed.all();
    let confirmed = 0;
    const ids = [...requests.keys()];
    const sending =
      !!members &&
      ids.some((id) => {
        const row = this.#store.row(`personal/system/pause/${id}`)!;
        return row.head !== row.server;
      });
    const pending: string[] = [];
    const older: string[] = [];
    const devices = new Map(members?.map(({ id, name }) => [id, name]));
    for (const [id, report] of others) devices.set(id, report.name);
    for (const [id, name] of devices) {
      const report = others.get(id);
      if (id === this.#store.device.id || report?.left) continue;
      const seen = replies.get(id)?.requests;
      const hasStopped = ids.every((request) => seen?.includes(request));
      // A device that only receives sends no report after an update, but it still confirms.
      const isOlder = report && !report.canPause && !(hasStopped && this.#isLatest(id));
      if (isOlder) older.push(name);
      else if (hasStopped) confirmed++;
      else pending.push(name);
    }
    return { ...first, stopping: !!this.#stopping, sending, confirmed, pending, older };
  }
}
