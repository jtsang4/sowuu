import { Unavailable } from "@sowuu/sdk";
import type { Json, Values } from "@sowuu/sdk";
import { z } from "zod";
import { format, sameJson } from "../document.ts";
import { CANNOT_PULL, TROUBLES } from "../messages.ts";
import { INDEX, isResourcePath, isWithin, randomId } from "../names.ts";
import { Settings } from "../settings.ts";
import type { Store } from "../store.ts";
import { checkChanges, checkContent } from "./answers.ts";
import { validate } from "./fields.ts";
import { NOBODY } from "./manager.ts";
import type { ExtensionManager, NotRunning, Running } from "./manager.ts";
import type { SourceInfo } from "./protocol.ts";

const subscriptionSchema = z.object({
  extension: z.string(),
  source: z.string(),
  params: z.record(z.string(), z.json()).default({}),
  /** The one device that pulls, `*` when every device pulls its own data, or `nobody`. */
  device: z.string(),
  /** Seconds between checks. */
  interval: z.number().min(10),
  relation: z.enum(["own", "followed"]),
  enabled: z.boolean().default(true),
});
export type Subscription = z.infer<typeof subscriptionSchema>;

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
  /** Whether this device does the pulling. */
  here: boolean;
  /** Of a subscription that runs on each device: the user turned it off on this one. */
  pausedHere: boolean;
  /** Why this device does not pull although it should. */
  blocked: Exclude<NotRunning, "starting"> | "no-source" | null;
  state: SubscriptionState;
}

const SPACE = "personal";
const PARALLEL = 4;
const MAX_BACKOFF = 6 * 3600;
const PAUSED = "subscriptionsPaused";

