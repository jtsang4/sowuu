import * as fs from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionManifest } from "@sowuu/sdk";
import { z } from "zod";
import { sha256 } from "../blobs.ts";
import { isDeepStrictEqual } from "node:util";
import { TROUBLES } from "../messages.ts";
import { isWithin, randomId } from "../names.ts";
import { Settings } from "../settings.ts";
import type { Store } from "../store.ts";
import { VERSION } from "../version.ts";
import { buildBackend, buildUi } from "./build.ts";
import { Installer } from "./installer.ts";
import type { Lock, Staged } from "./installer.ts";
import { checkPlatform, readPackage, readTranslations, UnsupportedError } from "./manifest.ts";
import type { ExtensionPackage } from "./manifest.ts";
import { ExtensionProcess } from "./process.ts";
import type { Contributions, HostApi } from "./protocol.ts";
import { formatSpec, originOf, parseSpec } from "./spec.ts";
import type { Spec } from "./spec.ts";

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
    })
    .optional(),
  /** Processors run on one device only, or every device would repeat the same work. */
  processorsOn: z.string().optional(),
});
/** In place of a device that was removed. */
export const NOBODY = "nobody";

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
  /** Whether it is on at all, on any device. */
  enabled: boolean;
  /** Turned off on this device only. */
  offHere: boolean;
  /** `waiting` for the user's approval, `unsupported` on this system. */
  state: "running" | "starting" | "disabled" | "waiting" | "unsupported" | "failed";
  /** Why it failed or is not supported. */
  error: string | null;
  owns: string[];
  permissions: NonNullable<ExtensionManifest["permissions"]>;
  /** What it declares beyond what the user approved on this device. */
  added: string[];
  hasUi: boolean;
  translations: Record<string, Record<string, string>>;
  /** Device that runs the processors, or null when each device runs its own. */
  processorsOn: string | null;
  hasProcessors: boolean;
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
}

export interface Running {
  id: string;
  package: ExtensionPackage;
  process: ExtensionProcess | null;
  contributions: Contributions;
}

/** One extension that should run here, wherever the instruction came from. */
interface Wanted {
  id: string;
  origin: ExtensionInfo["origin"];
  source: string;
  enabled: boolean;
  offHere: boolean;
  processors: boolean;
  processorsOn: string | null;
  /** Changes when the extension has to be started again. */
  key: string;
  locate(): Promise<string>;
}

type Entry = {
  wanted: Wanted;
  package?: ExtensionPackage;
  dir?: string;
  build?: string;
  translations?: ExtensionInfo["translations"];
} & (
  | { state: "starting" | "disabled" | "waiting" }
  | { state: "failed" | "unsupported"; error: string }
  | { state: "running"; running: Running; page?: Promise<string> }
);

/** The first start after an installation is slow, because the system checks every new program. */
const LONGEST_START = 30_000;

const NOTHING: Contributions = { sources: [], types: [], processors: [] };

/** What the user agreed to on this device. A new version may declare less, but not more. */
interface Approval {
  origin: string;
  permissions: string[];
}
export type NotRunning = "starting" | "off" | "waiting" | "unsupported" | "failed" | "missing";

const OFF = "extensionsOff";
const APPROVED = "approvedExtensions";

export interface ManagerOptions {
  store: Store;
  /** Whether extensions that another device installed need approval here. */
  asks?: () => boolean;
  dir: string;
  host: (extension: string) => HostApi;
  onChange: () => void;
  builtinDir?: string;
  env?: () => NodeJS.ProcessEnv;
}

/** Installs extensions, keeps their processes running and follows changes made on other devices. */
export class ExtensionManager {
  readonly #options: ManagerOptions;
  readonly #installer: Installer;
  readonly #settings: Settings<Row>;
  readonly #entries = new Map<string, Entry>();
  readonly #plans = new Map<
    string,
    { spec: Spec; staged: Staged | null; package: ExtensionPackage }
  >();
  #work: Promise<void> = Promise.resolve();
  readonly #first = Promise.withResolvers<void>();
  #stopped = false;

  constructor(options: ManagerOptions) {
    this.#options = options;
    this.#installer = new Installer(options.dir, options.env?.());
    this.#settings = new Settings(options.store, "extension", rowSchema);
  }

  // State

