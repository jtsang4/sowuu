import { Unavailable } from "@sowuu/sdk";
import type { Json, Values } from "@sowuu/sdk";
import { z } from "zod";
import { format, sameJson } from "../document.ts";
import { INDEX, isResourcePath, isWithin, randomId } from "../names.ts";
import { Settings } from "../settings.ts";
import type { Store } from "../store.ts";
import { checkChanges, checkContent } from "./answers.ts";
import { amend, validate } from "./fields.ts";
import type { Extension } from "./extension.ts";
import type { ExtensionManager, NotReady } from "./manager.ts";
import type { ExtensionProcess } from "./process.ts";
import type { SourceInfo } from "./protocol.ts";

const subscriptionSchema = z.preprocess(
  upgrade,
  z.object({
    extension: z.string(),
    source: z.string(),
    params: z.record(z.string(), z.json()).default({}),
    /** IDs of the devices that collect it. `all` includes those that join later. */
    devices: z.union([z.literal("all"), z.array(z.string())]),
    /** Devices that the user left out of `all`. */
    except: z.array(z.string()).default([]),
    /** Devices that did it before. They go on until one of `devices` has succeeded. */
    leaving: z.array(z.string()).default([]),
    /** Seconds between checks. */
    interval: z.number().min(10),
    relation: z.enum(["own", "followed"]),
    enabled: z.boolean().default(true),
  }),
);
export type Subscription = z.infer<typeof subscriptionSchema>;

/** Until version 0.3 one device was named, or `*` for each of them. */
function upgrade(row: unknown): unknown {
  const { device, ...rest } = row as Values;
  if (typeof device !== "string") return row;
  return { devices: device === "*" ? "all" : device === "nobody" ? [] : [device], ...rest };
}

export interface SubscriptionState {
  running: boolean;
  lastRun: number | null;
  lastChange: number | null;
  /** Resources stored since this device first ran it. */
  stored: number;
  error: string | null;
  /** The error is not a failure: this device cannot do it, for example because nobody is logged in. */
  unavailable: boolean;
  /** Attempts that failed since the last one that worked. */
  failures: number;
}
export interface SubscriptionInfo extends Subscription {
  id: string;
  title: string;
  /** Whether this device collects it. */
  here: boolean;
  /** Why this device does not collect it although it should. */
  blocked: Exclude<NotReady, "starting"> | "no-source" | null;
  state: SubscriptionState;
}

const SPACE = "personal";
const NO_DEVICE = "Choose at least one device, or pause it";
const PARALLEL = 4;
const MAX_BACKOFF = 6 * 3600;

interface Job {
  key: string;
  subscription: Subscription;
  abort: AbortController;
  timer: NodeJS.Timeout | undefined;
  /** When the timer fires, on the clock of `performance`. */
  due: number;
  run: Promise<void> | null;
  again: boolean;
  watching: boolean;
  failures: number;
}

/** Pulls content from sources on schedule and stores it. Extensions only answer questions. */
export class Subscriptions {
  readonly #store: Store;
  readonly #manager: ExtensionManager;
  readonly #settings: Settings<Subscription>;
  readonly #jobs = new Map<string, Job>();
  readonly #onChange: () => void;

  constructor(store: Store, manager: ExtensionManager, onChange: () => void) {
    this.#store = store;
    this.#manager = manager;
    this.#onChange = onChange;
    this.#settings = new Settings(store, "subscription", subscriptionSchema);
  }

  ownsSetting(path: string): boolean {
    return this.#settings.owns(path);
  }

  get busy(): boolean {
    return [...this.#jobs.values()].some((job) => job.run);
  }

  sources() {
    return this.#manager.ready().flatMap(({ id, package: p, contributions }) =>
      contributions.sources.map((source) => ({
        ...source,
        extension: id,
        extensionTitle: p.manifest.title,
      })),
    );
  }

