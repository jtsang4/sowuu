import * as fs from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import type { ExtensionManifest, Json, Values } from "@sowuu/sdk";
import { z } from "zod";
import { sha256 } from "../blobs.ts";
import { BUILT_IN, FROM_NPM, TROUBLES } from "../messages.ts";
import { isWithin, randomId, slug } from "../names.ts";
import { Settings } from "../settings.ts";
import type { Store } from "../store.ts";
import { Choices } from "./choices.ts";
import type { SettingFields } from "./choices.ts";
import { Extension } from "./extension.ts";
import { Installer } from "./installer.ts";
import type { Lock, Staged } from "./installer.ts";
import { platformProblem, readPackage, readTranslations } from "./manifest.ts";
import type { ExtensionPackage } from "./manifest.ts";
import { endLeftovers } from "./programs.ts";
import type { Contributions, HostApi, TypeInfo } from "./protocol.ts";
import { readSkill } from "./skills.ts";
import type { Skill } from "./skills.ts";
import { formatSpec, parseSpec } from "./spec.ts";
import type { Spec } from "./spec.ts";

const offered = z.array(z.looseObject({ id: z.string() })).default([]);

/** One row for each extension that was installed, and for each built-in one that was turned off. */
const rowSchema = z.object({
  enabled: z.boolean().default(true),
  /**
   * One value, so that a merge of two updates takes all of it from one device. `lockfile` names a
   * file of the row after its content, so the files of both updates can exist until the next one.
   */
  installed: z
    .object({
      spec: z.string(),
      version: z.string(),
      integrity: z.string().optional(),
      commit: z.string().optional(),
      lockfile: z.string().optional(),
      /** What it offers, so that other devices know it without running its collector. */
      offers: z
        .object({ sources: offered, types: offered, processors: offered, extractors: offered })
        .transform((all) => all as unknown as Contributions)
        .optional(),
    })
    .optional(),
  /** Processors run on one device only, or every device would repeat the same work. */
  processorsOn: z.string().optional(),
});

type Row = z.infer<typeof rowSchema>;
type Installed = NonNullable<Row["installed"]>;

const BUILTIN_DIR = fileURLToPath(
  new URL(
    import.meta.url.endsWith(".ts") ? "../../../../extensions" : "./extensions",
    import.meta.url,
  ),
);

export interface ExtensionInfo {
  id: string;
  name: string;
  title: string;
  description: string;
  version: string;
  source: string;
  /** `builtin` comes with Sowuu, `local` is a directory on this device only. */
  origin: "builtin" | "installed" | "local";
  /** `ready` means that its code can run, not that it does at the moment. */
  state: "ready" | "starting" | "disabled" | "failed";
  /** Why it failed. */
  error: string | null;
  owns: string[];
  permissions: NonNullable<ExtensionManifest["permissions"]>;
  /** What the user can set, and the values that apply on this device. */
  settings: { fields: SettingFields; values: Values };
  hasUi: boolean;
  translations: Record<string, Record<string, string>>;
  /**
   * The device that runs its processors, by ID. `each` device does it for extensions that are not
   * installed for all, and `nobody` after that one was removed. Null when there are no processors.
   */
  processorsOn: string | null;
  /** Changes with the code, so that a page knows when to load it again. */
  build: string;
}

/** What the user confirms before anything is installed. */
export interface InstallPlan {
  token: string;
  id: string;
  name: string;
  title: string;
  description: string;
  source: string;
  version: string;
  commit: string | null;
  installed: string | null;
  owns: string[];
  permissions: NonNullable<ExtensionManifest["permissions"]>;
  /** Permissions the installed version did not ask for. */
  added: string[];
  /** What its instructions for agents are for. Null when it has none. */
  skill: string | null;
}

/** One extension that should be here, wherever the instruction came from. */
interface Wanted {
  id: string;
  origin: ExtensionInfo["origin"];
  source: string;
  enabled: boolean;
  processorsOn: string;
  /** Changes when the extension has to be loaded again. */
  key: string;
  offers?: Contributions;
  locate(): Promise<string>;
}

