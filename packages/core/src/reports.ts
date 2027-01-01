import { z } from "zod";
import { Settings } from "./settings.ts";
import type { Store } from "./store.ts";

/** Why something that belongs to an extension does not happen on a device. */
export const troubleSchema = z.object({
  kind: z
    .enum(["error", "unavailable", "off", "failed", "missing", "no-source", "nobody"])
    // Another version of Sowuu may know more of them.
    .catch("error"),
  /** What the extension said. */
  message: z.string().optional(),
});
export type Trouble = z.infer<typeof troubleSchema>;

const reportSchema = z.object({
  name: z.string(),
  /** As in addresses. Versions until 0.6.0 do not say it. */
  slug: z.string().optional(),
  /** As in `process.platform`. */
  platform: z.string(),
  version: z.string(),
  /** A version without this flag keeps running its sources during a pause. */
  canPause: z.boolean().optional(),
  /** It stopped syncing. What only it did is not done until the user chooses another device. */
  left: z.boolean().default(false),
  /** Only what does not work, by ID. */
  extensions: z.record(z.string(), troubleSchema).default({}),
  subscriptions: z.record(z.string(), troubleSchema).default({}),
});
export type DeviceReport = z.infer<typeof reportSchema>;

const DELAY = 2000;
/** Messages can contain times or numbers that differ after each attempt. */
const SAME_TROUBLE = 30 * 60_000;

/**
 * What each device tells the others about itself. A login that expired on a server without a screen
 * would otherwise go unnoticed until someone misses the content.
 */
export class DeviceReports {
  readonly #store: Store;
  readonly #settings: Settings<DeviceReport>;
  readonly #collect: () => DeviceReport;
  readonly #isShared: () => boolean;
  #timer: NodeJS.Timeout | undefined;
  #written = 0;

  constructor(store: Store, collect: () => DeviceReport, isShared: () => boolean) {
    this.#store = store;
    this.#settings = new Settings(store, "device", reportSchema);
    this.#collect = collect;
    this.#isShared = isShared;
  }

  /** Something may have changed here. */
  touch(delay = DELAY): void {
    this.#timer ??= setTimeout(() => {
      this.#timer = undefined;
      this.#write();
    }, delay).unref();
  }

  /** By device ID, without this device. */
  others(): Map<string, DeviceReport> {
    const all = this.#settings.all();
    all.delete(this.#store.device.id);
    return all;
  }

  /** The last thing the others hear from this device. */
  leave(): void {
    this.stop();
    if (this.#isShared())
      this.#settings.set(this.#store.device.id, { ...this.#read(), left: true });
  }

  resume(): void {
    this.#timer = undefined;
  }

  forget(device: string): void {
    if (this.#settings.get(device)) this.#settings.delete(device);
  }

  stop(): void {
    clearTimeout(this.#timer);
    // Truthy, so that nothing starts it again.
    this.#timer = setTimeout(() => {}, 0).unref();
  }

  #read(): DeviceReport {
    return reportSchema.parse(JSON.parse(JSON.stringify(this.#collect())));
  }

  #write(): void {
    if (!this.#isShared()) return;
    const { id } = this.#store.device;
    const next = this.#read();
    const last = this.#settings.get(id);
    if (last && canonical(last) === canonical(next)) return;
    const wait = this.#written + SAME_TROUBLE - Date.now();
    if (last && canonical(last, false) === canonical(next, false) && wait > 0) {
      return this.touch(Math.min(wait, SAME_TROUBLE));
    }
    this.#written = Date.now();
    this.#settings.set(id, next);
  }
}

function canonical({ extensions, subscriptions, ...rest }: DeviceReport, messages = true): string {
  const list = (troubles: Record<string, Trouble>) =>
    Object.entries(troubles)
      .map(([id, { kind, message }]) => [id, kind, messages ? message : null])
      .sort(([a], [b]) => (String(a) < String(b) ? -1 : 1));
  const { name, slug, platform, version, left } = rest;
  return JSON.stringify([
    name,
    slug,
    platform,
    version,
    rest.canPause,
    left,
    list(extensions),
    list(subscriptions),
  ]);
}