  list(): SubscriptionInfo[] {
    const list = this.#all().map(([id, s]) => ({
      ...s,
      id,
      title: this.#find(s)?.source.title ?? `${s.extension}/${s.source}`,
      here: this.#isHere(s),
      blocked: this.#blocked(s),
      state: this.#state(id),
    }));
    // Not by the last change, or a row would move while the user works on it.
    return list.sort((a, b) => a.title.localeCompare(b.title, "en") || (a.id < b.id ? -1 : 1));
  }

  /**
   * Two devices that subscribed to their own data before they were connected have two entries for the
   * same thing. Every device then uses the same one of them.
   */
  #all(): [string, Subscription][] {
    const all = [...this.#settings.all()];
    return all.filter(
      ([id, s]) => s.devices !== "all" || !all.some(([other, o]) => other < id && isSame(s, o)),
    );
  }

  #blocked(subscription: Subscription): SubscriptionInfo["blocked"] {
    if (!this.#isHere(subscription)) return null;
    const reason = this.#manager.whyNot(subscription.extension);
    if (reason === "starting") return null;
    return reason ?? (this.#find(subscription) ? null : "no-source");
  }

  add(request: {
    extension: string;
    source: string;
    params?: Values;
    interval?: number;
    relation?: "own" | "followed";
    /** IDs of the devices that collect it. This one unless said otherwise. */
    devices?: string[];
  }): SubscriptionInfo {
    const { extension, source: name, params = {} } = request;
    const found = this.#find({ extension, source: name });
    if (!found) {
      const reason = this.#manager.whyNot(extension);
      const why = reason && reason !== "missing" ? `: ${this.#manager.explain(extension)}` : "";
      throw new Error(`No source "${extension}/${name}"${why}`);
    }
    const { source } = found;
    const valid = validate(source.params ?? {}, params);
    const devices = request.devices ?? [this.#store.device.id];
    if (devices.length === 0) throw new Error(NO_DEVICE);
    const same = this.list().find(
      (s) => s.extension === extension && s.source === name && sameJson(s.params, valid),
    );
    if (same) {
      this.#change(same.id, {
        except: same.except.filter((device) => !devices.includes(device)),
        ...(same.devices !== "all" && {
          devices: [...new Set([...same.devices, ...devices])],
          leaving: same.leaving.filter((device) => !devices.includes(device)),
        }),
      });
      return this.list().find((s) => s.id === same.id) as SubscriptionInfo;
    }
    const id = randomId(8);
    this.#settings.set(id, {
      extension,
      source: name,
      params: valid,
      devices: source.perDevice ? "all" : devices,
      except: [],
      leaving: [],
      interval: request.interval ?? source.interval,
      relation: request.relation ?? source.relation,
      enabled: true,
    });
    this.reconcile();
    return this.list().find((s) => s.id === id) as SubscriptionInfo;
  }

  update(
    id: string,
    { params, ...change }: { enabled?: boolean; interval?: number; params?: Values },
  ): void {
    if (!params) return this.#change(id, change);
    const row = this.#row(id);
    const found = this.#find(row);
    if (!found) throw new Error(`The extension "${row.extension}" is not ready`);
    const next = {
      ...row,
      ...change,
      params: amend(found.source.params ?? {}, row.params, params),
    };
    if (sameJson(next.params, row.params)) return this.#change(id, change);
    const all = [...this.#settings.all()].filter(([other]) => other !== id);
    const isTwin = (s: Subscription) => row.devices === "all" && isSame(s, row);
    if (all.some(([, s]) => isSameSource(s, next) && !isTwin(s))) {
      throw new Error("There is already a subscription with these values");
    }
    // Otherwise the second entry for the same thing would come to light with the old values.
    for (const [other, s] of all) if (isTwin(s)) this.#settings.delete(other);
    this.#change(id, next);
  }

  /**
   * Chooses who collects. Devices that did it so far go on until a chosen one has succeeded, because
   * the new one may need a login first. `known` are all devices the user could choose from.
   */
  assign(id: string, chosen: string[], known: string[]): void {
    const row = this.#row(id);
    if (chosen.length === 0) throw new Error(NO_DEVICE);
    if (row.devices === "all") {
      const unseen = row.except.filter((device) => !known.includes(device));
      const left = known.filter((device) => !chosen.includes(device));
      this.#change(id, { except: [...unseen, ...left] });
      return;
    }
    // During a change these are the ones that have shown that they can do it.
    const proven = (row.leaving.length > 0 ? row.leaving : row.devices).filter((d) =>
      known.includes(d),
    );
    const leaving = proven.some((device) => chosen.includes(device)) ? [] : proven;
    this.#change(id, { devices: chosen, leaving });
  }

  #row(id: string): Subscription {
    const row = this.#settings.get(id);
    if (!row) throw new Error("No such subscription");
    return row;
  }

  #change(id: string, change: Partial<Subscription>): void {
    const row = this.#row(id);
    const next = { ...row, ...change };
    if (sameJson(next, row)) return;
    this.#settings.set(id, subscriptionSchema.parse(next));
    this.reconcile();
  }

  /** Nobody collects what only a removed device did until the user chooses another one. */
  release(device: string): void {
    const without = (devices: string[]) => devices.filter((d) => d !== device);
    for (const [id, { devices, except, leaving }] of this.#settings.all()) {
      this.#change(id, {
        devices: devices === "all" ? devices : without(devices),
        except: without(except),
        leaving: without(leaving),
      });
    }
  }

  /** What was already pulled stays. */
  remove(id: string): void {
    const removed = this.#settings.get(id);
    for (const [other, s] of this.#settings.all()) {
      if (removed?.devices === "all" && isSame(s, removed)) this.#settings.delete(other);
    }
    if (this.#settings.get(id)) this.#settings.delete(id);
    this.#store.db.setKv(`cursor:${id}`, undefined);
    this.#store.db.setKv(`subscription:${id}`, undefined);
    this.#store.db.setKv(`params:${id}`, undefined);
    this.reconcile();
  }

  /** Checks now and waits for the result. */
  async run(id: string): Promise<SubscriptionState> {
    // The settings and the extensions can be a moment ahead of the jobs.
    this.reconcile();
    const job = this.#jobs.get(id);
    if (!job) {
      const info = this.list().find((s) => s.id === id);
      if (!info) throw new Error("No such subscription");
      if (!info.enabled) throw new Error("This subscription is paused");
      if (!info.here) throw new Error("This device does not collect it");
      if (!this.#manager.get(info.extension)) {
        const why = this.#manager.explain(info.extension);
        throw new Error(`The extension "${info.extension}" is not ready: ${why}`);
      }
      throw new Error(
        `The extension "${info.extension}" has no source "${info.source}" any more. Remove the subscription with \`sowuu ${process.env.SOWUU_DEV ? "dev " : ""}sub rm ${id}\``,
      );
    }
    await this.#execute(id, job);
    return this.#state(id);
  }

  /** Starts and stops jobs after a change of subscriptions or extensions. */
  reconcile(): void {
    const wanted = new Map<string, { key: string; subscription: Subscription; found: Found }>();
    for (const [id, subscription] of this.#all()) {
      const found = this.#find(subscription);
      if (!subscription.enabled || !this.#isHere(subscription) || !found) continue;
      // Who else collects it changes nothing here.
      const { devices: _, except: __, leaving: ___, ...rest } = subscription;
      const key = `${found.extension.build}|${JSON.stringify(rest)}`;
      wanted.set(id, { key, subscription, found });
    }
    for (const [id, job] of this.#jobs) {
      if (wanted.get(id)?.key !== job.key) this.#stop(id, job);
    }
    for (const [id, { key, subscription, found }] of wanted) {
      if (this.#jobs.has(id)) continue;
      const abort = new AbortController();
      const job: Job = {
        key,
        subscription,
        abort,
        timer: undefined,
        due: Infinity,
        run: null,
        again: false,
        watching: false,
        failures: 0,
      };
      this.#jobs.set(id, job);
      this.#startOver(id, subscription.params);
      const { lastRun, error } = this.#state(id);
      const now = Date.now();
      // Whatever made it start again may have repaired it, or another device waits for it. A last run in
      // the future means that the clock was wrong then.
      const due =
        lastRun && lastRun <= now && !error && !subscription.leaving.length
          ? lastRun + subscription.interval * 1000 - now
          : 0;
      this.#schedule(id, job, found.source.watches ? 0 : Math.max(0, due));
      if (found.source.watches) this.#watch(id, job, found);
    }
    this.#onChange();
  }

  /** With other parameters a source offers something else, so its position means nothing any more. */
  #startOver(id: string, params: Values): void {
    const { db } = this.#store;
    const before = db.kv<Values>(`params:${id}`);
    if (before && sameJson(before, params)) return;
    db.transaction(() => {
      db.setKv(`params:${id}`, params);
      // Versions until 0.6 noted no parameters, and another device can have changed them since. To list
      // once more costs little, because items that are stored already are not fetched.
      db.setKv(`cursor:${id}`, undefined);
      if (!before) return;
      db.setKv(`subscription:${id}`, { ...this.#state(id), lastRun: null, error: null });
    });
  }

  /** Called by an extension whose source noticed something. */
  notify(token: string): void {
    const job = this.#jobs.get(token);
    if (job) this.#schedule(token, job, 500);
  }

  async stop(): Promise<void> {
    const running = [...this.#jobs.values()].flatMap((job) => (job.run ? [job.run] : []));
    for (const [id, job] of this.#jobs) this.#stop(id, job);
    await Promise.allSettled(running);
  }

  #stop(id: string, job: Job): void {
    clearTimeout(job.timer);
    job.abort.abort(new Error("The subscription changed"));
    this.#jobs.delete(id);
  }

  #isHere({ devices, except, leaving }: Subscription): boolean {
    const { id } = this.#store.device;
    if (devices === "all") return !except.includes(id);
    return devices.includes(id) || leaving.includes(id);
  }

  #find({ extension: id, source }: Pick<Subscription, "extension" | "source">): Found | undefined {
    const extension = this.#manager.get(id);
    const found = extension?.contributions.sources.find((s) => s.id === source);
    return extension && found && { extension, source: found };
  }

  /** This device has shown that it can do it, so the ones before it can stop. */
  #takeOver(id: string): void {
    const row = this.#settings.get(id);
    if (row?.leaving.length && row.devices.includes(this.#store.device.id)) {
      this.#change(id, { leaving: [] });
    }
  }

  #state(id: string): SubscriptionState {
    const stored = this.#store.db.kv<SubscriptionState>(`subscription:${id}`);
    const running = Boolean(this.#jobs.get(id)?.run);
    const never = { lastRun: null, lastChange: null, stored: 0, error: null };
    return { ...never, unavailable: false, failures: 0, ...stored, running };
  }

  #save(id: string, change: Partial<SubscriptionState>): void {
    this.#store.db.setKv(`subscription:${id}`, { ...this.#state(id), ...change });
    this.#onChange();
  }

  #schedule(id: string, job: Job, delay: number): void {
    if (job.abort.signal.aborted) return;
    clearTimeout(job.timer);
    // setTimeout cannot count beyond 24 days.
    const wait = Math.min(delay, 24 * 3600_000);
    job.due = performance.now() + wait;
    job.timer = setTimeout(() => {
      job.due = Infinity;
      void this.#execute(id, job).catch(() => {});
    }, wait);
  }

  #watch(id: string, job: Job, { extension, source }: Found): void {
    job.watching = true;
    const params = { source: source.id, params: job.subscription.params, token: id };
    const options = { timeout: Infinity, signal: job.abort.signal };
    extension.call("collector", "watch", params, options).catch((error: Error) => {
      job.watching = false;
      // `changes` says the same.
      if (job.abort.signal.aborted || error instanceof Unavailable) return;
      this.#save(id, { error: `Watching failed: ${error.message}` });
    });
  }

  #execute(id: string, job: Job): Promise<void> {
    if (job.run) {
      job.again = true;
      return job.run;
    }
    const attempt = async () => {
      try {
        do {
          job.again = false;
          await this.#pull(id, job);
        } while (job.again && !job.abort.signal.aborted);
        job.failures = 0;
        this.#save(id, { lastRun: Date.now(), error: null, unavailable: false, failures: 0 });
        this.#takeOver(id);
        // The process may have ended in between.
        const found = this.#find(job.subscription);
        if (found?.source.watches && !job.watching && !job.abort.signal.aborted) {
          this.#watch(id, job, found);
        }
      } catch (error) {
        if (job.abort.signal.aborted) throw error;
        const unavailable = error instanceof Unavailable;
        // It costs little to ask again, and the user may log in at any time.
        job.failures = unavailable ? 0 : job.failures + 1;
        this.#save(id, {
          lastRun: Date.now(),
          error: (error as Error).message,
          unavailable,
          failures: job.failures,
        });
        throw error;
      } finally {
        job.run = null;
        const { interval } = job.subscription;
        const backoff = Math.min(interval * 2 ** job.failures, Math.max(interval, MAX_BACKOFF));
        // What the source noticed during this run comes sooner.
        if (performance.now() + backoff * 1000 < job.due) this.#schedule(id, job, backoff * 1000);
        this.#onChange();
      }
    };
    job.run = Promise.resolve().then(attempt);
    this.#onChange();
    return job.run;
  }

  async #pull(id: string, job: Job): Promise<void> {
    const found = this.#find(job.subscription);
    if (!found) throw new Error("The extension is not ready");
    await found.extension.with("collector", (process) => this.#pullFrom(process, found, id, job));
  }

  async #pullFrom(process: ExtensionProcess, found: Found, id: string, job: Job): Promise<void> {
    const { subscription, abort } = job;
    const { signal } = abort;
    const { extension, source } = found;
    const call = { source: source.id, params: subscription.params };
    for (;;) {
      const cursor = this.#store.db.kv<Json>(`cursor:${id}`);
      const changes = checkChanges(await process.call("changes", { ...call, cursor }, { signal }));
      const pathFor = (item: string) => {
        const path = `${SPACE}/${source.writes}/${item}`;
        const owned = extension.package.manifest.owns.some((o) => isWithin(path, `${SPACE}/${o}`));
        if (!isResourcePath(path) || !owned)
          throw new Error(`Invalid item ID from source: ${item}`);
        return path;
      };
      const queue = changes.items.values();
      const errors: string[] = [];
      let unavailable: Unavailable | undefined;
      const worker = async () => {
        for (const item of queue) {
          signal.throwIfAborted();
          try {
            await this.#storeItem(process, id, subscription, found, pathFor(item.id), item, signal);
          } catch (error) {
            signal.throwIfAborted();
            if (error instanceof Unavailable) unavailable = error;
            errors.push(`${item.id}: ${(error as Error).message}`);
          }
        }
      };
      await Promise.all(Array.from({ length: PARALLEL }, worker));
      for (const gone of changes.deleted ?? []) this.#store.markGone(pathFor(gone));
      signal.throwIfAborted();
      // The cursor moves only when everything before it is stored. A repeated item costs nothing.
      if (unavailable) throw unavailable;
      if (errors.length > 0) {
        const more = errors.length > 1 ? ` (and ${errors.length - 1} more)` : "";
        throw new Error(`${errors[0]}${more}`);
      }
      if (changes.cursor !== undefined) this.#store.db.setKv(`cursor:${id}`, changes.cursor);
      if (!changes.more) return;
      if (sameJson(changes.cursor ?? cursor, cursor)) {
        throw new Error("The source asks to be called again without a new cursor");
      }
    }
  }

  async #storeItem(
    process: ExtensionProcess,
    id: string,
    { params, relation }: Subscription,
    { extension, source }: Found,
    path: string,
    item: { id: string; version: string },
    signal: AbortSignal,
  ): Promise<void> {
    const { db } = this.#store;
    const known = db.get<{ version: string }>("SELECT version FROM upstream WHERE path = ?", path);
    if (known?.version === item.version) return this.#store.markGone(path, false);
    // The user deleted it here. New upstream activity does not bring it back.
    if (this.#store.row(path)?.deleted) return;
    const content = await process.call(
      "fetch",
      { source: source.id, params, id: item.id, version: item.version },
      { signal },
    );
    signal.throwIfAborted();
    if (this.#store.wasRemoved(path)) return;
    if (content) {
      checkContent(content, "`fetch` of the source");
      const meta = {
        title: content.title,
        ...(relation === "followed" && { relation }),
        ...content.meta,
      };
      this.#store.put(
        path,
        { ...content.files, [INDEX]: format(meta, content.body) },
        { kind: "synced", origin: { extension: extension.id, source: source.id, relation } },
      );
      this.#save(id, { stored: this.#state(id).stored + 1, lastChange: Date.now() });
    }
    db.run("INSERT OR REPLACE INTO upstream VALUES (?, ?)", path, item.version);
  }
}

const isSame = (a: Subscription, b: Subscription) => a.devices === b.devices && isSameSource(a, b);

const isSameSource = (a: Subscription, b: Subscription) =>
  a.extension === b.extension && a.source === b.source && sameJson(a.params, b.params);

interface Found {
  extension: Extension;
  source: SourceInfo;
}
