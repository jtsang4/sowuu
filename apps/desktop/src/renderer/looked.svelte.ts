import type { Attachment } from "svelte/attachments";
import { on } from "svelte/events";
import type { Since } from "./changes.svelte.ts";
import { call } from "./core.svelte.ts";
import { weekAgo } from "./moments.ts";

const KEY = window.sowuu.home ? `looked:${window.sowuu.home}` : "looked";
/** Whoever comes back after this long looks anew. Until then, they still see what was new before. */
const AWAY = 3_600_000;
/** Do not repeat the same mark on every wheel tick. */
const MARK_THROTTLE = 2000;

interface Look {
  /** What the person saw when they looked before this time. Null if they never did. */
  since: Since | null;
  /** When they were here last, and what they saw then. */
  seen: Since | null;
}
type RemoteLook = { time: number | null; seq: number };

/**
 * When the person looked at the Overview last, on this device or another. Only what they do counts,
 * because a window can be open all night with nobody in front of it.
 */
class Looked {
  #look = $state.raw<Look>(read());
  #other = $state.raw<() => RemoteLook | null>(() => null);
  #sentMark: string | undefined;
  #sentAt = 0;

  /** Titles in view that the core has yet to hear about. */
  readonly #visible = new Set<string>();

  /** Reads the latest visit reported by another device. */
  follow(other: () => RemoteLook | null): void {
    this.#other = other;
  }

  /** Null if this is the first time on every device. */
  readonly last = $derived.by<Since | null>(() => {
    const local = this.#look.since;
    const remote = this.#other();
    if (!remote) return local;
    if (!local) {
      return remote.time !== null
        ? { mark: null, time: remote.time, seq: remote.seq }
        : { mark: null, time: weekAgo(), seq: remote.seq, hasTime: false };
    }
    if (remote.seq > (local.seq ?? 0)) {
      return remote.time !== null
        ? { mark: local.mark, time: remote.time, seq: remote.seq }
        : { mark: local.mark, time: local.time, seq: remote.seq, hasTime: false };
    }
    return { mark: local.mark, time: local.time, seq: remote.seq };
  });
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
      const now = Date.now();
      let reportMark: string | undefined;
      if (mark) {
        this.rest();
        const prev = this.#look.seen;
        this.#save({
          ...this.#look,
          seen: { mark, time: now, ...(prev?.mark === mark && prev.seq && { seq: prev.seq }) },
        });
        if (mark !== this.#sentMark || now - this.#sentAt >= MARK_THROTTLE) {
          reportMark = mark;
          this.#sentMark = mark;
          this.#sentAt = now;
        }
      }
      const revisions = [...this.#visible];
      if (revisions.length || reportMark)
        void call("seen", { revisions, ...(reportMark && { mark: reportMark }) })
          .then((result) => {
            for (const revision of revisions) this.#visible.delete(revision);
            const seq = result?.seq;
            if (!reportMark || !seq) return;
            const { since, seen } = this.#look;
            const nextSeen = seen?.mark === reportMark ? { ...seen, seq } : seen;
            const nextSince = since?.mark === reportMark ? { ...since, seq } : since;
            if (nextSeen !== seen || nextSince !== since) {
              this.#save({ since: nextSince, seen: nextSeen });
            }
          })
          .catch(() => {
            if (reportMark && this.#sentMark === reportMark) this.#sentMark = undefined;
          });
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