interface Entry {
  wanted: Wanted;
  /** Once it is on this device. */
  package?: ExtensionPackage;
  dir?: string;
  translations?: ExtensionInfo["translations"];
  extension?: Extension;
  error?: string;
}

export const EACH = "each";
/** In place of a device that was removed. */
export const NOBODY = "nobody";

/** The first start after an installation is slow, because the system checks every new program. */
const LONGEST_START = 30_000;
const TYPES = "extensionTypes";
/** Many write `todos` or `agent_session` for an extension that they know from a list. */
const loosely = (id: string) => id.replace(/^sowuu-|-|s$/g, "");

/** Whoever comes first keeps a place that two extensions claim, the same one on every device. */
const RANK = ["builtin", "local", "installed"];

export type NotReady = "starting" | "off" | "failed" | "missing";

/** What an extension is without running it, for a process that only reads. */
export interface KnownExtension {
  key: string;
  dir?: string;
  error?: string;
  offers?: Contributions;
}

export interface ManagerOptions {
  known?: Record<string, KnownExtension>;
  store: Store;
  dir: string;
  /** Settings come from the manager itself. */
  host: (extension: string) => Omit<HostApi, "setting">;
  onChange: () => void;
  onCollect?: (running: boolean) => void;
  builtinDir?: string;
  env?: () => NodeJS.ProcessEnv;
  /** How long commands wait for extensions that are still starting. */
  startTimeout?: number;
}

/** Installs extensions, gives access to their code, and follows changes made on other devices. */
export class ExtensionManager {
  readonly #options: ManagerOptions;
  readonly #installer: Installer;
  readonly #settings: Settings<Row>;
  readonly #choices: Choices;
  readonly #entries = new Map<string, Entry>();
  /** Their processes can already be running before we know what they offer. */
  readonly #starting = new Set<Extension>();
  /** Those that were replaced or removed while something still ran. */
  readonly #retiring = new Set<Extension>();
  readonly #plans = new Map<
    string,
    { spec: Spec; staged: Staged | null; package: ExtensionPackage }
  >();
  #work: Promise<void> = Promise.resolve();
  readonly #first = Promise.withResolvers<void>();
  #stopped = false;

  #collecting = 0;
  #lastTypes: Record<string, TypeInfo[]>;

  /** A source or processor may edit files directly, including through a program it starts. */
  async collect<T>(work: () => Promise<T>): Promise<T> {
    if (!this.#collecting) this.#options.onCollect?.(true);
    this.#collecting++;
    try {
      return await work();
    } finally {
      if (!--this.#collecting) this.#options.onCollect?.(false);
    }
  }

  constructor(options: ManagerOptions) {
    this.#options = options;
    this.#installer = new Installer(options.dir, options.env?.());
    this.#settings = new Settings(options.store, "extension", rowSchema);
    this.#choices = new Choices(options.store);
    this.#lastTypes = options.store.db.kv(TYPES) ?? {};
    // Left behind by a crash.
    if (!options.store.db.readOnly) {
      this.#installer.discardInterrupted();
      fs.rmSync(this.#buildDir, { recursive: true, force: true });
    }
  }

  // State

  list(): ExtensionInfo[] {
    return [...this.#entries.values()].map((entry): ExtensionInfo => {
      const { wanted, extension } = entry;
      const manifest = entry.package?.manifest;
      const state = this.#stateOf(entry);
      return {
        id: wanted.id,
        name: entry.package?.name ?? wanted.id,
        title: manifest?.title ?? wanted.id,
        description: manifest?.description ?? "",
        version: entry.package?.version ?? "",
        source: wanted.source,
        origin: wanted.origin,
        state,
        error: state === "failed" ? this.#errorOf(entry) : null,
        owns: manifest?.owns ?? [],
        permissions: manifest?.permissions ?? {},
        settings: {
          fields: manifest?.settings ?? {},
          values: this.#choices.values(wanted.id, manifest?.settings ?? {}),
        },
        hasUi: state === "ready" && manifest?.ui !== undefined,
        translations: entry.translations ?? {},
        processorsOn: extension?.contributions.processors.length ? wanted.processorsOn : null,
        build: extension?.build ?? "",
      };
    });
  }

  known(): Record<string, KnownExtension> {
    const all = [...this.#entries].map(([id, { wanted, dir, error, extension }]) => {
      return [id, { key: wanted.key, dir, error, offers: extension?.contributions }] as const;
    });
    return Object.fromEntries(all);
  }

  /** All that can be used on this device. */
  ready(): Extension[] {
    return [...this.#entries.values()].flatMap((entry) =>
      entry.extension && this.#stateOf(entry) === "ready" ? [entry.extension] : [],
    );
  }

  /** Types of those that are installed but not ready, as they were the last time. Other rules need an extension that is on. */
  idleTypes(): (TypeInfo & { extension: string; isOff: boolean })[] {
    return [...this.#entries].flatMap(([extension, entry]) => {
      const state = this.#stateOf(entry);
      if (state === "ready") return [];
      const types = entry.wanted.offers?.types ?? this.#lastTypes[extension] ?? [];
      return types.map((type) => ({ ...type, extension, isOff: state === "disabled" }));
    });
  }

