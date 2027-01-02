import { z } from "zod";
import { noteReportSchema } from "./agent-note.ts";
import { notifiedSchema } from "./notifications.ts";
import type { Notified } from "./notifications.ts";
import { Settings } from "./settings.ts";
import { canonical as canonicalJson } from "./document.ts";
import { isDiskFull } from "./messages.ts";
import type { Store } from "./store.ts";
import type { Zone } from "./zone.ts";

const zoneSchema = z.object({
  name: z.string(),
  turn: z.int().positive(),
  language: z.string().optional(),
}) satisfies z.ZodType<Zone>;

/** Why something that belongs to an extension does not happen on a device. */
export const troubleSchema = z.object({
  kind: z
    .enum([
      "error",
      "agent",
      "unavailable",
      "off",
      "failed",
      "missing",
      "no-source",
      "nobody",
      "paused",
      "removed",
      "unseen",
    ])
    // Another version of Sowuu may know more of them.
    .catch("error"),
  /** What the extension said. */
  message: z.string().optional(),
  /** Next step for agents on the device with the source. */
  hint: z.string().optional(),
  /** For a source: parameters with which it could go on, if the user approves them. */
  offer: z.record(z.string(), z.json()).optional().catch(undefined),
  /** For a source: when everything that it had was here the last time, if that is known. */
  since: z.number().optional(),
  /** For a source that fails: when the current unbroken run of failures began. */
  failedSince: z.number().optional(),
  /** For a source that failed: it has never completed a check on this device. */
  neverSucceeded: z.boolean().optional(),
  /** When the server last saw the collecting device, independently of any checks. */
  lastSeen: z.number().optional(),
});
export type Trouble = z.infer<typeof troubleSchema>;

/** Up to where somebody looked at the Overview on one device. */
export const lookedSchema = z.object({
  time: z.number(),
  seq: z.int().positive(),
  /** Server's random mark for `seq`, so a backup restore reusing numbers cannot hide new changes. */
  mark: z.string().min(1),
});
export type Looked = z.infer<typeof lookedSchema>;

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
  /**
   * Sources that bring in nothing new at present, for a reason that nobody has to repair: somebody turned
   * them off, or they failed once. Not in `subscriptions`, because older versions ask the user to act on that.
   */
  quiet: z.record(z.string(), troubleSchema).default({}),
  /** What its agents know about the user. Versions until 0.6.1 do not say it, and do nothing about it. */
  note: noteReportSchema.optional(),
  /** If somebody used the app there. Versions until 0.9.1 do not say it. */
  zone: zoneSchema.optional().catch(undefined),
  /** Active time zone of this device's processes, such as `UTC` on a headless server. */
  clockZone: z.string().optional().catch(undefined),
  /** What the person has seen or was told there, so that no other device says it again. */
  notified: notifiedSchema.optional().catch(undefined),
  /** File extensions this device's extractors can read, by reading method. */
  extract: z
    .record(z.string(), z.array(z.enum(["text", "recognised"])))
    .optional()
    .catch(undefined),
  /** Up to where somebody looked at the Overview there. Versions until 0.9.1 do not say it. */
  looked: lookedSchema.optional().catch(undefined),
  diskFull: z.boolean().optional().catch(undefined),
});
export type DeviceReport = z.infer<typeof reportSchema>;

const DELAY = 2000;
/**
 * Messages can contain times or numbers that differ after each attempt, and a source can fail now and
 * then. Such news waits, so that it does not make a new version each time.
 */
export const MINOR_NEWS = 30 * 60_000;

/**
 * What each device tells the others about itself. A login that expired on a server without a screen
 * would otherwise go unnoticed until someone misses the content.
 */
export class DeviceReports {
  readonly #store: Store;
  readonly #settings: Settings<DeviceReport>;
  readonly #collect: () => DeviceReport;
  readonly #isShared: () => boolean;
  diskFull = false;
  #timer: NodeJS.Timeout | undefined;
  /** When the timer fires, on the clock of `performance`. */
  #due = Infinity;
  #isStopped = false;
  #written = -Infinity;
  #toldLooked = -Infinity;
  /** When it last told of a failure that may pass by itself. */
  readonly #toldFailure = new Map<string, number>();

  constructor(store: Store, collect: () => DeviceReport, isShared: () => boolean) {
    this.#store = store;
    this.#settings = new Settings(store, "device", reportSchema);
    this.#collect = collect;
    this.#isShared = isShared;
  }

