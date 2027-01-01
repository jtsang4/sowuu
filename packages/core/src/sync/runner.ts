import { isDiskFull, PROBLEMS } from "../messages.ts";
import type { SpaceSync, SyncStatus } from "./space.ts";

export interface SpaceStatus extends SyncStatus {
  name: string;
  server: string;
  state: "syncing" | "idle" | "offline";
  /** Why the last attempt failed. */
  error: string | null;
  lastSync: number | null;
  /** Another device belongs to this space. */
  hasOthers?: boolean;
}

const POLL = 5 * 60_000;
const MAX_WAIT = 60_000;
/** Changes that never pause are sent at least this often. */
const MAX_DELAY = 3000;

/** Decides when to sync: at start, when something changes on either side, and now and then. */
export class SyncRunner {
  readonly space: SpaceSync;
  readonly #abort = new AbortController();
  readonly #onStatus: (state: SpaceStatus["state"]) => void;
  #state: SpaceStatus["state"] = "idle";
  #error: string | null = null;
  #lastSync: number | null = null;
  #timer: NodeJS.Timeout | undefined;
  /** When the timer fires, on the clock of `performance`. */
  #due = Infinity;
  /** The first of the calls that the timer is for. */
  #kicked = Infinity;
  #running: Promise<void> | undefined;
  #again = false;
  #failures = 0;
  /** Ends the wait before the next attempt to listen for news. */
  #listenNow = () => {};

  constructor(space: SpaceSync, onStatus: (state: SpaceStatus["state"]) => void) {
    this.space = space;
    this.#onStatus = onStatus;
    this.#lastSync = space.lastSync?.() ?? null;
  }

  start(): void {
    this.kick(0);
    void this.#listen();
  }

  async stop(): Promise<void> {
    this.#abort.abort();
    clearTimeout(this.#timer);
    this.#listenNow();
    await this.#running?.catch(() => {});
  }

  get busy(): boolean {
    return this.#running !== undefined;
  }

  status(): SpaceStatus {
    return { ...this.connection(), ...this.space.status() };
  }

  /** The part that cannot be read from the store. */
  connection() {
    const { name, server } = this.space.membership;
    return {
      name,
      server,
      state: this.#state,
      error: this.#error,
      lastSync: this.#lastSync,
    };
  }

  /**
   * Syncs soon. Calls in quick succession lead to one sync, which waits for a pause, but not for long:
   * a program may write all the time.
   */
  kick(delay = 300): void {
    const now = performance.now();
    this.#kicked = Math.min(this.#kicked, now);
    this.#schedule(Math.min(now + delay, this.#kicked + MAX_DELAY));
  }

  #schedule(due: number): void {
    if (this.#abort.signal.aborted) return;
    clearTimeout(this.#timer);
    this.#due = due;
    this.#timer = setTimeout(
      () => {
        this.#due = Infinity;
        this.#kicked = Infinity;
        void this.now().catch(() => {});
      },
      Math.max(0, due - performance.now()),
    );
  }

  /** Syncs again after a while, unless news that arrived during the last sync wants it sooner. */
  #later(delay: number): void {
    const due = performance.now() + delay;
    if (due < this.#due) this.#schedule(due);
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
      this.#listenNow();
      this.#failures = 0;
      this.#lastSync = Date.now();
      this.space.noteSynced?.(this.#lastSync);
      this.#set("idle", null);
      this.#later(POLL);
    } catch (error) {
      const message = describe(error);
      this.#set("offline", message);
      this.#later(Math.min(MAX_WAIT, 2000 * 2 ** this.#failures++));
      throw new Error(message, { cause: error });
    }
  }

  #set(state: SpaceStatus["state"], error: string | null): void {
    if (this.#abort.signal.aborted) return;
    this.#state = state;
    this.#error = error;
    this.#onStatus(state);
  }

  async #listen(): Promise<void> {
    const { signal } = this.#abort;
    for (let wait = 1000; !signal.aborted;) {
      const began = performance.now();
      let failed = false;
      try {
        await this.space.listen(() => this.kick(50), signal);
      } catch {
        // `now` reports the reason. Here it only matters that events may have been missed.
        failed = true;
      }
      if (signal.aborted) return;
      if (failed && this.#state === "idle") this.kick(0);
      // A connection that lasted longer than the wait for it was a good one, which only broke.
      wait = performance.now() - began > wait ? 2000 : Math.min(MAX_WAIT, 2 * wait);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(
          () => {
            this.#listenNow = () => {};
            resolve();
          },
          wait * (0.5 + Math.random() / 2),
        );
        timer.unref();
        this.#listenNow = () => {
          // A 200 stream that closes at once kicks a sync via onChange; keep backing off unless listening failed.
          if (!signal.aborted && !failed) return;
          clearTimeout(timer);
          this.#listenNow = () => {};
          wait = 1000;
          resolve();
        };
      });
    }
  }
}

export function describe(error: unknown): string {
  if (isDiskFull(error)) return PROBLEMS.full;
  const { name, message, cause } = error as Error & { cause?: { code?: string; message?: string } };
  const code = cause?.code ?? (error as { code?: string }).code;
  if (/TIMEOUT|ETIMEDOUT/i.test(code ?? "") || name === "TimeoutError" || name === "AbortError")
    return "The server did not answer in time";
  if (code === "UND_ERR_SOCKET" || code === "ECONNRESET" || code === "EPIPE")
    return "The connection closed unexpectedly";
  if (
    /^(E(?:CONN|HOST|NET|PIPE|NOTFOUND|AI_)|UND_ERR_)/.test(code ?? "") ||
    /^fetch failed\b/i.test(cause?.message ?? message)
  )
    return /^fetch failed\b/i.test(message) ? "Could not reach the server" : message;
  return cause?.message ? `${message}: ${cause.message}` : message;
}
