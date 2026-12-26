import * as fs from "node:fs";
import type { Store } from "./store.ts";

const QUIET = 300;
const LONGEST_WAIT = 3000;
const FULL_SCAN = 5 * 60_000;

/**
 * Looks at the context directory when something in it changes. Events only say where to look, and a
 * regular full scan finds what they missed.
 */
export class Watcher {
  readonly #store: Store;
  #watcher: fs.FSWatcher | undefined;
  #touched = new Set<string>();
  #full = false;
  #first = 0;
  #timer: NodeJS.Timeout | undefined;
  #interval: NodeJS.Timeout | undefined;
  #running: Promise<void> = Promise.resolve();

  constructor(store: Store) {
    this.#store = store;
  }

  async start(): Promise<void> {
    await this.#store.scan();
    this.#watch();
    this.#interval = setInterval(() => {
      if (!this.#watcher) this.#watch();
      this.#full = true;
      this.#schedule(0);
    }, FULL_SCAN);
  }

  async stop(): Promise<void> {
    clearInterval(this.#interval);
    clearTimeout(this.#timer);
    this.#watcher?.close();
    this.#watcher = undefined;
    await this.#running;
  }

  #watch(): void {
    try {
      this.#watcher = fs.watch(this.#store.root, { recursive: true }, (_, file) => {
        if (file === null) this.#full = true;
        else if (/(^|[\\/])(LIST\.md|\.[^\\/]*)$/.test(file)) return;
        else this.#touched.add(file.replaceAll("\\", "/"));
        this.#schedule(QUIET);
      });
      this.#watcher.on("error", () => {
        this.#watcher?.close();
        this.#watcher = undefined;
      });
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
      if (full || !this.#store.scanFiles(files)) await this.#store.scan();
    } catch {
      // Usually a file that is still being written. Look again later.
      this.#full = true;
      this.#schedule(1000);
    }
  }
}