  list(): ExtensionInfo[] {
    return [...this.#entries.values()].map((entry): ExtensionInfo => {
      const { wanted, state } = entry;
      const manifest = entry.package?.manifest;
      return {
        id: wanted.id,
        name: entry.package?.name ?? wanted.id,
        title: manifest?.title ?? wanted.id,
        description: manifest?.description ?? "",
        version: entry.package?.version ?? "",
        source: wanted.source,
        origin: wanted.origin,
        enabled: wanted.enabled,
        offHere: wanted.offHere,
        state,
        error: state === "failed" || state === "unsupported" ? entry.error : null,
        owns: manifest?.owns ?? [],
        permissions: manifest?.permissions ?? {},
        added: state === "waiting" ? this.#unapproved(entry) : [],
        hasUi: state === "running" && manifest?.ui !== undefined,
        translations: entry.translations ?? {},
        processorsOn: wanted.processorsOn,
        hasProcessors: state === "running" && entry.running.contributions.processors.length > 0,
        build: entry.build ?? "",
      };
    });
  }

  running(): Running[] {
    return [...this.#entries.values()].flatMap((e) => (e.state === "running" ? [e.running] : []));
  }

  get(id: string): Running | undefined {
    const entry = this.#entries.get(id);
    return entry?.state === "running" ? entry.running : undefined;
  }

  /** Whether processors of this extension run on this device. */
  processesHere(id: string): boolean {
    return this.#entries.get(id)?.wanted.processors ?? false;
  }

  /** Compiled once for each start, however often a window asks while the device is busy. */
  async ui(id: string): Promise<string> {
    const entry = this.#entries.get(id);
    const ui = entry?.package?.manifest.ui;
    if (entry?.state !== "running" || !ui || !entry.dir) throw new Error(`"${id}" has no page`);
    entry.page ??= buildUi(entry.dir, ui);
    try {
      return await entry.page;
    } catch (error) {
      entry.page = undefined;
      throw error;
    }
  }

  ownsSetting(path: string): boolean {
    return this.#settings.owns(path);
  }

  // Installing

  async inspect(source: string): Promise<InstallPlan> {
    const spec = parseSpec(source);
    if (spec.type === "builtin") throw new Error("Built-in extensions are already installed");
    const staged = spec.type === "file" ? null : await this.#installer.stage(spec);
    const found = staged?.package ?? readPackage((spec as Spec & { type: "file" }).path);
    const token = randomId(12);
    const { id, name, manifest } = found;
    try {
      checkPlatform(found);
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
      // Compile before replacing a version that works.
      const { manifest } = found;
      const outfile = join(staged.dir, "check.mjs");
      if (manifest.backend) await buildBackend(staged.packageDir, manifest.backend, outfile);
      if (manifest.ui) await buildUi(staged.packageDir, manifest.ui);
      fs.rmSync(outfile, { force: true });
      const { lockfile, ...lock } = staged.lock;
      const dir = this.#installer.activate(staged);
      this.#rememberDir(id, lock, dir);
      this.#approve(id, { origin: originOf(spec), permissions: permissionsOf(manifest) });
      const file = lockfile && `lock-${sha256(lockfile).slice(0, 12)}.json`;
      this.#settings.set(
        id,
        {
          enabled: true,
          installed: { spec: formatSpec(spec), ...lock, ...(file && { lockfile: file }) },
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
    if (!current) throw new Error("Only extensions from npm or Git can be updated");
    const plan = await this.inspect(current.spec);
    const lock = this.#plans.get(plan.token)?.staged?.lock;
    if (lock?.integrity === current.integrity && lock?.commit === current.commit) {
      this.cancel(plan.token);
      return null;
    }
    return plan;
  }

  /** With `here`, only on this device. Otherwise on all of them, and turning on includes this one. */
  async setEnabled(id: string, enabled: boolean, here = false): Promise<void> {
    const entry = this.#entries.get(id);
    if (!entry) throw new Error(`No extension "${id}"`);
    if (entry.wanted.origin === "local") throw new Error("Remove a local extension instead");
    if (here && enabled && !entry.wanted.enabled) {
      throw new Error("It is off on all devices. Turn it on for all of them");
    }
    if (here || enabled) this.#setOff(id, !enabled);
    if (!here && enabled !== entry.wanted.enabled) this.#change(id, { enabled });
    await this.reconcile();
  }

  /** Lets an extension run here that another device installed or updated. */
  async approve(id: string): Promise<ExtensionInfo> {
    const entry = this.#entries.get(id);
    if (entry?.state !== "waiting" || !entry.package) {
      throw new Error(`"${id}" does not wait for approval`);
    }
    this.#approve(id, approvalOf(entry.wanted, entry.package));
    return this.reload(id);
  }

  /** Looks again at those that wait, after the user changed whether they have to. */
  async recheck(): Promise<void> {
    for (const entry of this.#entries.values()) {
      if (entry.state === "waiting") entry.wanted.key = "";
    }
    await this.reconcile();
  }

  /** Why an extension does not run here, or null when it does. */
  whyNot(id: string): NotRunning | null {
    const state = this.#entries.get(id)?.state;
    if (state === "running") return null;
    return state === "disabled" ? "off" : (state ?? "missing");
  }

  /** The same as a sentence. */
  explain(id: string): string {
    const reason = this.whyNot(id);
    const error = this.list().find((e) => e.id === id)?.error;
    return error ?? (reason && reason !== "starting" ? TROUBLES[reason] : "It is starting");
  }

  /** Nobody does the background work of a removed device until the user chooses another one. */
  release(device: string): void {
    for (const [id, { processorsOn }] of this.#settings.all()) {
      if (processorsOn === device) this.#change(id, { processorsOn: NOBODY });
    }
  }

  #kv<T>(name: string, fallback: T): T {
    return this.#options.store.db.kv<T>(name) ?? fallback;
  }

  #setOff(id: string, off: boolean): void {
    const others = this.#kv<string[]>(OFF, []).filter((x) => x !== id);
    this.#options.store.db.setKv(OFF, off ? [...others, id] : others);
  }

  #approve(id: string, approval: Approval): void {
    const all = this.#kv<Record<string, Approval>>(APPROVED, {});
    if (isDeepStrictEqual(all[id], approval)) return;
    this.#options.store.db.setKv(APPROVED, { ...all, [id]: approval });
  }

  /** What is new since the user agreed, or everything when it comes from somewhere else. */
  #unapproved({ wanted, package: found }: Entry): string[] {
    if (!found) return [];
    const { origin, permissions } = approvalOf(wanted, found);
    const known = this.#kv<Record<string, Approval>>(APPROVED, {})[wanted.id];
    if (known?.origin !== origin) return permissions;
    return permissions.filter((p) => !known.permissions.includes(p));
  }

  #needsApproval(entry: Entry): boolean {
    const { wanted } = entry;
    if (wanted.origin !== "installed" || !this.#options.asks?.()) return false;
    const known = this.#kv<Record<string, Approval>>(APPROVED, {})[wanted.id];
    return (
      known?.origin !== originOf(parseSpec(wanted.source)) || this.#unapproved(entry).length > 0
    );
  }

  async processHere(id: string): Promise<void> {
    if (!this.#settings.get(id)?.installed) throw new Error(`"${id}" already runs on each device`);
    if (this.whyNot(id)) throw new Error(`It cannot work here: ${this.explain(id)}`);
    this.#change(id, { processorsOn: this.#options.store.device.id });
    await this.reconcile();
  }

  #change(id: string, change: Partial<Row>): void {
    const row = this.#settings.get(id) ?? { enabled: true };
    const name = row.installed?.lockfile;
    const lockfile = name && this.#settings.file(id, name);
    this.#settings.set(id, { ...row, ...change }, lockfile ? { [name]: lockfile } : {});
  }

  /** Resources written by the extension stay. */
  async remove(id: string): Promise<void> {
    const origin = this.#entries.get(id)?.wanted.origin;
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
    if (!entry) throw new Error(`No extension "${id}"`);
    entry.wanted.key = "";
    await this.reconcile();
    return this.#info(id);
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

  // Running

  #wanted(): Map<string, Wanted> {
    const wanted = new Map<string, Wanted>();
    const { store } = this.#options;
    const builtinDir = this.#options.builtinDir ?? BUILTIN_DIR;
    const rows = this.#settings.all();
    const add = (w: Wanted) => wanted.set(w.id, w);
    const off = new Set(this.#kv<string[]>(OFF, []));
    for (const name of fs.existsSync(builtinDir) ? fs.readdirSync(builtinDir).sort() : []) {
      const dir = join(builtinDir, name);
      if (!fs.existsSync(join(dir, "package.json"))) continue;
      const { id, version } = readPackage(dir);
      const enabled = rows.get(id)?.enabled ?? true;
      add({
        id,
        origin: "builtin",
        source: `builtin:${name}`,
        enabled,
        offHere: off.has(id),
        processors: true,
        processorsOn: null,
        key: `${version}|${enabled && !off.has(id)}`,
        locate: () => Promise.resolve(dir),
      });
    }
    for (const [id, row] of rows) {
      const { installed, enabled, processorsOn = null } = row;
      if (!installed) continue;
      add({
        id,
        origin: "installed",
        source: installed.spec,
        enabled,
        offHere: off.has(id),
        processors: processorsOn === store.device.id,
        processorsOn,
        key: `${lockKey(installed)}|${enabled && !off.has(id)}`,
        locate: () => this.#download(id, installed),
      });
    }
    for (const [id, dir] of Object.entries(this.#local())) {
      add({
        id,
        origin: "local",
        source: `file:${dir}`,
        enabled: true,
        offHere: false,
        processors: true,
        processorsOn: null,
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

  /** Makes the running extensions match the settings. Calls run one after another. */
  reconcile(): Promise<void> {
    this.#work = this.#work
      .then(() => this.#reconcile())
      .catch(() => {})
      .then(() => this.#first.resolve());
    return this.#work;
  }

  /** Sowuu answers before its extensions run. Whoever misses one waits here before giving up. */
  started(): Promise<void> {
    const limit = new Promise<void>((resolve) => setTimeout(resolve, LONGEST_START).unref());
    return Promise.race([this.#first.promise, limit]);
  }

  async #reconcile(): Promise<void> {
    if (this.#stopped) return;
    const wanted = this.#wanted();
    for (const [id, entry] of this.#entries) {
      if (wanted.get(id)?.key === entry.wanted.key) continue;
      this.#entries.delete(id);
      if (entry.state === "running") await entry.running.process?.stop();
    }
    const starting: Promise<void>[] = [];
    for (const [id, want] of wanted) {
      const entry = this.#entries.get(id);
      if (entry) {
        entry.wanted = want;
        if (entry.state !== "failed") continue;
      }
      starting.push(this.#start(want));
    }
    this.#options.onChange();
    await Promise.all(starting);
    this.#options.onChange();
  }

  async #start(wanted: Wanted): Promise<void> {
    const { id } = wanted;
    this.#entries.set(id, { wanted, state: "starting" });
    let entry: Entry = { wanted, state: "starting" };
    try {
      const dir = await wanted.locate();
      const found = readPackage(dir);
      const translations = readTranslations(dir, found.manifest);
      entry = { ...entry, package: found, dir, translations };
      if (!wanted.enabled || wanted.offHere) {
        this.#entries.set(id, { ...entry, state: "disabled" });
        return;
      }
      checkPlatform(found);
      if (this.#needsApproval(entry)) {
        this.#entries.set(id, { ...entry, state: "waiting" });
        return;
      }
      if (wanted.origin === "installed") this.#approve(id, approvalOf(wanted, found));
      await this.#claim(entry, found.manifest);
      // Others were compiled when they were installed. This one changes while its author works on it.
      const { ui } = found.manifest;
      if (wanted.origin === "local" && ui) await buildUi(dir, ui);
      const running = await this.#launch(found, dir);
      if (this.#entries.get(id) !== entry) {
        await running.process?.stop();
        return;
      }
      const build = sha256(`${wanted.key}|${Date.now()}`).slice(0, 12);
      this.#entries.set(id, { ...entry, state: "running", running, build });
      const started = Date.now();
      void running.process?.exited.then(() => this.#onExit(id, running, started));
      if (wanted.origin === "installed") this.#installer.clean(id, dir);
    } catch (error) {
      if (this.#entries.get(id)?.state !== "starting") return;
      if (!wanted.enabled || wanted.offHere) {
        // Whoever cannot download it here has turned it off for that reason.
        this.#entries.set(id, { ...entry, state: "disabled" });
        return;
      }
      const state = error instanceof UnsupportedError ? "unsupported" : "failed";
      this.#entries.set(id, { ...entry, state, error: (error as Error).message });
    }
  }

  /**
   * Two devices can have installed extensions that write to the same place, and then they meet. Every
   * device has to let the same one run, whichever is ready first.
   */
  async #claim(entry: Entry, manifest: ExtensionManifest): Promise<void> {
    const { id } = entry.wanted;
    const rank = ({ wanted }: Entry) =>
      `${["builtin", "local", "installed"].indexOf(wanted.origin)} ${wanted.id}`;
    const clashes = this.#clashes(id, manifest);
    const stronger = clashes.find(([other]) => rank(other) < rank(entry));
    if (stronger) throw taken(stronger[1], stronger[0]);
    // From here on what it owns is taken, also for those that start at the same time.
    this.#entries.set(id, entry);
    for (const [other, place] of clashes) {
      const error = taken(place, entry).message;
      this.#entries.set(other.wanted.id, { ...other, state: "failed", error });
    }
    await Promise.all(
      clashes.map(async ([other]) => {
        if (other.state === "running") await other.running.process?.stop();
      }),
    );
  }

  async #launch(found: ExtensionPackage, dir: string): Promise<Running> {
    const { id, manifest } = found;
    if (!manifest.backend) return { id, package: found, process: null, contributions: NOTHING };
    const bundle = join(this.#options.dir, "build", `${id}-${VERSION}-${randomId(6)}.mjs`);
    await buildBackend(dir, manifest.backend, bundle);
    const process = new ExtensionProcess(this.#options.host(id));
    try {
      const contributions = await process.start({ bundle, device: this.#options.store.device });
      const prefixes = [
        ...contributions.sources.map((s) => s.writes),
        ...contributions.types.map((t) => t.id),
      ];
      const foreign = prefixes.find((p) => !manifest.owns.some((o) => isWithin(p, o)));
      if (foreign) throw new Error(`It writes "${foreign}" without listing it in "owns"`);
      return { id, package: found, process, contributions };
    } catch (error) {
      await process.stop();
      throw error;
    } finally {
      fs.rmSync(bundle, { force: true });
    }
  }

  #onExit(id: string, running: Running, started: number): void {
    const entry = this.#entries.get(id);
    if (this.#stopped || entry?.state !== "running" || entry.running !== running) return;
    const { wanted, dir, translations } = entry;
    const failed = {
      wanted,
      dir,
      translations,
      package: running.package,
      state: "failed" as const,
    };
    this.#entries.set(id, { ...failed, error: "It stopped unexpectedly. See the log." });
    this.#options.onChange();
    // Once is bad luck. Stopping again right away is a bug that a restart does not fix.
    if (Date.now() - started > 60_000) void this.reconcile();
  }

  /** IDs come from package names, so a stranger's package could pass for an update. */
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
    if (clash) throw taken(clash[1], clash[0]);
  }

  /** Active extensions that write to the same places, with the first such place. */
  #clashes(id: string, manifest: ExtensionManifest): [Entry, string][] {
    return [...this.#entries.values()].flatMap((entry): [Entry, string][] => {
      const { wanted, state, package: other } = entry;
      if (wanted.id === id || !other || (state !== "running" && state !== "starting")) return [];
      const place = manifest.owns.find((mine) =>
        other.manifest.owns.some((theirs) => isWithin(mine, theirs) || isWithin(theirs, mine)),
      );
      return place ? [[entry, place]] : [];
    });
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    for (const token of this.#plans.keys()) this.cancel(token);
    await this.#work;
    await Promise.all(this.running().flatMap((r) => (r.process ? [r.process.stop()] : [])));
  }
}

function taken(
  place: string,
  { package: owner }: { package?: Pick<ExtensionPackage, "manifest"> },
) {
  return new Error(`"${place}" already belongs to ${owner?.manifest.title}`);
}

function permissionsOf(manifest?: ExtensionManifest): string[] {
  return Object.entries(manifest?.permissions ?? {}).flatMap(([kind, values]) =>
    (values ?? []).map((value) => `${kind}: ${value}`),
  );
}

function approvalOf({ source }: Wanted, { manifest }: ExtensionPackage): Approval {
  return { origin: originOf(parseSpec(source)), permissions: permissionsOf(manifest) };
}

function lockKey({ version, integrity, commit }: Pick<Lock, "version" | "integrity" | "commit">) {
  return `${version}|${integrity ?? ""}|${commit ?? ""}`;
}
