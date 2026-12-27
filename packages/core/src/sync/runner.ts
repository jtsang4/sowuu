import type { SpaceSync, SyncStatus } from "./space.ts";

export interface SpaceStatus extends SyncStatus {
  name: string;
  server: string;
  state: "syncing" | "idle" | "offline";
  /** Why the last attempt failed. */
  error: string | null;
  lastSync: number | null;
}

const POLL = 5 * 60_000;
const MAX_WAIT = 60_000;

/** Decides when to sync: at start, when something changes on either side, and now and then. */
export class SyncRunner {
  readonly space: SpaceSync;
  readonly #abort = new AbortController();
  readonly #onStatus: () => void;
  #state: SpaceStatus["state"] = "idle";
  #error: string | null = null;
  #lastSync: number | null = null;
  #timer: NodeJS.Timeout | undefined;
  /** When the timer fires, on the clock of `performance`. */
  #due = Infinity;
  #running: Promise<void> | undefined;
  #again = false;
  #failures = 0;

  constructor(space: SpaceSync, onStatus: () => void) {
    this.space = space;
    this.#onStatus = onStatus;
  }

  start(): void {
    this.kick(0);
    void this.#listen();
  }

  async stop(): Promise<void> {
    this.#abort.abort();
    clearTimeout(this.#timer);
    await this.#running?.catch(() => {});
  }

  get busy(): boolean {
    return this.#running !== undefined;
  }

  status(): SpaceStatus {
    const { name, server } = this.space.membership;
    return {
      name,
      server,
      state: this.#state,
      error: this.#error,
      lastSync: this.#lastSync,
      ...this.space.status(),
    };
  }

  /** Syncs soon. Calls in quick succession lead to one sync. */
  kick(delay = 300): void {
    if (this.#abort.signal.aborted) return;
    clearTimeout(this.#timer);
    this.#due = performance.now() + delay;
    this.#timer = setTimeout(() => {
      this.#due = Infinity;
      void this.now().catch(() => {});
    }, delay);
  }

  /** Syncs again after a while, unless news that arrived during the last sync wants it sooner. */
  #later(delay: number): void {
    if (performance.now() + delay < this.#due) this.kick(delay);
  }

  /** Syncs now, or right after the sync in progress. Rejects when it fails. */
  now(): Promise<void> {
    if (this.#running) {
      this.#again = true;
      return this.#running;
    }
    this.#running = this.#run().finally(() => {
      this.#running = undefined;
    });
    return this.#running;
  }

  /** Runs work that must not overlap with a sync. */
  async exclusively<T>(work: () => Promise<T>): Promise<T> {
    while (this.#running) await this.#running.catch(() => {});
    const result = work();
    this.#running = result
      .then(
        () => {},
        () => {},
      )
      .finally(() => {
        this.#running = undefined;
        this.kick();
      });
    return result;
  }

  async #run(): Promise<void> {
    this.#set("syncing", this.#error);
    try {
      do {
        this.#again = false;
        await this.space.sync();
      } while (this.#again && !this.#abort.signal.aborted);
      this.#failures = 0;
      this.#lastSync = Date.now();
      this.#set("idle", null);
      this.#later(POLL);
    } catch (error) {
      this.#set("offline", describe(error));
      this.#later(Math.min(MAX_WAIT, 2000 * 2 ** this.#failures++));
      throw error;
    }
  }

  #set(state: SpaceStatus["state"], error: string | null): void {
    if (this.#abort.signal.aborted) return;
    this.#state = state;
    this.#error = error;
    this.#onStatus();
  }

  async #listen(): Promise<void> {
    const { signal } = this.#abort;
    for (let failures = 0; !signal.aborted;) {
      const connected = Date.now();
      try {
        await this.space.listen(() => this.kick(50), signal);
      } catch {
        // `now` reports the reason. Here it only matters that events may have been missed.
      }
      if (signal.aborted) return;
      failures = Date.now() - connected > 60_000 ? 0 : failures + 1;
      const wait = Math.min(MAX_WAIT, 1000 * 2 ** failures) * (0.5 + Math.random() / 2);
      await new Promise((resolve) => setTimeout(resolve, wait).unref());
    }
  }
}

export function describe(error: unknown): string {
  const { message, cause } = error as Error & { cause?: { code?: string; message?: string } };
  // Node's fetch hides the useful part, such as ECONNREFUSED, in the cause.
  return cause?.code ?? (cause?.message ? `${message}: ${cause.message}` : message);
}
