import { Unavailable } from "@sowuu/sdk";
import type { ExtractionResult } from "@sowuu/sdk";
import * as fs from "node:fs";
import { join } from "node:path";
import { isWithin, randomId } from "../names.ts";
import { checkExtraction } from "./answers.ts";
import { buildPart, buildUi } from "./build.ts";
import type { Part } from "./build.ts";
import type { Skill } from "./skills.ts";
import { platformProblem } from "./manifest.ts";
import type { ExtensionPackage } from "./manifest.ts";
import { ExtensionProcess } from "./process.ts";
import type { Contributions, HostApi, Observed, PartInit, WorkerApi } from "./protocol.ts";
import { checkSummary } from "../summary.ts";

/** An author sees what their extension has done as long as they try it. */
const IDLE = process.env.SOWUU_DEV === "1" ? null : 5 * 60_000;
const EXTRACT_IDLE = 60_000;
const EXTRACT_RECYCLE = 10;

export interface ExtensionOptions {
  package: ExtensionPackage;
  /** Where the package is. */
  dir: string;
  skill?: Skill;
  /** For compiled code. */
  buildDir: string;
  device: PartInit["device"];
  host: HostApi;
  /** Milliseconds without a call after which the process ends, or null for never. */
  idle?: number | null;
}

interface Running {
  process: ExtensionProcess;
  loaded: Map<Part, Promise<unknown>>;
  calls: number;
  completed: number;
  idle?: NodeJS.Timeout;
}

/**
 * The code of one extension on this device. Each process starts with the first call, loads only the part
 * that the call needs, and ends when nobody has called for a while.
 */
export class Extension {
  readonly package: ExtensionPackage;
  readonly dir: string;
  readonly skill: Skill | undefined;
  /** What Sowuu answers to its code, wherever that runs. */
  readonly host: HostApi;
  /** What it offers, once that is known. */
  contributions: Contributions = { sources: [], types: [], processors: [], extractors: [] };
  /** Another one after each reload, so that whoever used the old code knows. */
  readonly build = randomId(12);
  readonly #options: ExtensionOptions;
  readonly #bundles = new Map<Part, Promise<string>>();
  #page: Promise<string> | undefined;
  #running: Running | undefined;
  /** Stopping a source must never interrupt an action in the same extension. */
  #automatic: Running | undefined;
  /** Runs extractors with capped memory and no network; recycled periodically. */
  #extractor: Running | undefined;
  #calls = 0;
  #stopped = false;
  /** Until every process that it had is gone. */
  #ended: Promise<unknown> = Promise.resolve();
  readonly #finished = Promise.withResolvers<void>();

  constructor(options: ExtensionOptions) {
    this.#options = options;
    this.package = options.package;
    this.dir = options.dir;
    this.skill = options.skill;
    this.host = options.host;
  }

  /** Finds the mistakes that a compiler can find. */
  async compile(): Promise<void> {
    const { ui } = this.package.manifest;
    await Promise.all([...this.#parts().map((part) => this.#bundle(part)), ui && this.page()]);
  }

  get id(): string {
    return this.package.id;
  }

  get device(): PartInit["device"] {
    return this.#options.device;
  }

  /** Loads everything once to see what it offers. */
  async describe(): Promise<Contributions> {
    const parts = this.#parts();
    if (parts.length === 0) return this.contributions;
    const { owns } = this.package.manifest;
    const problem = platformProblem(this.package);
    let offered: Contributions;
    try {
      offered = await this.#use(async (running) => {
        for (const part of parts) await this.#load(running, part);
        return running.process.call("describe", null);
      });
    } catch (error) {
      if (!problem) throw error;
      throw new Error(`${problem}. Install it on such a device, then it is on all of them`, {
        cause: error,
      });
    }
    const prefixes = [
      ...offered.sources.flatMap((s) => (s.notifies ? [] : [s.writes])),
      ...offered.types.map((t) => t.id),
    ];
    const foreign = prefixes.find((p) => !owns.some((o) => isWithin(p, o)));
    if (foreign) throw new Error(`It writes "${foreign}" without listing it in "owns"`);
    const followed = offered.sources.find((s) => s.authored && s.relation === "followed");
    if (followed) {
      throw new Error(
        `Source "${followed.id}" cannot set "authored" when "relation" is "followed"`,
      );
    }
    for (const { id, summary, setup, params, notifies } of offered.sources) {
      checkSummary(id, summary, params, notifies);
      if (setup !== undefined && !/^.{1,200}$/.test(setup))
        throw new Error(`The setup sentence of source "${id}" must be one short line`);
    }
    for (const { id, extensions } of offered.extractors) {
      if (extensions.length === 0 || extensions.some((ext) => !/^\.[a-z0-9]+$/.test(ext))) {
        throw new Error(
          `Extractor "${id}" must list lowercase extensions with a leading dot, such as ".pdf"`,
        );
      }
    }
    return (this.contributions = offered);
  }

