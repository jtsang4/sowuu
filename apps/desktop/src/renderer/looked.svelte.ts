import type { Since } from "./changes.svelte.ts";

const KEY = "looked";
/** Whoever comes back after this long looks anew. Until then, they still see what was new before. */
const AWAY = 3_600_000;
const WEEK = 7 * 24 * 3_600_000;

interface Look {
  /** What the person saw when they looked before this time. Null if they never did. */
  since: Since | null;
  /** When they were here last, and what they saw then. */
  seen: Since | null;
}

/**
 * When the person looked at the Overview last, on this device. Only what they do counts, because a window can be open
 * all night with nobody in front of it.
 */
class Looked {
  #look = $state.raw<Look>(read());
  /** Of the newest answer on the screen. */
  #mark: string | null = null;

  /** Null if this is the first time. */
  readonly last = $derived(this.#look.since);
  /** What to compare with. */
  readonly since = $derived<Since>(this.last ?? { mark: null, time: Date.now() - WEEK });

  /** They did something while the Overview was there. */
  here(): void {
    this.rest();
    this.#save({ ...this.#look, seen: { mark: this.#mark, time: Date.now() } });
  }

  /** Nobody was here for a while, so what they saw then is now what they saw last. */
  rest(): void {
    const { since, seen } = this.#look;
    if (!seen || Date.now() - seen.time < AWAY || since?.time === seen.time) return;
    this.#save({ since: seen, seen });
  }

  /** An answer arrived. Somebody who did something a moment ago sees it. */
  shows(mark: string): void {
    this.#mark = mark || null;
    const { seen } = this.#look;
    if (seen && Date.now() - seen.time < 60_000)
      this.#save({ ...this.#look, seen: { ...seen, mark: this.#mark } });
  }

  #save(look: Look): void {
    this.#look = look;
    localStorage.setItem(KEY, JSON.stringify(look));
  }
}

function read(): Look {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved) return JSON.parse(saved) as Look;
  } catch {
    // Nobody can use it, so this is like the first time.
  }
  return { since: null, seen: null };
}

export const looked = new Looked();
