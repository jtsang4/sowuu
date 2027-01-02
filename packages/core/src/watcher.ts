import * as fs from "node:fs";
import { join } from "node:path";
import { fold, SKILLS } from "./names.ts";
import type { Store } from "./store.ts";

const QUIET = 300;
const LONGEST_WAIT = 3000;
const FULL_SCAN = 5 * 60_000;
const FIRST_RETRY = 1000;
/** On macOS, changes made right after the start of watching can cause no event. */
const SETTLING = 3000;
const PROBE_WAIT = 10_000;
const MAX_SILENT_RESTARTS = 2;

export type WatcherOptions = {
  watch?: typeof fs.watch;
  fullScan?: number;
  probeWait?: number;
  retryDelay?: number;
};

/**
 * Looks at the context directory when something in it changes. Events only say where to look, and a
 * regular full scan finds what they missed.
 */
export class Watcher {
  readonly #store: Store;
  readonly #onSkills: () => void;
  readonly #watchFn: typeof fs.watch;
  readonly #fullScan: number;
  readonly #probeWait: number;
  readonly #firstRetry: number;
  #watcher: fs.FSWatcher | undefined;
  #touched = new Set<string>();
  readonly #stop = new AbortController();
  #full = false;
  #first = 0;
  #heard = false;
  #silent = false;
  #silentRestarts = 0;
  #timer: NodeJS.Timeout | undefined;
  #interval: NodeJS.Timeout | undefined;
  #retry: NodeJS.Timeout | undefined;
  #retryDelay = FIRST_RETRY;
  #settling: NodeJS.Timeout | undefined;
  #probe: NodeJS.Timeout | undefined;
  #watchDelay: number;
  #running: Promise<void> = Promise.resolve();

  /** `onSkills` is called when something in the directory of the skills may be different. */
  constructor(store: Store, onSkills: () => void, options: WatcherOptions = {}) {
    this.#store = store;
    this.#onSkills = onSkills;
    this.#watchFn = options.watch ?? fs.watch;
    this.#fullScan = options.fullScan ?? FULL_SCAN;
    this.#probeWait = options.probeWait ?? PROBE_WAIT;
    this.#firstRetry = options.retryDelay ?? FIRST_RETRY;
    this.#watchDelay = this.#firstRetry;
  }

