import { SourceError, Unavailable } from "@sowuu/sdk";
import type { Changes, FileContent, Json, Values } from "@sowuu/sdk";
import { z } from "zod";
import { sha256 } from "../blobs.ts";
import { canonical, format, sameJson } from "../document.ts";
import { isSaidOnly, isWanted } from "../model.ts";
import type { FileEntry } from "../model.ts";
import { INDEX, isResourcePath, isWithin, NameSet, randomId, SAID, safeId } from "../names.ts";
import type { Notification } from "../notifications.ts";
import { writeSaid } from "../said.ts";
import { Settings } from "../settings.ts";
import type { Store } from "../store.ts";
import { checkChanges, checkSourceContent } from "./answers.ts";
import { checkOwn, DeviceParams, ownValues, sharedFields, split } from "./device-params.ts";
import type { SourceFields } from "./device-params.ts";
import { amend, checkChange, rejectUnknown, validate } from "./fields.ts";
import type { Extension } from "./extension.ts";
import type { ExtensionManager, NotReady } from "./manager.ts";
import type { ExtensionProcess } from "./process.ts";
import type { SourceInfo } from "./protocol.ts";

const subscriptionSchema = z.preprocess(
  upgrade,
  z.object({
    extension: z.string(),
    source: z.string(),
    /**
     * Before a parameter became `perDevice`, all devices shared its value here. It applies on each device
     * until somebody sets another one there.
     */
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
  /** When it was tried the last time, also if that failed. */
  lastRun: number | null;
  /** When everything that the source had was here, or null for never. Absent if it was, and this device does not know when. */
  lastSuccess?: number | null;
  lastChange: number | null;
  /** Resources stored since this device first ran it. */
  stored: number;
  error: string | null;
  hint?: string;
  /** Parameters with which the source could go on, if the user approves them. */
  offer?: Values;
  /** The error is not a failure: this device cannot do it, for example because nobody is logged in. */
  unavailable: boolean;
  /** Only an agent can repair it (`SourceError`). */
  forAgent?: boolean;
  /** When the current unbroken run of failures began. */
  failedSince?: number;
  /** Attempts that failed since the last one that worked. */
  failures: number;
}

/** Whether the last check failed. An `error` can also mean that only `watch` did. */
export const hasFailed = ({ failures, unavailable }: SubscriptionState): boolean =>
  unavailable || failures > 0;

export interface SubscriptionInfo extends Subscription {
  id: string;
  /** Earlier entries that count as this one. Items can still name them. */
  twins: string[];
  title: string;
  /** Those that are the same on all devices. `ownParams` has the others. */
  params: Values;
  /** Whether this device collects it. */
  here: boolean;
  /** It sends messages to the person and collects nothing. */
  notifies: boolean;
  startsAgent: boolean;
  /** Why this device does not collect it although it should. */
  blocked: Exclude<NotReady, "starting"> | "no-source" | null;
  state: SubscriptionState;
}

const SPACE = "personal";
const NO_DEVICE = "Choose at least one device, or pause it";
/** The ID survives edits by older devices, including ones that do not know about confirmation. */
const destination = (extension: string, source: string, params: Values) =>
  "notify-" + sha256(canonical([extension, source, params])).slice(0, 24);
const PARALLEL = 4;
const MAX_BACKOFF = 6 * 3600;

/** Scheduled checks need neither an explicit request nor a message. */
type Run = "manual" | { message: Notification; signal: AbortSignal };

interface Job {
  key: string;
  notifies: boolean;
  startsAgent: boolean;
  subscription: Subscription;
  /** All that apply on this device. */
  params: Values;
  abort: AbortController;
  timer: NodeJS.Timeout | undefined;
  /** When the timer fires, on the clock of `performance`. */
  due: number;
  run: Promise<void> | null;
  manual: Promise<void> | null;
  again: boolean;
  /** The source has to list everything once more, so the position of the present run is worth nothing. */
  startsOver: boolean;
  watching: boolean;
  failures: number;
}

/** Pulls content from sources on schedule and stores it. Extensions only answer questions. */
export class Subscriptions {
  readonly #store: Store;
  readonly #manager: ExtensionManager;
  readonly #settings: Settings<Subscription>;
  readonly #own: DeviceParams;
  readonly #jobs = new Map<string, Job>();
  readonly #onChange: () => void;
  #automatic = new AbortController();
  /** The program ends. Changes still arrive, and what they start would outlive the database. */
  #ended = false;

  constructor(store: Store, manager: ExtensionManager, onChange: () => void) {
    this.#store = store;
    this.#manager = manager;
    this.#onChange = onChange;
    this.#settings = new Settings(store, "subscription", subscriptionSchema);
    this.#own = new DeviceParams(store);
  }

  ownsSetting(path: string): boolean {
    return this.#settings.owns(path) || this.#own.owns(path);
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
    const list = this.#all().map(({ id, row: s, twins }) => ({
      ...s,
      id,
      twins,
      params: split(this.fieldsOf(s), s.params).shared,
      title: this.titleOf(s),
      here: this.#isHere(s),
      notifies: id.startsWith("notify-") || !!this.#find(s)?.source.notifies,
      startsAgent: !!this.#find(s)?.source.startsAgent,
      blocked: this.#blocked(s),
      state: this.#state(id),
    }));
    // Not by the last change, or a row would move while the user works on it.
    return list.sort((a, b) => a.title.localeCompare(b.title, "en") || (a.id < b.id ? -1 : 1));
  }

  /**
   * The title of a source that writes for the user. Only the extension on this device says so, and not the content, so
   * everything that it wrote before counts too, and a device without it counts that as any other import. Content marked
   * `followed` never counts as written for the user.
   */
  authoredBy({
    extension,
    source,
    relation,
  }: {
    extension: string;
    source?: string;
    relation?: "own" | "followed";
  }): string | null {
    if (relation === "followed") return null;
    const found = source && this.#find({ extension, source })?.source;
    return found && found.authored && found.relation !== "followed" ? found.title : null;
  }

  isSelective(of: Pick<Subscription, "extension" | "source">): boolean {
    return this.#find(of)?.source.selective === true;
  }

  hasLocal(of: Pick<Subscription, "extension" | "source">): boolean {
    return this.#find(of)?.source.hasLocal === true;
  }

  /** What only this device holds for a subscription, if its source declares `local`. */
  async describeLocal(id: string): Promise<string[]> {
    const entry = this.#entry(id);
    if (!entry || !this.#isHere(entry.row)) return [];
    const found = this.#find(entry.row);
    if (!found?.source.hasLocal) return [];
    const params = {
      ...split(found.source.params ?? {}, entry.row.params).shared,
      ...this.ownParams(entry.id, this.#store.device.id),
    };
    return found.extension.call(
      "collector",
      "describeLocal",
      { source: entry.row.source, params },
      { timeout: 10_000 },
    );
  }

  /** Takes back what only this device holds for a subscription. Works while paused too. */
  async forgetLocal(id: string): Promise<void> {
    const entry = this.#entry(id);
    if (!entry) throw new Error("No such entry");
    if (!this.#isHere(entry.row)) return;
    const found = this.#find(entry.row);
    if (!found) throw new Error(`The extension "${entry.row.extension}" is not ready`);
    if (!found.source.hasLocal) return;
    const params = {
      ...split(found.source.params ?? {}, entry.row.params).shared,
      ...this.ownParams(entry.id, this.#store.device.id),
    };
    await found.extension.call(
      "collector",
      "forgetLocal",
      { source: entry.row.source, params },
      { timeout: 15_000 },
    );
  }

  titleOf(of: Pick<Subscription, "extension" | "source">): string {
    return this.#find(of)?.source.title ?? `${of.extension}/${of.source}`;
  }

  /**
   * Two devices that subscribed to their own data before they were connected have two entries for the
   * same thing. Every device uses the lowest ID, but a pause on either entry still holds.
   */
  #all() {
    const groups: { id: string; row: Subscription; twins: string[] }[] = [];
    const entries = [...this.#settings.all()].sort(([a], [b]) => (a < b ? -1 : 1));
    for (const [id, row] of entries) {
      const same = row.devices === "all" && groups.find((g) => this.#isSame(g.row, row));
      if (same) {
        same.twins.push(id);
        same.row.enabled &&= row.enabled;
      } else groups.push({ id, row, twins: [] });
    }
    return groups;
  }

  #entry(id: string) {
    return this.#all().find((s) => s.id === id || s.twins.includes(id));
  }

  /** A pause belongs to these settings, including what each device collects. */
  #revision(id: string, row: Subscription, twins: string[]): string {
    const own = this.#store.list(`${SPACE}/system/subscription-device/${ownerOf(id, row)}`, {
      system: true,
    });
    const shared = [id, ...twins].map(
      (key) => this.#store.row(`${SPACE}/system/subscription/${key}`)!.head,
    );
    return [...shared, ...own.map((item) => item.revision)].sort().join(" ");
  }

  /** The `perDevice` parameters that apply on a device. */
  ownParams(id: string, device: string): Values {
    const row = this.#row(id);
    return ownValues(this.fieldsOf(row), this.#own.get(ownerOf(id, row), device), row.params);
  }

  #isSame(a: Subscription, b: Subscription): boolean {
    return a.devices === "all" && b.devices === "all" && this.#isSameSource(a, b);
  }

  /** Versions until 0.6.0 stored the default of a parameter that is `perDevice` now, and others do not. */
  #isSameSource(a: Subscription, b: Subscription): boolean {
    if (a.extension !== b.extension || a.source !== b.source) return false;
    const fields = this.fieldsOf(a);
    const comparable = ({ params }: Subscription) => ({
      ...split(fields, params).shared,
      ...ownValues(fields, {}, params),
    });
    return sameJson(comparable(a), comparable(b));
  }

  #hasOwner(owner: string): boolean {
    return [...this.#settings.all()].some(([id, row]) => ownerOf(id, row) === owner);
  }

  /** The sentences that say what it does, if its extension is ready. */
  sentencesOf(subscription: Pick<Subscription, "extension" | "source">) {
    return this.#find(subscription)?.source.summary;
  }

  /** What is known of its parameters, which is nothing while the extension is not ready. */
  fieldsOf(subscription: Pick<Subscription, "extension" | "source">): SourceFields {
    return this.#find(subscription)?.source.params ?? {};
  }

  /**
   * What has no value here and needs one, as a person can repair it. All devices show it, so it names
   * this one.
   */
  #missing(id: string, { source, extension }: Found, params: Values): string | null {
    if (source.notifies && destination(extension.id, source.id, params) !== id)
      return "The message settings changed. Confirm them again with `sowuu auto add`.";
    const lacking = Object.entries(source.params ?? {}).find(
      ([name, { required, perDevice }]) => required && perDevice && params[name] === undefined,
    );
    if (!lacking) return null;
    const [name, { label = name }] = lacking;
    const device = this.#store.device.name;
    const repair = command(`auto set ${id} ${name}=… --for "${device}"`);
    return `"${label}" is not set for ${device}. Enter it in the settings, or run \`${repair}\``;
  }

  #blocked(subscription: Subscription): SubscriptionInfo["blocked"] {
    if (!this.#isHere(subscription)) return null;
    const reason = this.#manager.whyNot(subscription.extension);
    if (reason === "starting") return null;
    return reason ?? (this.#find(subscription) ? null : "no-source");
  }

  add(
    request: {
      extension: string;
      source: string;
      /** `perDevice` ones apply on each device that is chosen here. */
      params?: Values;
      /** `perDevice` values by the ID of the device. */
      deviceParams?: Record<string, Values>;
      interval?: number;
      relation?: "own" | "followed";
      /** IDs of the devices that collect it. This one unless said otherwise. */
      devices?: string[];
    },
    tried?: string,
  ): SubscriptionInfo {
    const { extension, source: name, params = {} } = request;
    const found = this.#find({ extension, source: name });
    if (!found) {
      const reason = this.#manager.whyNot(extension);
      const why = reason && reason !== "missing" ? `: ${this.#manager.explain(extension)}` : "";
      throw new Error(`No source "${extension}/${name}"${why}`);
    }
    const { source } = found;
    if (source.notifies && !tried) {
      const add = command(`auto add ${extension}/${name}`);
      throw new Error(`It sends messages to the user, so add it with \`${add}\``);
    }
    const fields = source.params ?? {};
    const devices = request.devices ?? [this.#store.device.id];
    if (devices.length === 0) throw new Error(NO_DEVICE);
    const { shared, own } = sort(fields, params, devices, request.deviceParams);
    const valid = validate(sharedFields(fields), shared);
    if (tried && (!source.notifies || tried !== destination(extension, name, valid)))
      throw new Error("The message settings changed. Run `sowuu auto add` again.");
    const same = this.list().find(
      (s) =>
        (!tried || s.id === tried) &&
        s.extension === extension &&
        s.source === name &&
        sameJson(s.params, valid),
    );
    if (same) {
      for (const [device, values] of own) {
        const collects =
          same.devices === "all" ? !same.except.includes(device) : same.devices.includes(device);
        const present = this.ownParams(same.id, device);
        const after = ownValues(fields, { ...present, ...values }, {});
        const isOther = Object.keys(present).some((n) => !sameJson(after[n], present[n]));
        if (collects && isOther) {
          throw new Error(
            `It is collected there already, with other values. Change them with \`${command(`auto set ${same.id}`)}\``,
          );
        }
        this.#own.set(ownerOf(same.id, same), device, values);
      }
      this.#change(same.id, {
        ...(tried && { enabled: true }),
        except: same.except.filter((device) => !devices.includes(device)),
        ...(same.devices !== "all" && {
          devices: [...new Set([...same.devices, ...devices])],
          leaving: same.leaving.filter((device) => !devices.includes(device)),
        }),
      });
      this.reconcile();
      return this.list().find((s) => s.id === same.id) as SubscriptionInfo;
    }
    const id = tried ?? randomId(8);
    const row: Subscription = {
      extension,
      source: name,
      params: valid,
      devices: source.perDevice ? "all" : devices,
      except: [],
      leaving: [],
      interval: request.interval ?? source.interval,
      relation: request.relation ?? source.relation,
      enabled: true,
    };
    const owner = ownerOf(id, row);
    // An older Sowuu that removed the subscription left them behind.
    if (!this.#hasOwner(owner)) this.#own.forget({ owner });
    for (const [device, values] of own) this.#own.set(owner, device, values);
    this.#settings.set(id, row);
    this.reconcile();
    return this.list().find((s) => s.id === id) as SubscriptionInfo;
  }

  /**
   * An empty value goes back to the default. `perDevice` parameters in `params` apply on `devices`, or
   * else on this one.
   */
  update(
    id: string,
    {
      params = {},
      deviceParams = {},
      devices,
      undo,
      enabled,
      interval,
    }: {
      enabled?: boolean;
      undo?: string;
      interval?: number;
      params?: Values;
      deviceParams?: Record<string, Values>;
      devices?: string[];
    },
  ): string | null {
    const entry = this.#entry(id);
    if (undo !== undefined && (!entry || undo !== this.#revision(id, entry.row, entry.twins)))
      throw new Error("The source changed. Check its settings before resuming.");
    if (!entry || entry.id !== id) throw new Error("No such entry");
    const { row, twins } = entry;
    const change = {
      ...(enabled !== undefined && { enabled }),
      ...(interval !== undefined && { interval }),
    };
    const edits = Object.keys({ ...params, ...deviceParams }).length > 0;
    if ((edits || interval !== undefined) && this.#find(row)?.source.notifies)
      throw new Error(
        "To change what is sent or where, use `sowuu auto set` and confirm the new message.",
      );
    if (!edits) {
      this.#change(id, change, twins);
      return row.enabled && change.enabled === false ? this.#revision(id, row, twins) : null;
    }
    const found = this.#find(row);
    if (!found) throw new Error(`The extension "${row.extension}" is not ready`);
    const fields = found.source.params ?? {};
    const targets = devices ?? [this.#store.device.id];
    const { shared, own } = sort(fields, params, targets, deviceParams);
    if (!devices && !this.#isHere(row) && Object.keys(split(fields, params).own).length > 0) {
      throw new Error("This device does not collect it. Say for which device the value is");
    }
    const next = { ...row, ...change };
    if (Object.keys(shared).length > 0) {
      const before = split(fields, row.params);
      next.params = { ...before.own, ...amend(sharedFields(fields), before.shared, shared) };
    }
    const changed = !sameJson(next.params, row.params);
    if (changed) {
      const isTaken = [...this.#settings.all()].some(
        ([other, s]) => other !== id && !twins.includes(other) && this.#isSameSource(s, next),
      );
      if (isTaken) throw new Error("This is already added with these values");
      // Otherwise the second entry for the same thing would come to light with the old values.
      for (const twin of twins) this.#settings.delete(twin);
    }
    for (const [device, values] of own) this.#own.set(ownerOf(id, row), device, values);
    this.#change(id, next, changed ? [] : twins);
    this.reconcile();
    return null;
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
    if (this.#find(row)?.source.notifies) return this.#change(id, { devices: chosen, leaving: [] });
    // During a change these are the ones that have shown that they can do it.
    const proven = (row.leaving.length > 0 ? row.leaving : row.devices).filter((d) =>
      known.includes(d),
    );
    const leaving = proven.some((device) => chosen.includes(device)) ? [] : proven;
    this.#change(id, { devices: chosen, leaving });
  }

  #row(id: string): Subscription {
    const row = this.#settings.get(id);
    if (!row) throw new Error("No such entry");
    return row;
  }

  #change(id: string, change: Partial<Subscription>, twins: string[] = []): void {
    const row = this.#row(id);
    const next = subscriptionSchema.parse({ ...row, ...change });
    if (change.enabled) for (const twin of twins) this.#change(twin, { enabled: true });
    if (sameJson(next, row)) return;
    this.#settings.set(id, next);
    this.reconcile();
  }

  /** Nobody collects what only a removed device did until the user chooses another one. */
  release(device: string): void {
    this.#own.forget({ device });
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
    const removed = this.#entry(id);
    if (removed) {
      for (const entry of [...removed.twins, removed.id]) this.#settings.delete(entry);
      const owner = ownerOf(id, removed.row);
      if (!this.#hasOwner(owner)) this.#own.forget({ owner });
    }
    this.#store.db.setKv(`cursor:${id}`, undefined);
    this.#store.db.setKv(`subscription:${id}`, undefined);
    this.#store.db.setKv(`params:${id}`, undefined);
    this.reconcile();
  }

  /** Sends a first message, before anything is stored. Returns who can read it. */
  async try(
    { extension: id, source, params = {} }: Parameters<Subscriptions["add"]>[0],
    compose: (params: Values, readers: string) => Notification,
  ) {
    if (this.isPaused) throw new Error("Notifications are paused.");
    const options = { signal: this.#automatic.signal, automatic: true };
    const found = this.#find({ extension: id, source });
    if (!found?.source.notifies) throw new Error(`There is no notifier "${id}/${source}"`);
    const about = { notifier: source, params: validate(found.source.params ?? {}, params) };
    const readers = await found.extension.call("collector", "readers", about, options);
    const message = compose(about.params, readers);
    await found.extension.call("collector", "send", { ...about, message }, options);
    return { readers, tried: destination(id, source, about.params) };
  }

  /** Gives a notifier a message. Returns null if it was sent, or why not, or nothing if it could not try. */
  async send(id: string, message: Notification, signal: AbortSignal) {
    this.reconcile();
    const job = this.#jobs.get(id);
    if (!job?.notifies || job.run || this.isPaused) return undefined;
    try {
      await this.#execute(id, job, { message, signal });
      return null;
    } catch (error) {
      return signal.aborted || this.isPaused || job.abort.signal.aborted
        ? undefined
        : (error as Error).message;
    }
  }

  /** Checks now and waits for the result. */
  async run(id: string): Promise<SubscriptionState> {
    // The settings and the extensions can be a moment ahead of the jobs.
    this.reconcile();
    const job = this.#jobs.get(id);
    if (!job) {
      const info = this.list().find((s) => s.id === id);
      if (!info) throw new Error("No such entry");
      if (!info.enabled) throw new Error("This is paused");
      if (!info.here) throw new Error("This device does not collect it");
      if (!this.#manager.get(info.extension)) {
        const why = this.#manager.explain(info.extension);
        throw new Error(`The extension "${info.extension}" is not ready: ${why}`);
      }
      throw new Error(
        `The extension "${info.extension}" has no source "${info.source}" any more. Remove it with \`${command(`auto rm ${id}`)}\``,
      );
    }
    if (job.notifies)
      throw new Error("It has nothing to send. Sowuu gives it each message in time");
    // Two manual runs at once share the in-flight run so an agent is started only once,
    // even when both arrived while a scheduled check was already in progress.
    for (;;) {
      if (job.manual) {
        await job.manual;
        return this.#state(id);
      }
      if (!job.run) break;
      await job.run.catch(() => {});
    }
    job.abort.signal.throwIfAborted();
    if (job.startsAgent && this.isPaused)
      throw new Error("Automatic runs are paused. Run `sowuu auto resume` first.");
    await this.#execute(id, job, "manual");
    return this.#state(id);
  }

  /** Starts and stops jobs after a change of subscriptions or extensions. */
  reconcile(): void {
    if (this.#ended) return;
    this.offerAgain();
    const wanted = new Map<
      string,
      Pick<Job, "key" | "subscription" | "params"> & { found: Found }
    >();
    for (const { id, row: subscription } of this.#all()) {
      const found = this.#find(subscription);
      if (!subscription.enabled || !this.#isHere(subscription) || !found) continue;
      // Who else collects it changes nothing here.
      const { devices: _, except: __, leaving: ___, ...rest } = subscription;
      const params = {
        ...split(found.source.params ?? {}, subscription.params).shared,
        ...this.ownParams(id, this.#store.device.id),
      };
      const key = `${found.extension.build}|${JSON.stringify({ ...rest, params })}`;
      wanted.set(id, { key, subscription, params, found });
    }
    for (const [id, job] of this.#jobs) {
      if (wanted.get(id)?.key !== job.key) this.#stop(id, job);
    }
    for (const [id, { key, subscription, params, found }] of wanted) {
      if (this.#jobs.has(id)) continue;
      const abort = new AbortController();
      const job: Job = {
        key,
        notifies: found.source.notifies ?? false,
        startsAgent: Boolean(found.source.startsAgent),
        subscription,
        params,
        abort,
        timer: undefined,
        due: Infinity,
        run: null,
        manual: null,
        again: false,
        startsOver: false,
        watching: false,
        failures: 0,
      };
      this.#jobs.set(id, job);
      this.#startOver(id, params, found.source.params ?? {});
      job.failures = this.#state(id).failures;
      if (!this.#automatic.signal.aborted) this.#start(id, job, found);
    }
    this.#onChange();
  }

  /** Nothing runs by itself now. */
  get isPaused(): boolean {
    return this.#automatic.signal.aborted;
  }

  pause(): void {
    this.#automatic.abort();
    for (const [id, job] of this.#jobs) {
      // It was about to list everything again, which cannot wait for the next interval afterwards.
      const isNew = this.#store.db.kv(`cursor:${id}`) === undefined;
      if (job.startsOver || (job.run && isNew)) this.#save(id, { lastRun: null });
      clearTimeout(job.timer);
      job.due = Infinity;
      job.again = false;
      job.watching = false;
    }
  }

  resume(): void {
    this.#automatic = new AbortController();
    for (const [id, job] of this.#jobs) {
      const found = this.#find(job.subscription);
      if (found) this.#start(id, job, found);
    }
  }

  #start(id: string, job: Job, found: Found): void {
    const { lastRun, error } = this.#state(id);
    const now = Date.now();
    // Whatever made it start again may have repaired it, or another device waits for it. A last run in
    // the future means that the clock was wrong then.
    const due =
      lastRun && lastRun <= now && !error && !job.subscription.leaving.length
        ? lastRun + job.subscription.interval * 1000 - now
        : 0;
    this.#schedule(id, job, found.source.watches ? 0 : Math.max(0, due));
    if (found.source.watches) this.#watch(id, job, found);
  }

  /**
   * With other parameters a source offers something else, so its position means nothing any more. Those that
   * are `keepsCursor` only end an error of the past.
   */
  #startOver(id: string, params: Values, fields: SourceFields): void {
    const { db } = this.#store;
    const before = db.kv<Values>(`params:${id}`);
    if (before && sameJson(before, params)) return;
    const offer = (values: Values) =>
      Object.fromEntries(Object.entries(values).filter(([name]) => !fields[name]?.keepsCursor));
    db.transaction(() => {
      db.setKv(`params:${id}`, params);
      // Versions until 0.6.0 noted no parameters, and another device can have changed them since. To list
      // once more costs little, because items that are stored already are not fetched.
      if (!before || !sameJson(offer(before), offer(params))) db.setKv(`cursor:${id}`, undefined);
      if (!before) return;
      db.setKv(`subscription:${id}`, {
        ...this.#state(id),
        lastRun: null,
        lastSuccess: this.#state(id).lastSuccess === null ? null : undefined,
        error: null,
        hint: undefined,
        offer: undefined,
        failures: 0,
        unavailable: false,
      });
    });
  }

  /**
   * Makes sources list again what the user wants back. They only have to when they collect, so a paused
   * one does it later, and one that nobody collects does it when somebody adds it.
   */
  offerAgain(): void {
    const { db } = this.#store;
    this.#store.returnWanted();
    const again = db.transaction(() => {
      const wanted = this.#store.takeWanted();
      if (wanted.length === 0) return [];
      const ids = [...this.#settings.all()].flatMap(([id, s]) =>
        wanted.some((w) => w.extension === s.extension && w.source === s.source) ? [id] : [],
      );
      for (const id of ids) db.setKv(`cursor:${id}`, undefined);
      return ids;
    });
    for (const id of again) {
      const job = this.#jobs.get(id);
      if (!job || this.#automatic.signal.aborted) {
        // Then it begins at once when it goes on.
        if (db.kv(`subscription:${id}`)) this.#save(id, { lastRun: null });
        continue;
      }
      job.startsOver = true;
      this.#schedule(id, job, 500);
    }
  }

  /** Called by an extension whose source noticed something. */
  notify(token: string): void {
    const job = this.#jobs.get(token);
    if (job) this.#schedule(token, job, 500);
  }

  async stop(): Promise<void> {
    this.#ended = true;
    const running = [...this.#jobs.values()].flatMap((job) => (job.run ? [job.run] : []));
    for (const [id, job] of this.#jobs) this.#stop(id, job);
    await Promise.allSettled(running);
  }

  #stop(id: string, job: Job): void {
    clearTimeout(job.timer);
    job.abort.abort(new Error("The source changed"));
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
    const failed = stored !== undefined && (stored.error !== null || hasFailed(stored));
    // Versions until 0.9.1 updated only lastRun, even if another version had set lastSuccess.
    const lastSuccess =
      stored && !failed ? (stored.lastRun ?? stored.lastSuccess ?? null) : stored?.lastSuccess;
    return {
      ...never,
      unavailable: false,
      failures: 0,
      ...stored,
      lastSuccess: stored ? lastSuccess : null,
      running,
    };
  }

  #save(id: string, change: Partial<SubscriptionState>): void {
    this.#store.db.setKv(`subscription:${id}`, { ...this.#state(id), ...change });
    this.#onChange();
  }

  #schedule(id: string, job: Job, delay: number): void {
    // Only the time says when there is a message.
    if (job.notifies) return;
    if (job.abort.signal.aborted || this.#automatic.signal.aborted) return;
    clearTimeout(job.timer);
    // setTimeout cannot count beyond 24 days.
    const wait = Math.min(delay, 24 * 3600_000);
    job.due = performance.now() + wait;
    job.timer = setTimeout(() => {
      job.due = Infinity;
      void this.#execute(id, job).catch(() => {});
    }, wait);
  }

  #watch(id: string, job: Job, found: Found): void {
    const { extension, source } = found;
    // The check says it.
    if (this.#missing(id, found, job.params)) return;
    job.watching = true;
    const params = { source: source.id, params: job.params, token: id };
    const signal = AbortSignal.any([job.abort.signal, this.#automatic.signal]);
    const options = { timeout: Infinity, signal, automatic: true };
    extension.call("collector", "watch", params, options).catch((error: Error) => {
      if (signal.aborted) return;
      job.watching = false;
      // `changes` says the same.
      if (error instanceof Unavailable) return;
      if (hasFailed(this.#state(id))) return;
      this.#save(id, { error: `Watching failed: ${error.message}` });
    });
  }

  #execute(id: string, job: Job, run?: Run): Promise<void> {
    if (job.run) {
      job.again = true;
      return job.run;
    }
    const manual = run === "manual";
    const signals = [job.abort.signal];
    if (!manual || job.startsAgent) signals.push(this.#automatic.signal);
    if (run && !manual) signals.push(run.signal);
    const signal = AbortSignal.any(signals);
    let pending: Promise<void>;
    const attempt = async () => {
      try {
        do {
          job.again = false;
          signal.throwIfAborted();
          await this.#pull(id, job, signal, run);
          signal.throwIfAborted();
        } while (job.again && !manual);
        job.failures = 0;
        const now = Date.now();
        const fine = {
          error: null,
          hint: undefined,
          offer: undefined,
          unavailable: false,
          forAgent: false,
          failedSince: undefined,
          failures: 0,
        };
        this.#save(id, { lastRun: now, lastSuccess: now, ...fine });
        this.#takeOver(id);
        // The process may have ended in between.
        const found = this.#find(job.subscription);
        if (found?.source.watches && !job.watching && !this.#automatic.signal.aborted) {
          this.#watch(id, job, found);
        }
      } catch (error) {
        if (signal.aborted) {
          if (manual && job.startsAgent && this.isPaused)
            throw new Error("Automatic runs are paused");
          throw error;
        }
        const unavailable = error instanceof Unavailable;
        const forAgent = error instanceof SourceError;
        // It costs little to ask again, and the user may log in at any time.
        job.failures = unavailable ? 0 : job.failures + 1;
        const fields = this.fieldsOf(job.subscription);
        const { lastSuccess, stored, error: prevError, failedSince } = this.#state(id);
        // Another device collected it before.
        const workedElsewhere = lastSuccess === null && !stored && this.#store.hasContentOf(id);
        const now = Date.now();
        this.#save(id, {
          lastRun: now,
          ...(workedElsewhere && { lastSuccess: undefined }),
          error: (error as Error).message,
          hint: unavailable || forAgent ? error.hint : undefined,
          offer: unavailable ? validOffer(fields, error.offer) : undefined,
          unavailable,
          forAgent,
          failedSince: prevError !== null ? (failedSince ?? now) : now,
          failures: job.failures,
        });
        throw error;
      } finally {
        job.run = null;
        if (job.manual === pending) job.manual = null;
        if (manual && job.again) this.#schedule(id, job, 0);
        const { interval } = job.subscription;
        const backoff = Math.min(interval * 2 ** job.failures, Math.max(interval, MAX_BACKOFF));
        // What the source noticed during this run comes sooner.
        if (performance.now() + backoff * 1000 < job.due) this.#schedule(id, job, backoff * 1000);
        this.#onChange();
      }
    };
    pending = Promise.resolve().then(attempt);
    job.run = pending;
    if (manual) job.manual = pending;
    this.#onChange();
    return pending;
  }

  async #pull(id: string, job: Job, signal: AbortSignal, run?: Run): Promise<void> {
    const found = this.#find(job.subscription);
    if (!found) throw new Error("The extension is not ready");
    const missing = this.#missing(id, found, job.params);
    if (missing) throw new Unavailable(missing);
    if (run && run !== "manual") {
      const call = { notifier: found.source.id, params: job.params, message: run.message };
      try {
        await found.extension.call("collector", "send", call, { signal, automatic: true });
      } catch (error) {
        // Extension errors, including their causes and hints, can contain the address or the message.
        const reason = (error as Error).message;
        throw new Error(
          /^HTTP [45]\d\d$/.test(reason) ? reason : "The service did not accept the message.",
        );
      }
      return;
    }
    await this.#manager.collect(() =>
      found.extension.with(
        "collector",
        (process) => this.#pullFrom(process, found, id, job, signal, run === "manual"),
        run !== "manual",
      ),
    );
  }

  async #pullFrom(
    process: ExtensionProcess,
    found: Found,
    id: string,
    job: Job,
    signal: AbortSignal,
    manual = false,
  ): Promise<void> {
    const { params } = job;
    const { extension, source } = found;
    const call = { source: source.id, params };
    for (;;) {
      job.startsOver = false;
      const cursor = this.#store.db.kv<Json>(`cursor:${id}`);
      const options = { signal, ...(manual && source.startsAgent && { timeout: Infinity }) };
      const changes = checkChanges(
        await process.call("changes", { ...call, cursor, manual }, options),
      );
      const pathFor = (item: string) => {
        const path = `${SPACE}/${source.writes}/${item}`;
        const owned = extension.package.manifest.owns.some((o) => isWithin(path, `${SPACE}/${o}`));
        if (!isResourcePath(path) || !owned)
          throw new Error(`Invalid item ID from source: ${item}`);
        return path;
      };
      const queue = changes.items.values();
      const errors: string[] = [];
      let hint: string | undefined;
      const failed = new Set<string>();
      let unavailable: Unavailable | undefined;
      const worker = async () => {
        for (const item of queue) {
          signal.throwIfAborted();
          let path: string | undefined;
          try {
            path = pathFor(item.id);
            await this.#storeItem(process, id, job, found, path, item, signal);
          } catch (error) {
            signal.throwIfAborted();
            // The list says it is back even when the new content could not be fetched.
            if (path) this.#store.markGone(path, false);
            if (error instanceof Unavailable) unavailable = error;
            failed.add(item.id);
            if (!errors.length && error instanceof SourceError) hint = error.hint;
            errors.push(`${item.id}: ${(error as Error).message}`);
          }
        }
      };
      await Promise.all(Array.from({ length: PARALLEL }, worker));
      signal.throwIfAborted();
      for (const gone of changes.deleted ?? []) this.#store.markGone(pathFor(gone));
      if (!unavailable) {
        const absorbed = changes.absorbed?.filter(({ into }) => !failed.has(into));
        this.#dropAbsorbed(absorbed, pathFor);
      }
      signal.throwIfAborted();
      // The cursor moves only when everything before it is stored. A repeated item costs nothing.
      if (unavailable) throw unavailable;
      if (errors.length > 0) {
        const more = errors.length > 1 ? ` (and ${errors.length - 1} more)` : "";
        const message = `${errors[0]}${more}`;
        throw hint ? new SourceError(message, hint) : new Error(message);
      }
      if (job.startsOver) continue;
      if (changes.cursor !== undefined) this.#store.db.setKv(`cursor:${id}`, changes.cursor);
      if (!changes.more) return;
      if (sameJson(changes.cursor ?? cursor, cursor)) {
        throw new Error("The source asks to be called again without a new cursor");
      }
    }
  }

  /** Their content is part of other items by now. The user did not delete it, so it may return. */
  #dropAbsorbed(items: Changes["absorbed"] = [], pathFor: (id: string) => string): void {
    const isStored = (path: string) => {
      const row = this.#store.row(path);
      return row !== undefined && !row.deleted && row.kind === "synced";
    };
    for (const { id, into } of items) {
      const path = pathFor(id);
      // The user can have deleted the other one, or written something of their own there.
      if (!isStored(path) || !isStored(pathFor(into))) continue;
      this.#store.delete(path, null, { mayReturn: true });
      this.#store.db.run("DELETE FROM upstream WHERE path = ?", path);
    }
  }

  async #storeItem(
    process: ExtensionProcess,
    id: string,
    { params, subscription: { relation } }: Job,
    { extension, source }: Found,
    path: string,
    item: { id: string; version: string },
    signal: AbortSignal,
  ): Promise<void> {
    const { db } = this.#store;
    const known = db.get<{ version: string }>("SELECT version FROM upstream WHERE path = ?", path);
    if (known?.version === item.version) {
      const origin = this.#store.head(path)?.origin;
      const previous = origin?.subscription;
      // Two subscriptions can share an item. Its owner stays the same until somebody stops that one.
      if (!previous || previous === id || this.#entry(previous)?.row.enabled) {
        if (origin?.goneUpstream) this.#store.markGone(path, false);
        return;
      }
      if (origin.extension === extension.id && origin.source === source.id) {
        this.#store.markGone(path, false, id);
        return;
      }
      // A different source has its own versions and must supply its own content and origin.
    }
    // The user deleted it. New upstream activity does not bring it back.
    if (this.#store.isHeld(path)) return;
    // Somebody has written something of their own there.
    const row = this.#store.row(path);
    if (row && !row.deleted && row.kind !== "synced") return;
    const cleared = row?.deleted === 1 && !isWanted(this.#store.head(path)!);
    const resource = this.#store.read(path);
    const stored = resource && { ...resource, said: this.#store.saidIn(path) };
    const content = await process.call(
      "fetch",
      { source: source.id, params, id: item.id, version: item.version, stored, cleared },
      { signal },
    );
    signal.throwIfAborted();
    // Meanwhile, the user can have deleted it, or removed the subscription on another device.
    if (this.#store.isHeld(path) || !this.#settings.get(id)) return;
    if (content) {
      checkSourceContent(content);
      const meta = {
        title: content.title,
        ...(relation === "followed" && { relation }),
        ...(source.perDevice && { device: this.#store.device.slug }),
        ...content.meta,
      };
      if (content.files && Object.hasOwn(content.files, SAID))
        throw new Error(`Return \`said\` instead of a file ${SAID}, which Sowuu writes itself`);
      const files = {
        ...content.files,
        ...(content.said?.length && { [SAID]: writeSaid(content.said, content.body) }),
        [INDEX]: format(meta, content.body),
      };
      const before = this.#store.head(path);
      const after = this.#store.put(
        path,
        (head) =>
          content.keepsFiles && head && !head.deleted ? withKept(files, head.files) : files,
        {
          kind: "synced",
          origin: { extension: extension.id, source: source.id, relation, subscription: id },
        },
      );
      if (!before || (after.id !== before.id && !isSaidOnly(before, after))) {
        this.#save(id, { stored: this.#state(id).stored + 1, lastChange: Date.now() });
      }
    } else if (stored?.gone) this.#store.markGone(path, false);
    db.run("INSERT OR REPLACE INTO upstream VALUES (?, ?)", path, item.version);
  }
}

/** Adds what was stored before, except for what cannot exist beside the new files. */
function withKept(files: Record<string, FileContent>, stored: FileEntry[]) {
  const names = new NameSet();
  for (const path of Object.keys(files)) names.add(path);
  // What was said stood in the page of that time.
  const kept = stored.filter(
    ({ path }) => path !== SAID && !Object.hasOwn(files, path) && !names.add(path),
  );
  return { ...Object.fromEntries(kept.map((f) => [f.path, f])), ...files };
}

const command = (rest: string) => `sowuu ${process.env.SOWUU_DEV ? "dev " : ""}${rest}`;

/** Only declared parameters that apply to all devices can be offered for one-click approval. */
function validOffer(fields: SourceFields, offer: unknown): Values | undefined {
  if (!offer || typeof offer !== "object" || Array.isArray(offer)) return undefined;
  const entries = Object.entries(offer as Values);
  if (entries.length === 0) return undefined;
  try {
    const checked = checkChange(sharedFields(fields), offer as Values);
    return Object.values(checked).some((v) => v === null) ? undefined : checked;
  } catch {
    return undefined;
  }
}

/** Which values count for all devices and which for single ones. It checks the latter. */
function sort(
  fields: SourceFields,
  params: Values,
  devices: string[],
  deviceParams: Record<string, Values> = {},
) {
  rejectUnknown(fields, params);
  const { shared, own } = split(fields, params);
  const all: Record<string, Values> = { ...deviceParams };
  for (const id of devices) all[id] = { ...own, ...all[id] };
  return {
    shared,
    own: Object.entries(all).map(([id, values]) => [id, checkOwn(fields, values)] as const),
  };
}

/**
 * Two entries for data that each device has for itself count as one, whichever of them a device or an
 * older Sowuu keeps. So their values belong to the source and not to an entry.
 */
const ownerOf = (id: string, { devices, extension, source }: Subscription): string =>
  devices === "all" ? `${extension}/${safeId(source)}` : id;

interface Found {
  extension: Extension;
  source: SourceInfo;
}