interface Job {
  key: string;
  subscription: Subscription;
  abort: AbortController;
  timer: NodeJS.Timeout | undefined;
  /** When the timer fires, on the clock of `performance`. */
  due: number;
  run: Promise<void> | null;
  again: boolean;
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
    return this.#manager.running().flatMap(({ id, package: p, contributions }) =>
      contributions.sources.map((source) => ({
        ...source,
        extension: id,
        extensionTitle: p.manifest.title,
      })),
    );
  }

  list(): SubscriptionInfo[] {
    const paused = this.#paused();
    return [...this.#all()].map(([id, s]) => ({
      ...s,
      id,
      title: this.#find(s)?.source.title ?? `${s.extension}/${s.source}`,
      here: this.#isHere(s),
      pausedHere: paused.includes(id),
      blocked: this.#blocked(s),
      state: this.#state(id),
    }));
  }

  /**
   * Two devices that subscribed to their own data before they were connected have two entries for the
   * same thing. Every device then uses the same one of them.
   */
  #all(): [string, Subscription][] {
    const all = [...this.#settings.all()];
    return all.filter(
      ([id, s]) => s.device !== "*" || !all.some(([other, o]) => other < id && isSame(s, o)),
    );
  }

  #blocked(subscription: Subscription): SubscriptionInfo["blocked"] {
    if (!this.#isHere(subscription)) return null;
    const reason = this.#manager.whyNot(subscription.extension);
    if (reason === "starting") return null;
    return reason ?? (this.#find(subscription) ? null : "no-source");
  }

  #paused(): string[] {
    return this.#store.db.kv<string[]>(PAUSED) ?? [];
  }

  #setPaused(id: string, paused: boolean): void {
    const others = this.#paused().filter((x) => x !== id);
    this.#store.db.setKv(PAUSED, paused ? [...others, id] : others);
  }

  add(request: {
    extension: string;
    source: string;
    params?: Values;
    interval?: number;
    relation?: "own" | "followed";
    /** Pull here although another device pulls the same, for example with another account. */
    also?: boolean;
  }): SubscriptionInfo {
    const { extension, source: name, params = {}, also = false } = request;
    const found = this.#find({ extension, source: name });
    if (!found) {
      const reason = this.#manager.whyNot(extension);
      const why = reason && reason !== "missing" ? `: ${this.#manager.explain(extension)}` : "";
      throw new Error(`No source "${extension}/${name}"${why}`);
    }
    const { source } = found;
    const valid = validate(source.params ?? {}, params);
    const same = this.list().find(
      (s) =>
        s.extension === extension &&
        s.source === name &&
        sameJson(s.params, valid) &&
        (s.here || !also),
    );
    if (same) {
      if (!same.pausedHere) return same;
      this.#setPaused(same.id, false);
      this.reconcile();
      return { ...same, pausedHere: false };
    }
    const id = randomId(8);
    this.#settings.set(id, {
      extension,
      source: name,
      params: valid,
      device: source.perDevice ? "*" : this.#store.device.id,
      interval: request.interval ?? source.interval,
      relation: request.relation ?? source.relation,
      enabled: true,
    });
    this.reconcile();
    return this.list().find((s) => s.id === id) as SubscriptionInfo;
  }

  /**
   * `device: "here"` makes this device the one that pulls, if it can. `pausedHere` is for those that run
   * on each device.
   */
  async update(
    id: string,
    change: { enabled?: boolean; interval?: number; device?: "here"; pausedHere?: boolean },
  ): Promise<void> {
    const before = this.#settings.get(id);
    if (!before) throw new Error("No such subscription");
    const { device, pausedHere, ...rest } = change;
    if (pausedHere !== undefined) {
      if (before.device !== "*") throw new Error("Only one device pulls this. Pause it instead");
      this.#setPaused(id, pausedHere);
    }
    const moves = device === "here" && !this.#isHere(before);
    // The device that does it now goes on until this one has shown that it can.
    if (moves) await this.#tryHere(before);
    const current = this.#settings.get(id);
    if (!current) throw new Error("No such subscription");
    const next = { ...current, ...rest, ...(moves && { device: this.#store.device.id }) };
    if (!sameJson(next, current)) this.#settings.set(id, subscriptionSchema.parse(next));
    this.reconcile();
  }

  /** Makes this device the one that pulls, without trying it first. */
  take(id: string): SubscriptionInfo {
    const row = this.#settings.get(id);
    if (!row) throw new Error("No such subscription");
    this.#settings.set(id, { ...row, device: this.#store.device.id });
    this.reconcile();
    return this.list().find((s) => s.id === id) as SubscriptionInfo;
  }

  async #tryHere(subscription: Subscription): Promise<void> {
    const { extension, source, params } = subscription;
    try {
      const found = this.#find(subscription);
      if (!found?.running.process) {
        const isRunning = this.#manager.get(extension) !== undefined;
        throw new Error(isRunning ? TROUBLES["no-source"] : this.#manager.explain(extension));
      }
      checkChanges(
        await found.running.process.call("changes", { source, params, cursor: undefined }),
      );
    } catch (error) {
      const { message } = error as Error;
      throw new Error(CANNOT_PULL + message, { cause: error });
    }
  }

  /** Nobody pulls what a removed device did until the user chooses another one. */
  release(device: string): void {
    for (const [id, subscription] of this.#settings.all()) {
      if (subscription.device === device)
        this.#settings.set(id, { ...subscription, device: NOBODY });
    }
  }

  /** What was already pulled stays. */
  remove(id: string): void {
    const removed = this.#settings.get(id);
    for (const [other, s] of this.#settings.all()) {
      if (removed?.device === "*" && isSame(s, removed)) this.#settings.delete(other);
    }
    if (this.#settings.get(id)) this.#settings.delete(id);
    this.#setPaused(id, false);
    this.#store.db.setKv(`cursor:${id}`, undefined);
    this.#store.db.setKv(`subscription:${id}`, undefined);
    this.reconcile();
  }

  /** Checks now and waits for the result. */
  async run(id: string): Promise<SubscriptionState> {
    // An extension can run a moment before its subscriptions are told, because others still start.
    if (!this.#jobs.has(id)) this.reconcile();
    const job = this.#jobs.get(id);
    if (!job) {
      const info = this.list().find((s) => s.id === id);
      if (!info) throw new Error("No such subscription");
      if (!info.enabled) throw new Error("This subscription is paused");
      if (!info.here) throw new Error("Another device pulls this subscription");
      if (info.pausedHere) throw new Error("This subscription is paused on this device");
      if (!this.#manager.get(info.extension)) {
        const why = this.#manager.explain(info.extension);
        throw new Error(`The extension "${info.extension}" is not running: ${why}`);
      }
      throw new Error(
        `The extension "${info.extension}" has no source "${info.source}" any more. Remove the subscription with \`sub rm ${id}\``,
      );
    }
    await this.#execute(id, job);
    return this.#state(id);
  }

  /** Starts and stops jobs after a change of subscriptions or extensions. */
  reconcile(): void {
    const wanted = new Map<string, { key: string; subscription: Subscription; found: Found }>();
    const paused = this.#paused();
    for (const [id, subscription] of this.#all()) {
      const found = this.#find(subscription);
      const isWanted = subscription.enabled && this.#isHere(subscription) && !paused.includes(id);
      if (!isWanted || !found) continue;
      const pid = this.#processId(found.running);
      wanted.set(id, { key: `${pid}|${JSON.stringify(subscription)}`, subscription, found });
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
        failures: 0,
      };
      this.#jobs.set(id, job);
      const { lastRun, error } = this.#state(id);
      const now = Date.now();
      // Whatever made it start again may have repaired it. A last run in the future means that the
      // clock was wrong then.
      const due =
        lastRun && lastRun <= now && !error ? lastRun + subscription.interval * 1000 - now : 0;
      this.#schedule(id, job, found.source.watches ? 0 : Math.max(0, due));
      if (found.source.watches) this.#watch(id, job, found);
    }
    this.#onChange();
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

  readonly #processIds = new WeakMap<Running, string>();
  #processId(running: Running): string {
    let id = this.#processIds.get(running);
    if (!id) this.#processIds.set(running, (id = randomId(6)));
    return id;
  }

  #stop(id: string, job: Job): void {
    clearTimeout(job.timer);
    job.abort.abort(new Error("The subscription changed"));
    this.#jobs.delete(id);
  }

  #isHere({ device }: Subscription): boolean {
    return device === "*" || device === this.#store.device.id;
  }

  #find({ extension, source }: Pick<Subscription, "extension" | "source">): Found | undefined {
    const running = this.#manager.get(extension);
    const found = running?.contributions.sources.find((s) => s.id === source);
    return running && found && { running, source: found };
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

  #watch(id: string, job: Job, { running, source }: Found): void {
    const params = { source: source.id, params: job.subscription.params, token: id };
    const options = { timeout: Infinity, signal: job.abort.signal };
    running.process?.call("watch", params, options).catch((error: Error) => {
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
    const { subscription, abort } = job;
    const { signal } = abort;
    const found = this.#find(subscription);
    if (!found?.running.process) throw new Error("The extension is not running");
    const { process, package: extension } = found.running;
    const { source } = found;
    const { slug } = this.#store.device;
    const call = { source: source.id, params: subscription.params };
    for (;;) {
      const cursor = this.#store.db.kv<Json>(`cursor:${id}`);
      const changes = checkChanges(await process.call("changes", { ...call, cursor }, { signal }));
      const pathFor = (item: string) => {
        const path = `${SPACE}/${source.writes}/${item}`;
        const owned = extension.manifest.owns.some((o) => isWithin(path, `${SPACE}/${o}`));
        if (!isResourcePath(path) || !owned)
          throw new Error(`Invalid item ID from source: ${item}`);
        if (source.perDevice && !names(item, slug)) {
          throw new Error(
            `The ID "${item}" does not contain the device, so other devices would overwrite it. Begin it with \`ctx.device.slug\``,
          );
        }
        return path;
      };
      const queue = changes.items.values();
      const errors: string[] = [];
      let unavailable: Unavailable | undefined;
      const worker = async () => {
        for (const item of queue) {
          signal.throwIfAborted();
          try {
            await this.#storeItem(id, subscription, found, pathFor(item.id), item, signal);
          } catch (error) {
            signal.throwIfAborted();
            if (error instanceof Unavailable) unavailable = error;
            errors.push(`${item.id}: ${(error as Error).message}`);
          }
        }
      };
      await Promise.all(Array.from({ length: PARALLEL }, worker));
      for (const gone of changes.deleted ?? []) this.#store.markGone(pathFor(gone));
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
    id: string,
    { params, relation, extension }: Subscription,
    { running, source }: Found,
    path: string,
    item: { id: string; version: string },
    signal: AbortSignal,
  ): Promise<void> {
    const { db } = this.#store;
    const known = db.get<{ version: string }>("SELECT version FROM upstream WHERE path = ?", path);
    if (known?.version === item.version) return this.#store.markGone(path, false);
    // The user deleted it here. New upstream activity does not bring it back.
    if (this.#store.row(path)?.deleted) return;
    const content = await running.process!.call(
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
        { kind: "synced", origin: { extension, source: source.id, relation } },
      );
      this.#save(id, { stored: this.#state(id).stored + 1, lastChange: Date.now() });
    }
    db.run("INSERT OR REPLACE INTO upstream VALUES (?, ?)", path, item.version);
  }
}

/** Whether a part of the ID is the device, or begins or ends with it. */
function names(item: string, device: string): boolean {
  return item
    .split("/")
    .some((part) => `-${part}-`.startsWith(`-${device}-`) || `-${part}-`.endsWith(`-${device}-`));
}

function isSame(a: Subscription, b: Subscription): boolean {
  return (
    a.extension === b.extension &&
    a.source === b.source &&
    a.device === b.device &&
    sameJson(a.params, b.params)
  );
}

interface Found {
  running: Running;
  source: SourceInfo;
}