  /** Only what is installed stays, so it cannot grow, and a new version replaces all that the old one said. */
  #rememberTypes(): void {
    const { db } = this.#options.store;
    if (db.readOnly) return;
    const types = Object.fromEntries(
      [...this.#entries].flatMap(([id, { extension }]) => {
        const known = extension?.contributions.types ?? this.#lastTypes[id];
        return known ? [[id, known]] : [];
      }),
    );
    if (isDeepStrictEqual(types, this.#lastTypes)) return;
    this.#lastTypes = types;
    db.setKv(TYPES, types);
  }

  get(id: string): Extension | undefined {
    return this.ready().find((extension) => extension.id === id);
  }

  /** The same, but waits while it starts, for example because one of its settings changed. */
  async whenReady(id: string): Promise<Extension> {
    if (!this.get(id)) {
      const settled = await this.#awaitReconcile();
      if (!settled && !this.get(id) && this.whyNot(id) === "starting") {
        throw new Error(this.#stillStarting([id]));
      }
    }
    const extension = this.get(id);
    if (!extension) throw new Error(`The extension "${id}" is not ready: ${this.explain(id)}`);
    return extension;
  }

  #stateOf(entry: Entry): ExtensionInfo["state"] {
    if (!entry.wanted.enabled) return "disabled";
    if (this.#errorOf(entry) !== null) return "failed";
    return entry.extension ? "ready" : "starting";
  }

  #errorOf(entry: Entry): string | null {
    const { wanted, package: found } = entry;
    const rank = ({ origin, id }: Wanted) => `${RANK.indexOf(origin)} ${id}`;
    const stronger =
      found &&
      this.#clashes(wanted.id, found.manifest).find(([other]) => rank(other.wanted) < rank(wanted));
    return entry.error ?? (stronger ? taken(stronger) : null);
  }

  /** Skills of the extensions that are on. Null while one is not ready, so nobody knows its skill. */
  skills(): Map<string, Skill | null> {
    return new Map(
      [...this.#entries.values()].flatMap((entry): [string, Skill | null][] => {
        const state = this.#stateOf(entry);
        if (state === "disabled") return [];
        if (state !== "ready") return [[entry.wanted.id, null]];
        const skill = entry.extension?.skill;
        return skill ? [[entry.wanted.id, skill]] : [];
      }),
    );
  }

  /** Whether any processor is on, wherever it runs. */
  hasProcessors(present: (device: string) => string): boolean {
    return [...this.#entries.values()].some(
      ({ wanted: { enabled, processorsOn, offers }, extension }) =>
        enabled &&
        present(processorsOn) !== NOBODY &&
        Boolean((extension?.contributions ?? offers)?.processors.length),
    );
  }

  /** Whether processors of this extension run on this device. */
  processesHere(id: string): boolean {
    const device = this.#entries.get(id)?.wanted.processorsOn;
    return device === EACH || device === this.#options.store.device.id;
  }

  ui(id: string): Promise<string> {
    const extension = this.get(id);
    if (!extension) throw new Error(`The extension "${id}" is not ready: ${this.explain(id)}`);
    return extension.page();
  }

  ownsSetting(path: string): boolean {
    return this.#settings.owns(path) || this.#choices.owns(path);
  }

  // Installing

  async inspect(source: string): Promise<InstallPlan> {
    const spec = parseSpec(source);
    if (spec.type === "builtin") throw new Error(BUILT_IN + spec.name);
    if (spec.type === "npm") this.#checkBuiltIn(spec.name, source.trim());
    const staged = spec.type === "file" ? null : await this.#installer.stage(spec);
    const found = staged?.package ?? readPackage((spec as Spec & { type: "file" }).path);
    const token = randomId(12);
    const { id, name, manifest } = found;
    const dir = staged?.packageDir ?? (spec as Spec & { type: "file" }).path;
    let skill: Skill | undefined;
    try {
      skill = readSkill(id, dir, manifest);
      this.#checkIdentity(found, spec);
      this.#checkOwnership(id, manifest);
    } catch (error) {
      if (staged) this.#installer.discard(staged.dir);
      throw error;
    }
    this.#plans.set(token, { spec, staged, package: found });
    setTimeout(() => this.cancel(token), 15 * 60_000).unref();
    const current = this.#entries.get(id)?.package;
    const before = new Set(permissionsOf(current?.manifest));
    return {
      token,
      id,
      name,
      title: manifest.title,
      description: manifest.description ?? "",
      source: formatSpec(spec),
      version: found.version,
      commit: staged?.lock.commit ?? null,
      installed: current?.version ?? null,
      owns: manifest.owns,
      permissions: manifest.permissions ?? {},
      added: permissionsOf(manifest).filter((p) => !before.has(p)),
      skill: skill?.description ?? null,
    };
  }

  cancel(token: string): void {
    const plan = this.#plans.get(token);
    this.#plans.delete(token);
    if (plan?.staged) this.#installer.discard(plan.staged.dir);
  }

  /** Installs exactly what `inspect` showed. */
  async install(token: string): Promise<ExtensionInfo> {
    const plan = this.#plans.get(token);
    if (!plan) throw new Error("This installation has expired. Start again.");
    this.#plans.delete(token);
    const { spec, staged, package: found } = plan;
    const { id } = found;
    if (staged) {
      // Before it replaces a version that works.
      const trial = this.#extension(found, staged.packageDir);
      let offers: Contributions;
      try {
        await trial.compile();
        offers = await this.#describe(trial);
      } catch (error) {
        this.#installer.discard(staged.dir);
        throw error;
      } finally {
        await trial.stop();
      }
      const { lockfile, ...lock } = staged.lock;
      const dir = this.#installer.activate(staged);
      this.#rememberDir(id, lock, dir);
      const file = lockfile && `lock-${sha256(lockfile).slice(0, 12)}.json`;
      this.#settings.set(
        id,
        {
          enabled: true,
          installed: { spec: formatSpec(spec), ...lock, ...(file && { lockfile: file }), offers },
          processorsOn: this.#settings.get(id)?.processorsOn ?? this.#options.store.device.id,
        },
        file ? { [file]: lockfile } : {},
      );
      this.#setLocal(id, null);
    } else if (spec.type === "file") {
      this.#setLocal(id, spec.path);
    }
    await this.reconcile();
    return this.#info(id);
  }

  /** Returns null when the newest allowed version is already installed. */
  async findUpdate(id: string): Promise<InstallPlan | null> {
    const current = this.#settings.get(id)?.installed;
    if (!current) {
      if (this.#entries.get(id)?.wanted.origin === "local") {
        throw new Error(
          `Only extensions from npm or Git can be updated. "${id}" is from a local folder; run \`sowuu ext reload ${id}\` after changes.`,
        );
      }
      throw new Error("Only extensions from npm or Git can be updated");
    }
    const plan = await this.inspect(current.spec);
    const lock = this.#plans.get(plan.token)?.staged?.lock;
    if (lock?.integrity === current.integrity && lock?.commit === current.commit) {
      this.cancel(plan.token);
      return null;
    }
    return plan;
  }

  /** On all devices. */
  async setEnabled(id: string, enabled: boolean): Promise<void> {
    const wanted = this.#entries.get(id)?.wanted ?? this.#wanted().get(id);
    if (!wanted) throw new Error(`No extension "${id}"`);
    if (wanted.origin === "local") throw new Error("Remove a local extension instead");
    this.#change(id, { enabled });
    await this.reconcile();
  }

  /** Why an extension cannot be used here, or null when it can. */
  whyNot(id: string): NotReady | null {
    const entry = this.#entries.get(id);
    if (!entry) return "missing";
    const state = this.#stateOf(entry);
    return state === "ready" ? null : state === "disabled" ? "off" : state;
  }

  /** The same as a sentence. */
  explain(id: string): string {
    const entry = this.#entries.get(id);
    const reason = this.whyNot(id);
    const error = entry && this.#errorOf(entry);
    if (reason === "failed" && error) return error;
    return reason && reason !== "starting" ? TROUBLES[reason] : "It is starting";
  }

  /** Nobody does the background work of a removed device until the user chooses another one. */
  release(device: string): void {
    for (const [id, { processorsOn }] of this.#settings.all()) {
      if (processorsOn === device) this.#change(id, { processorsOn: NOBODY });
    }
  }

  /** Chooses the device that runs the processors. */
  async processOn(id: string, device: string): Promise<void> {
    if (!this.#settings.get(id)?.installed) throw new Error(`"${id}" already runs on each device`);
    this.#change(id, { processorsOn: device });
    await this.reconcile();
  }

  /** Changes some of its settings. An empty value goes back to the default. */
  async configure(id: string, change: Values): Promise<ExtensionInfo> {
    const entry = this.#entries.get(id);
    if (!entry) throw new Error(`No extension "${id}"`);
    const { package: found } = entry;
    if (!found) throw new Error(`The extension "${id}" is not ready: ${this.explain(id)}`);
    this.#choices.set(id, found.manifest.settings ?? {}, change);
    await this.reconcile();
    return this.#info(id);
  }

  #setting({ id, manifest: { settings = {} } }: ExtensionPackage, name: string): Json | undefined {
    if (!Object.hasOwn(settings, name)) {
      throw new Error(`The manifest has no setting "${name}"`);
    }
    return this.#choices.values(id, settings)[name];
  }

  #change(id: string, change: Partial<Row>): void {
    const row = this.#settings.get(id) ?? { enabled: true };
    const name = row.installed?.lockfile;
    const lockfile = name && this.#settings.file(id, name);
    this.#settings.set(id, { ...row, ...change }, lockfile ? { [name]: lockfile } : {});
  }

  /** Resources written by the extension stay. */
  async remove(id: string): Promise<void> {
    const origin = (this.#entries.get(id)?.wanted ?? this.#wanted().get(id))?.origin;
    if (!origin) throw new Error(`No extension "${id}"`);
    if (origin === "builtin") throw new Error("Built-in extensions can only be turned off");
    if (origin === "local") this.#setLocal(id, null);
    else this.#settings.delete(id);
    await this.reconcile();
    if (origin === "installed") this.#installer.clean(id, null);
  }

  /** Compiles and starts an extension again, for example after editing a local one. */
  async reload(id: string): Promise<ExtensionInfo> {
    const entry = this.#entries.get(id);
    if (!entry && !this.#wanted().has(id)) throw new Error(`No extension "${id}"`);
    if (entry) entry.wanted.key = "";
    await this.reconcile();
    return this.#info(id);
  }

  setZone(name: string): void {
    for (const extension of this.#all()) extension.setZone(name);
    for (const extension of this.#starting) extension.setZone(name);
  }

  /** Starts all extensions again, for example after something they were told at start changed. */
  async restart(): Promise<void> {
    for (const entry of this.#entries.values()) entry.wanted.key = "";
    await this.reconcile();
  }

  #info(id: string): ExtensionInfo {
    return this.list().find((e) => e.id === id) as ExtensionInfo;
  }

  #local(): Record<string, string> {
    return this.#options.store.db.kv<Record<string, string>>("localExtensions") ?? {};
  }

  #setLocal(id: string, path: string | null): void {
    const local = this.#local();
    if (path) local[id] = path;
    else delete local[id];
    this.#options.store.db.setKv("localExtensions", local);
  }

  #rememberDir(id: string, lock: Lock, dir: string): void {
    this.#options.store.db.setKv(`extensionDir:${id}`, { key: lockKey(lock), dir });
  }

  // Loading

  #wanted(): Map<string, Wanted> {
    const wanted = new Map<string, Wanted>();
    const builtinDir = this.#options.builtinDir ?? BUILTIN_DIR;
    const rows = this.#settings.all();
    const add = (w: Wanted) => {
      // It may have read its settings long ago, for example to watch something.
      const choices = JSON.stringify(this.#choices.stored(w.id));
      wanted.set(w.id, { ...w, key: `${w.key}|${w.enabled}|${choices}` });
    };
    for (const name of fs.existsSync(builtinDir) ? fs.readdirSync(builtinDir).sort() : []) {
      const dir = join(builtinDir, name);
      if (!fs.existsSync(join(dir, "package.json"))) continue;
      const { id, version } = readPackage(dir);
      add({
        id,
        origin: "builtin",
        source: `builtin:${name}`,
        enabled: rows.get(id)?.enabled ?? true,
        processorsOn: EACH,
        key: version,
        locate: () => Promise.resolve(dir),
      });
    }
    for (const [id, { installed, enabled, processorsOn = NOBODY }] of rows) {
      if (!installed) continue;
      add({
        id,
        origin: "installed",
        source: installed.spec,
        enabled,
        processorsOn,
        key: lockKey(installed),
        offers: installed.offers,
        locate: () => this.#download(id, installed),
      });
    }
    for (const [id, dir] of Object.entries(this.#local())) {
      add({
        id,
        origin: "local",
        source: `file:${dir}`,
        enabled: true,
        processorsOn: EACH,
        key: dir,
        locate: () => Promise.resolve(dir),
      });
    }
    return wanted;
  }

  /** The version chosen on whichever device installed it, downloaded here if necessary. */
  async #download(id: string, installed: Installed): Promise<string> {
    const known = this.#options.store.db.kv<{ key: string; dir: string }>(`extensionDir:${id}`);
    if (known?.key === lockKey(installed) && fs.existsSync(known.dir)) return known.dir;
    const spec = parseSpec(installed.spec);
    if (spec.type !== "npm" && spec.type !== "git") {
      throw new Error(`Cannot install ${installed.spec}`);
    }
    const lockfile = installed.lockfile && this.#settings.file(id, installed.lockfile);
    const staged = await this.#installer.stage(spec, { ...installed, lockfile });
    const dir = this.#installer.activate(staged);
    this.#rememberDir(id, installed, dir);
    return dir;
  }

  /** Makes the loaded extensions match the settings. Calls run one after another. */
  reconcile(): Promise<void> {
    this.#work = this.#work
      .then(() => this.#reconcile())
      .catch(() => {})
      .then(() => this.#first.resolve());
    return this.#work;
  }

  /** Sowuu answers before its extensions are ready. Whoever misses one waits here before giving up. */
  async started(): Promise<void> {
    await this.#within(this.#first.promise, Date.now() + this.#startTimeout);
  }

  /** Waits until extensions have finished starting, or fails honestly after the limit. */
  async waitReady(): Promise<void> {
    if (await this.#awaitReconcile()) return;
    const starting = this.list()
      .filter(({ state }) => state === "starting")
      .map(({ id }) => id);
    // Something else can take long, such as the installation of another one.
    if (starting.length > 0) throw new Error(this.#stillStarting(starting));
  }

  get #startTimeout(): number {
    return this.#options.startTimeout ?? LONGEST_START;
  }

  #stillStarting(starting: string[]): string {
    const seconds = Math.max(1, Math.round(this.#startTimeout / 1000));
    if (starting.length === 1) {
      return `The extension "${starting[0]}" is still starting after ${seconds} seconds. Try again shortly.`;
    }
    return `Extensions are still starting after ${seconds} seconds. Try again shortly.`;
  }

  async #awaitReconcile(): Promise<boolean> {
    const deadline = Date.now() + this.#startTimeout;
    if (!(await this.#within(this.#first.promise, deadline))) return false;
    let work: Promise<void> | undefined;
    while (work !== this.#work) {
      work = this.#work;
      if (!(await this.#within(work, deadline))) return false;
    }
    return true;
  }

  async #within(work: Promise<void>, deadline: number): Promise<boolean> {
    const left = deadline - Date.now();
    if (left <= 0) return false;
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        work.then(() => true),
        new Promise<false>((resolve) => {
          timer = setTimeout(() => resolve(false), left);
          timer.unref();
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async #reconcile(): Promise<void> {
    if (this.#stopped) return;
    const wanted = this.#wanted();
    for (const [id, entry] of this.#entries) {
      if (wanted.get(id)?.key === entry.wanted.key) continue;
      this.#entries.delete(id);
      const { extension } = entry;
      if (!extension) continue;
      this.#retiring.add(extension);
      void extension.retire().finally(() => this.#retiring.delete(extension));
    }
    const loading: Promise<void>[] = [];
    for (const [id, want] of wanted) {
      const entry = this.#entries.get(id);
      if (entry) entry.wanted = want;
      if (!entry || entry.error !== undefined) loading.push(this.#load(want));
    }
    this.#options.onChange();
    await Promise.all(loading);
    this.#rememberTypes();
    this.#options.onChange();
  }

  async #load(wanted: Wanted): Promise<void> {
    const { id, origin, enabled, offers } = wanted;
    const entry: Entry = { wanted };
    this.#entries.set(id, entry);
    const { known } = this.#options;
    if (this.#options.store.db.readOnly) return this.#recall(entry, known?.[id]);
    try {
      if (this.#stopped) return;
      const dir = await wanted.locate();
      if (this.#stopped) return;
      entry.dir = dir;
      entry.package = readPackage(dir);
      entry.translations = readTranslations(dir, entry.package.manifest);
      if (!enabled) return;
      const extension = this.#extension(entry.package, dir);
      try {
        // Others were compiled when they were installed. This one changes while its author works on it.
        if (origin === "local") await extension.compile();
        if (this.#stopped) {
          await extension.stop();
          return;
        }
        if (offers) extension.contributions = offers;
        // What an extractor can read depends on the programs of this device, not of the one that installed it.
        if (!offers || (offers.extractors.length && !platformProblem(entry.package)))
          await this.#describe(extension);
        if (this.#stopped) {
          await extension.stop();
          return;
        }
      } catch (error) {
        await extension.stop();
        throw error;
      }
      entry.extension = extension;
      if (origin === "installed") this.#installer.clean(id, dir);
      this.#options.onChange();
    } catch (error) {
      entry.error = (error as Error).message;
    }
  }

  /** What was not ready in the other process counts as starting here. */
  #recall(entry: Entry, known?: KnownExtension): void {
    if (known?.key !== entry.wanted.key) return;
    entry.error = known.error;
    if (!known.dir) return;
    entry.package = readPackage(known.dir);
    if (!known.offers) return;
    entry.extension = this.#extension(entry.package, known.dir);
    entry.extension.contributions = known.offers;
  }

  get #buildDir(): string {
    return join(this.#options.dir, "build");
  }

  async #describe(extension: Extension): Promise<Contributions> {
    if (this.#stopped) throw new Error("The extension was stopped");
    this.#starting.add(extension);
    try {
      return await extension.describe();
    } finally {
      this.#starting.delete(extension);
    }
  }

  #extension(found: ExtensionPackage, dir: string): Extension {
    const { store, host } = this.#options;
    return new Extension({
      package: found,
      dir,
      skill: readSkill(found.id, dir, found.manifest),
      buildDir: this.#buildDir,
      device: store.device,
      host: { ...host(found.id), setting: (name) => this.#setting(found, name) },
    });
  }

  /** IDs come from package names, so a stranger's package could pass for an update. */
  /** Before anything is downloaded, because the package of that name can be from anybody. */
  #checkBuiltIn(name: string, source: string): void {
    const id = slug(name);
    const isLoose = !source.startsWith("npm:");
    const found = [...this.#wanted().values()].find(
      (w) => w.origin === "builtin" && (w.id === id || (isLoose && loosely(w.id) === loosely(id))),
    );
    if (!found) return;
    const lines = [BUILT_IN + found.id];
    if (!found.enabled) lines.push(`  sowuu ext enable ${found.id}`);
    if (found.id !== id) lines.push(`${FROM_NPM}npm:${source}`);
    throw new Error(lines.join("\n"));
  }

  #checkIdentity({ id, name }: ExtensionPackage, { type }: Spec): void {
    const current = this.#entries.get(id);
    // People who work on an extension run their copy instead of the installed one.
    if (!current || type === "file") return;
    if (current.wanted.origin === "builtin") {
      throw new Error(`"${name}" is the name of an extension that comes with Sowuu`);
    }
    if (current.package && current.package.name !== name) {
      throw new Error(`"${name}" is too similar to "${current.package.name}", which is installed`);
    }
  }

  #checkOwnership(id: string, manifest: ExtensionManifest): void {
    const [clash] = this.#clashes(id, manifest);
    if (clash) throw new Error(taken(clash));
  }

  /** Extensions that are on and write to the same places, with the first such place. */
  #clashes(id: string, manifest: ExtensionManifest): [Entry, string][] {
    return [...this.#entries.values()].flatMap((entry): [Entry, string][] => {
      const { wanted, package: other } = entry;
      if (wanted.id === id || !other || !wanted.enabled) return [];
      const place = manifest.owns.find((mine) =>
        other.manifest.owns.some((theirs) => isWithin(mine, theirs) || isWithin(theirs, mine)),
      );
      return place ? [[entry, place]] : [];
    });
  }

  #all(): Extension[] {
    return [
      ...new Set([
        ...this.#starting,
        ...this.#retiring,
        ...[...this.#entries.values()].flatMap(({ extension }) => extension ?? []),
      ]),
    ];
  }

  async stopAutomatic(): Promise<void> {
    await Promise.all(this.#all().map((extension) => extension.stopAutomatic()));
    endLeftovers(this.#options.store.device.id);
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    for (const token of this.#plans.keys()) this.cancel(token);
    // Interrupt extensions already starting so `#work` does not wait out a slow startup.
    await Promise.all([...this.#starting].map((extension) => extension.stop()));
    await this.#work;
    await Promise.all(this.#all().map((extension) => extension.stop()));
  }
}

const taken = ([{ package: owner }, place]: [Entry, string]) =>
  `"${place}" already belongs to ${owner?.manifest.title}`;

function permissionsOf(manifest?: ExtensionManifest): string[] {
  return Object.entries(manifest?.permissions ?? {}).flatMap(([kind, values]) =>
    (values ?? []).map((value) => `${kind}: ${value}`),
  );
}

function lockKey({ version, integrity, commit }: Pick<Lock, "version" | "integrity" | "commit">) {
  return `${version}|${integrity ?? ""}|${commit ?? ""}`;
}
