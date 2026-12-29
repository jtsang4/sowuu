import * as fs from "node:fs";
import { fold, SKILLS } from "./names.ts";
import type { Store } from "./store.ts";

const QUIET = 300;
const LONGEST_WAIT = 3000;
const FULL_SCAN = 5 * 60_000;
const FIRST_RETRY = 1000;
/** On macOS, changes made right after the start of watching can cause no event. */
const SETTLING = 3000;

/**
 * Looks at the context directory when something in it changes. Events only say where to look, and a
 * regular full scan finds what they missed.
 */
export class Watcher {
  readonly #store: Store;
  readonly #onSkills: () => void;
  #watcher: fs.FSWatcher | undefined;
  #touched = new Set<string>();
  readonly #stop = new AbortController();
  #full = false;
  #first = 0;
  #timer: NodeJS.Timeout | undefined;
  #interval: NodeJS.Timeout | undefined;
  #retry: NodeJS.Timeout | undefined;
  #retryDelay = FIRST_RETRY;
  #settling: NodeJS.Timeout | undefined;
  #running: Promise<void> = Promise.resolve();

  /** `onSkills` is called when something in the directory of the skills may be different. */
  constructor(store: Store, onSkills: () => void) {
    this.#store = store;
    this.#onSkills = onSkills;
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
    }, FULL_SCAN);
  }

  async stop(): Promise<void> {
    this.#stop.abort();
    clearInterval(this.#interval);
    for (const timer of [this.#timer, this.#retry, this.#settling]) clearTimeout(timer);
    this.#watcher?.close();
    this.#watcher = undefined;
    await this.#running;
    clearTimeout(this.#retry);
  }

  #watch(): void {
    try {
      this.#watcher = fs.watch(this.#store.root, { recursive: true }, (_, file) => {
        if (file === null) this.#full = true;
        else if (/(^|[\\/])\.[^\\/]*$/.test(file)) return;
        else this.#touched.add(file.replaceAll("\\", "/"));
        this.#schedule(QUIET);
      });
      this.#watcher.on("error", () => {
        this.#watcher?.close();
        this.#watcher = undefined;
      });
      this.#settling = setTimeout(() => {
        this.#full = true;
        this.#schedule(0);
      }, SETTLING);
    } catch {
      // The directory is missing, for example on an unplugged disk. The regular scan tries again.
      this.#watcher = undefined;
    }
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
    try {
      if (full || [...files].some((file) => fold(file.split("/")[0] as string) === SKILLS)) {
        this.#onSkills();
      }
      if (full || !this.#store.scanFiles(files))
        await this.#store.scan({ signal: this.#stop.signal });
      this.#retryLater();
    } catch (error) {
      console.error("Could not look at the context directory", error);
      this.#full = true;
      this.#retryLater(true);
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