  /** Runs one file through an extractor in an isolated, network-free process. */
  async extract(
    call: { extractor: string; path: string; name: string; size: number },
    options: { timeout?: number; signal?: AbortSignal } = {},
  ): Promise<ExtractionResult> {
    const raw = await this.#use(async (running) => {
      const problem = platformProblem(this.package);
      if (problem) throw new Unavailable(problem);
      await this.#load(running, "collector");
      try {
        return await running.process.call("extract", call, options);
      } catch (error) {
        if (
          error instanceof Error &&
          (error.name === "TimeoutError" || error.name === "AbortError")
        )
          this.#stop(running);
        throw error;
      }
    }, "extractor");
    return checkExtraction(raw);
  }

  call<M extends keyof WorkerApi>(
    part: Part,
    method: M,
    params: Parameters<WorkerApi[M]>[0],
    options: { timeout?: number; signal?: AbortSignal; automatic?: boolean } = {},
  ): Promise<ReturnType<WorkerApi[M]>> {
    return this.with(part, (process) => process.call(method, params, options), options.automatic);
  }

  /**
   * For several calls that belong together. All of them reach the same process, which remembers between
   * them what it found. If it crashes, the rest fails instead of asking a new one that knows nothing.
   */
  with<T>(
    part: Part,
    work: (process: ExtensionProcess) => Promise<T>,
    automatic = false,
  ): Promise<T> {
    return this.#use(
      async (running) => {
        const problem = part === "collector" && platformProblem(this.package);
        if (problem) throw new Unavailable(problem);
        await this.#load(running, part);
        return work(running.process);
      },
      automatic ? "automatic" : "normal",
    );
  }

  /** A source that watches can keep its process for weeks. Others start with the present zone. */
  setZone(name: string): void {
    // One that ends just now needs it no more.
    for (const running of [this.#running, this.#automatic, this.#extractor])
      running?.process.call("zone", name).catch(() => {});
  }

  /** What it has done since its process started. */
  async observed(): Promise<Observed> {
    const all = await Promise.all(
      [this.#running, this.#automatic, this.#extractor].flatMap((r) =>
        r ? [r.process.call("observed", null)] : [],
      ),
    );
    const seen = (key: keyof Observed) => [...new Set(all.flatMap((o) => o[key]))];
    return { hosts: seen("hosts"), secrets: seen("secrets"), actions: seen("actions") };
  }

  /** Compiled once, however often a window asks while the device is busy. */
  async page(): Promise<string> {
    const { ui } = this.package.manifest;
    if (!ui) throw new Error(`"${this.package.id}" has no page`);
    this.#page ??= buildUi(this.dir, ui);
    try {
      return await this.#page;
    } catch (error) {
      this.#page = undefined;
      throw error;
    }
  }

  /**
   * Compiles a script of the skill for one run. Whoever runs it deletes the result. It is always the
   * present code, because its author sees and starts the file itself.
   */
  script(skill: Skill, file: string, write: boolean): Promise<string> {
    const outfile = join(this.#options.buildDir, `${this.id}-${randomId(12)}-script.mjs`);
    return buildPart(skill.dir, "script", file, outfile, write);
  }

  /**
   * Stops it once the calls that run now are done. Its successor gets all others. One of them may be
   * sending an answer, and nobody could tell whether that happened.
   */
  async retire(): Promise<void> {
    this.#stopped = true;
    if (this.#calls > 0) await this.#finished.promise;
    await this.stop();
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    await this.#end();
    for (const bundle of this.#bundles.values()) {
      await bundle.then((file) => fs.rmSync(file, { force: true })).catch(() => {});
    }
  }

  #parts(): Part[] {
    // The collector's actions refer to the types.
    return (["types", "collector"] as const).filter((part) => this.package.manifest[part]);
  }

  async #use<T>(
    work: (running: Running) => Promise<T>,
    mode: "normal" | "automatic" | "extractor" = "normal",
  ): Promise<T> {
    if (this.#stopped) throw new Error("The extension was stopped");
    const running =
      mode === "extractor"
        ? (this.#extractor ??= this.#start("extractor"))
        : mode === "automatic"
          ? (this.#automatic ??= this.#start("automatic"))
          : (this.#running ??= this.#start("normal"));
    clearTimeout(running.idle);
    running.calls++;
    this.#calls++;
    try {
      return await work(running);
    } finally {
      running.completed++;
      const idle = mode === "extractor" ? EXTRACT_IDLE : (this.#options.idle ?? IDLE);
      if (--running.calls === 0) {
        if (mode === "extractor" && running.completed >= EXTRACT_RECYCLE) this.#stop(running);
        else if (idle !== null) running.idle = setTimeout(() => this.#stop(running), idle).unref();
      }
      if (--this.#calls === 0 && this.#stopped) this.#finished.resolve();
    }
  }

  #start(mode: "normal" | "automatic" | "extractor"): Running {
    const process =
      mode === "extractor"
        ? new ExtensionProcess(this.host, this.device.id, { isolated: { memoryMB: 256 } })
        : new ExtensionProcess(this.host, mode === "automatic" ? this.device.id : undefined);
    const running: Running = { process, loaded: new Map(), calls: 0, completed: 0 };
    void process.exited.then(() => this.#forget(running));
    return running;
  }

  /** The next call starts another one. */
  #forget(running: Running): void {
    clearTimeout(running.idle);
    if (this.#running === running) this.#running = undefined;
    if (this.#automatic === running) this.#automatic = undefined;
    if (this.#extractor === running) this.#extractor = undefined;
  }

  #stop(running: Running): void {
    this.#forget(running);
    this.#ended = Promise.all([this.#ended, running.process.stop()]);
  }

  async stopAutomatic(): Promise<void> {
    if (this.#automatic) this.#stop(this.#automatic);
    if (this.#extractor) this.#stop(this.#extractor);
    await this.#ended;
  }

  async #end(): Promise<void> {
    if (this.#running) this.#stop(this.#running);
    await this.stopAutomatic();
  }

  #load(running: Running, part: Part): Promise<unknown> {
    const { process, loaded } = running;
    let loading = loaded.get(part);
    if (!loading) {
      loading = this.#bundle(part).then((bundle) =>
        process.call("load", { part, bundle, device: this.device }, { timeout: 30_000 }),
      );
      loaded.set(part, loading);
      // Whatever was wrong may be gone at the next call, but Node.js loads a file only once.
      loading.catch(() => this.#stop(running));
    }
    return loading;
  }

  /** From the time of the first use, so that a half finished edit does not run by itself. */
  #bundle(part: Part): Promise<string> {
    const { id, manifest } = this.package;
    const entry = manifest[part];
    if (!entry) return Promise.reject(new Error(`The extension has no \`${part}\``));
    let bundle = this.#bundles.get(part);
    if (!bundle) {
      const file = join(this.#options.buildDir, `${id}-${this.build}-${part}.mjs`);
      bundle = buildPart(this.dir, part, entry, file);
      this.#bundles.set(part, bundle);
    }
    return bundle;
  }
}
