import type { Attachment } from "svelte/attachments";
import { on } from "svelte/events";
import type { Since } from "./changes.svelte.ts";
import { call } from "./core.svelte.ts";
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

  /** Titles in view that the core has yet to hear about. */
  readonly #visible = new Set<string>();

  /** Null if this is the first time. */
  readonly last = $derived(this.#look.since);
  /** What to compare with. */
  readonly since = $derived<Since>(this.last ?? { mark: null, time: weekAgo() });

  /** Marks the title of something, so that it counts as seen when somebody is there. */
  title =
    (revision: string): Attachment =>
    (element) => {
      const observer = new IntersectionObserver(([entry]) => {
        if (entry?.isIntersecting) this.#visible.add(revision);
        else this.#visible.delete(revision);
      });
      observer.observe(element);
      return () => {
        observer.disconnect();
        this.#visible.delete(revision);
      };
    };

  /** One interaction remembers the loaded Overview here and its visible titles on every device. */
  watch(mark?: string) {
    const here = () => {
      if (document.hidden || document.querySelector("dialog[open]")) return;
      if (mark) {
        this.rest();
        this.#save({ ...this.#look, seen: { mark, time: Date.now() } });
      }
      const revisions = [...this.#visible];
      if (revisions.length)
        void call("seen", { revisions })
          .then(() => {
            for (const revision of revisions) this.#visible.delete(revision);
          })
          .catch(() => {});
    };
    const events = ["pointerdown", "keydown", "wheel"] as const;
    const off = events.map((event) => on(window, event, here));
    return () => off.forEach((stop) => stop());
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
