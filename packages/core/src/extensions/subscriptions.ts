import type { Json, Values } from "@sowuu/sdk";
import { z } from "zod";
import { format, sameJson } from "../document.ts";
import { INDEX, isResourcePath, isWithin, randomId } from "../names.ts";
import { Settings } from "../settings.ts";
import type { Store } from "../store.ts";
import { checkChanges, checkContent } from "./answers.ts";
import { validate } from "./fields.ts";
import type { ExtensionManager, Running } from "./manager.ts";
import type { SourceInfo } from "./protocol.ts";

const subscriptionSchema = z.object({
  extension: z.string(),
  source: z.string(),
  params: z.record(z.string(), z.json()).default({}),
  /** The one device that pulls, or `*` when every device pulls its own data. */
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
}
export interface SubscriptionInfo extends Subscription {
  id: string;
  title: string;
  /** Whether this device does the pulling. */
  here: boolean;
  state: SubscriptionState;
}

const SPACE = "personal";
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
    return [...this.#settings.all()].map(([id, s]) => ({
      ...s,
      id,
      title: this.#find(s)?.source.title ?? `${s.extension}/${s.source}`,
      here: this.#isHere(s),
      state: this.#state(id),
    }));
  }

  add(request: {
    extension: string;
    source: string;
    params?: Values;
    interval?: number;
    relation?: "own" | "followed";
  }): SubscriptionInfo {
    const { extension, source: name, params = {} } = request;
    const found = this.#find({ extension, source: name });
    if (!found) throw new Error(`No source "${extension}/${name}"`);
    const { source } = found;
    const valid = validate(source.params ?? {}, params);
    const same = this.list().find(
      (s) =>
        s.extension === extension &&
        s.source === name &&
        JSON.stringify(s.params) === JSON.stringify(valid),
    );
    if (same) return same;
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

  /** `device: "here"` makes this device the one that pulls. */
  update(id: string, change: { enabled?: boolean; interval?: number; device?: "here" }): void {
    const current = this.#settings.get(id);
    if (!current) throw new Error("No such subscription");
    const { device, ...rest } = change;
    const next = { ...current, ...rest };
    if (device === "here" && current.device !== "*") next.device = this.#store.device.id;
    this.#settings.set(id, subscriptionSchema.parse(next));
    this.reconcile();
  }

  /** What was already pulled stays. */
  remove(id: string): void {
    this.#settings.delete(id);
    this.#store.db.setKv(`cursor:${id}`, undefined);
    this.#store.db.setKv(`subscription:${id}`, undefined);
    this.reconcile();
  }

  /** Checks now and waits for the result. */
  async run(id: string): Promise<SubscriptionState> {
    const job = this.#jobs.get(id);
    if (!job) {
      const info = this.list().find((s) => s.id === id);
      if (!info) throw new Error("No such subscription");
      if (!info.enabled) throw new Error("This subscription is paused");
      if (!info.here) throw new Error("Another device pulls this subscription");
      if (!this.#manager.get(info.extension)) {
        throw new Error(`The extension "${info.extension}" is not running`);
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
    for (const [id, subscription] of this.#settings.all()) {
      const found = this.#find(subscription);
      if (!subscription.enabled || !this.#isHere(subscription) || !found) continue;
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
      const { lastRun } = this.#state(id);
      const now = Date.now();
      // A last run in the future means that the clock was wrong then.
      const due = lastRun && lastRun <= now ? lastRun + subscription.interval * 1000 - now : 0;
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
    return { lastRun: null, lastChange: null, stored: 0, error: null, ...stored, running };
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
      if (!job.abort.signal.aborted) this.#save(id, { error: `Watching failed: ${error.message}` });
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
        this.#save(id, { lastRun: Date.now(), error: null });
      } catch (error) {
        if (job.abort.signal.aborted) throw error;
        job.failures++;
        this.#save(id, { lastRun: Date.now(), error: (error as Error).message });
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
    const call = { source: source.id, params: subscription.params };
    for (;;) {
      const cursor = this.#store.db.kv<Json>(`cursor:${id}`);
      const changes = checkChanges(await process.call("changes", { ...call, cursor }, { signal }));
      const pathFor = (item: string) => {
        const path = `${SPACE}/${source.writes}/${item}`;
        const owned = extension.manifest.owns.some((o) => isWithin(path, `${SPACE}/${o}`));
        if (!isResourcePath(path) || !owned)
          throw new Error(`Invalid item ID from source: ${item}`);
        return path;
      };
      const queue = changes.items.values();
      const errors: string[] = [];
      const worker = async () => {
        for (const item of queue) {
          signal.throwIfAborted();
          try {
            await this.#storeItem(id, subscription, found, pathFor(item.id), item, signal);
          } catch (error) {
            signal.throwIfAborted();
            errors.push(`${item.id}: ${(error as Error).message}`);
          }
        }
      };
      await Promise.all(Array.from({ length: PARALLEL }, worker));
      for (const gone of changes.deleted ?? []) this.#store.markGone(pathFor(gone));
      // The cursor moves only when everything before it is stored. A repeated item costs nothing.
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

interface Found {
  running: Running;
  source: SourceInfo;
}
