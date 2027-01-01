import type { Since } from "./changes.svelte.ts";
import { weekAgo } from "./moments.ts";

const KEY = "looked";
/** Whoever comes back after this long looks anew. Until then, they still see what was new before. */
const AWAY = 3_600_000;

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

  /** Null if this is the first time. */
  readonly last = $derived(this.#look.since);
  /** What to compare with. */
  readonly since = $derived<Since>(this.last ?? { mark: null, time: weekAgo() });

  /** They did something while the Overview was there. */
  here(mark: string): void {
    this.rest();
    this.#save({ ...this.#look, seen: { mark, time: Date.now() } });
  }

  /** Nobody was here for a while, so what they saw then is now what they saw last. */
  rest(): void {
    const { since, seen } = this.#look;
    if (!seen || (since?.time === seen.time && since.mark === seen.mark)) return;
    const away = Date.now() - seen.time;
    if (away >= 0 && away < AWAY) return;
    this.#save({ since: seen, seen });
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