  async start(): Promise<void> {
    this.#full = true;
    this.#running = this.#scan();
    await this.#running;
    if (this.#stop.signal.aborted) return;
    this.#watch();
    this.#interval = setInterval(() => {
      if (!this.#watcher) this.#watch();
      this.#full = true;
      this.#schedule(0);
    }, this.#fullScan);
  }

  async stop(): Promise<void> {
    this.#stop.abort();
    clearInterval(this.#interval);
    for (const timer of [this.#timer, this.#retry, this.#settling, this.#probe])
      clearTimeout(timer);
    this.#watcher?.close();
    this.#watcher = undefined;
    await this.#running;
    clearTimeout(this.#retry);
    clearTimeout(this.#probe);
  }

  #watch(): void {
    clearTimeout(this.#probe);
    try {
      this.#heard = false;
      const watcher = this.#watchFn(this.#store.root, { recursive: true }, (_, file) => {
        if (this.#watcher !== watcher) return;
        this.#heard = true;
        this.#silent = false;
        this.#silentRestarts = 0;
        this.#watchDelay = this.#firstRetry;
        clearTimeout(this.#probe);
        if (file === null) this.#full = true;
        else if (/(^|[\\/])\.[^\\/]*$/.test(file)) return;
        else this.#touched.add(file.replaceAll("\\", "/"));
        this.#schedule(QUIET);
      });
      this.#watcher = watcher;
      watcher.on("error", (error) => this.#drop("File watcher failed; restarting", error, watcher));
      this.#settling = setTimeout(() => {
        this.#full = true;
        this.#schedule(0);
      }, SETTLING);
      if (!this.#silent) {
        this.#probe = setTimeout(
          () => !this.#heard && this.#check(watcher),
          Math.min(200, this.#probeWait),
        );
      }
    } catch (error) {
      // The directory is missing, for example on an unplugged disk. Try again with backoff.
      this.#drop(
        this.#watchDelay === this.#firstRetry ? "Could not watch the context directory" : "",
        error,
      );
    }
  }

  /** Touches `.sowuu` once so a silent watcher reveals itself without periodic writes. */
  #check(watcher = this.#watcher): void {
    if (this.#silent || !watcher || this.#watcher !== watcher || this.#stop.signal.aborted) return;
    try {
      fs.utimesSync(join(this.#store.root, ".sowuu"), new Date(), new Date());
    } catch {
      return;
    }
    this.#heard = false;
    clearTimeout(this.#probe);
    this.#probe = setTimeout(() => {
      if (this.#watcher !== watcher || this.#heard) return;
      if (this.#silentRestarts >= MAX_SILENT_RESTARTS) {
        this.#silent = true;
        console.error("File watcher still receives no events; relying on regular scans");
        return;
      }
      this.#silentRestarts++;
      this.#drop("File watcher received no events; restarting", undefined, watcher);
    }, this.#probeWait);
  }

  #drop(reason: string, error?: unknown, expected = this.#watcher): void {
    if (expected && this.#watcher !== expected) return;
    if (reason) console.error(reason, ...(error ? [error] : []));
    clearTimeout(this.#settling);
    clearTimeout(this.#probe);
    this.#watcher?.close();
    this.#watcher = undefined;
    if (this.#stop.signal.aborted) return;
    this.#probe = setTimeout(() => {
      this.#watch();
      if (!this.#watcher) return;
      this.#full = true;
      this.#schedule(0);
    }, this.#watchDelay);
    this.#watchDelay = Math.min(FULL_SCAN, this.#watchDelay * 2);
  }

  /** Waits for a quiet moment, so that a file being written is not read half way. */
  #schedule(delay: number): void {
    const now = Date.now();
    this.#first ||= now;
    clearTimeout(this.#timer);
    const wait = Math.max(0, Math.min(delay, this.#first + LONGEST_WAIT - now));
    this.#timer = setTimeout(() => {
      this.#running = this.#running.then(() => this.#scan());
    }, wait);
  }

  async #scan(): Promise<void> {
    const [files, full] = [this.#touched, this.#full];
    this.#touched = new Set();
    this.#full = false;
    this.#first = 0;
    let missed = false;
    const onCommit = ({ path }: { path: string }) => {
      const p = fold(path);
      missed ||= ![...files].some((f) => fold(f) === p || fold(f).startsWith(`${p}/`));
    };
    if (full && this.#watcher && this.#heard && !this.#silent)
      this.#store.events.on("commit", onCommit);
    try {
      if (full || [...files].some((file) => fold(file.split("/")[0] as string) === SKILLS)) {
        this.#onSkills();
      }
      if (full || !this.#store.scanFiles(files))
        await this.#store.scan({ signal: this.#stop.signal });
      if (missed) this.#check();
      this.#retryLater();
    } catch (error) {
      console.error("Could not look at the context directory", error);
      this.#full = true;
      this.#retryLater(true);
    } finally {
      this.#store.events.off("commit", onCommit);
    }
  }

  /** Looks again at files that were still being written or could not be written, ever less often. */
  #retryLater(failed = false): void {
    clearTimeout(this.#retry);
    if (!failed && this.#store.unfinished.size === 0) {
      this.#retryDelay = FIRST_RETRY;
      return;
    }
    this.#retry = setTimeout(() => {
      for (const path of this.#store.unfinished) this.#touched.add(path);
      this.#schedule(0);
    }, this.#retryDelay);
    this.#retryDelay = Math.min(FULL_SCAN, this.#retryDelay * 2);
  }
}