  /** Something may have changed here. */
  touch(delay = DELAY): void {
    // Minor news can be waiting. What comes now may be more important.
    const due = performance.now() + delay;
    if (this.#isStopped || this.#due <= due) return;
    clearTimeout(this.#timer);
    this.#due = due;
    this.#timer = setTimeout(() => {
      this.#due = Infinity;
      this.#write();
    }, delay).unref();
  }

  /** By device ID, without this device. */
  others(): Map<string, DeviceReport> {
    const all = this.#settings.all();
    all.delete(this.#store.device.id);
    return all;
  }

  owns(path: string): boolean {
    return this.#settings.owns(path);
  }

  /** The last thing the others hear from this device. */
  leave(): void {
    this.stop();
    if (this.#isShared())
      this.#settings.set(this.#store.device.id, { ...this.#read(), left: true });
  }

  resume(): void {
    this.#isStopped = false;
  }

  /** Drops a stale `looked` from this device's stored report immediately after a server reset. */
  refresh(): void {
    if (this.#isStopped) return;
    const last = this.#settings.get(this.#store.device.id);
    if (!last?.looked) return;
    this.#settings.set(this.#store.device.id, this.#read());
  }

  forget(device: string): void {
    if (this.#settings.get(device)) this.#settings.delete(device);
  }

  stop(): void {
    clearTimeout(this.#timer);
    this.#due = Infinity;
    this.#isStopped = true;
  }

  #read(): DeviceReport {
    return reportSchema.parse(JSON.parse(JSON.stringify(this.#collect())));
  }

  noteFull(full: boolean): void {
    if (this.diskFull === full) return;
    this.diskFull = full;
    this.#store.events.emit("problems");
  }

  #write(): void {
    if (!this.#isShared()) return;
    const { id } = this.#store.device;
    const next = this.#read();
    const last = this.#settings.get(id);
    if (last && !this.diskFull && canonical(last) === canonical(next)) return;
    const now = performance.now();
    // Repeated failures of one source must not delay the first failure of another.
    const failures = Object.keys(next.quiet).filter(
      (key) => next.quiet[key]?.kind === "error" && !last?.quiet[key],
    );
    const hasLooked = canonicalJson(last?.looked) !== canonicalJson(next.looked);
    let previous = this.#written;
    for (const key of failures)
      previous = Math.min(previous, this.#toldFailure.get(key) ?? -Infinity);
    if (hasLooked) previous = Math.min(previous, this.#toldLooked);
    const wait = previous + MINOR_NEWS - now;
    if (last && isMinor(last, next) && wait > 0) return this.touch(wait);
    this.#written = now;
    if (hasLooked) this.#toldLooked = now;
    for (const [key, time] of this.#toldFailure) {
      if (time + MINOR_NEWS <= now) this.#toldFailure.delete(key);
    }
    for (const key of failures) this.#toldFailure.set(key, now);
    try {
      this.#settings.set(id, next);
      this.noteFull(false);
    } catch (error) {
      if (!isDiskFull(error)) throw error;
      this.noteFull(true);
      this.touch(10_000);
    }
  }
}

/** That a source works again is not minor, or others would take its content for old. */
function isMinor(last: DeviceReport, next: DeviceReport): boolean {
  return (
    canonical(last, false) === canonical(next, false) &&
    Object.keys(last.quiet).every((id) => id in next.quiet)
  );
}

function canonical(report: DeviceReport, withMinor = true): string {
  const { extensions, subscriptions, quiet, ...rest } = report;
  const list = (troubles: Record<string, Trouble>) =>
    Object.entries(troubles)
      .map(([id, t]) => [
        id,
        t.kind,
        t.since,
        t.neverSucceeded,
        withMinor ? t.message : null,
        canonicalJson(t.offer),
      ])
      .sort(([a], [b]) => (String(a) < String(b) ? -1 : 1));
  const { name, slug, platform, version, left, note, zone, clockZone, notified, extract, looked } =
    rest;
  return JSON.stringify([
    name,
    slug,
    platform,
    version,
    rest.canPause,
    left,
    rest.diskFull,
    list(extensions),
    list(subscriptions),
    list(
      Object.fromEntries(Object.entries(quiet).filter(([, t]) => withMinor || t.kind !== "error")),
    ),
    canonicalJson(note),
    zone,
    clockZone,
    notified && withoutRepeats(notified),
    canonicalJson(extract),
    withMinor ? looked : null,
  ]);
}

/** When something failed again is no news. */
const withoutRepeats = (notified: Notified) =>
  Object.entries(notified).map(([uri, { end, seen, said }]) => [
    uri,
    end,
    seen,
    Object.entries(said).map(([way, { at, error }]) => [way, error ?? at]),
  ]);
