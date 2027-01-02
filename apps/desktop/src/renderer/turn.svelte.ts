import type { OverviewItem } from "@sowuu/core/core";
import { needsPerson } from "@sowuu/core/dates";
import { looked } from "./looked.svelte.ts";

interface Listed {
  items: OverviewItem[];
  /** Also of those that the list leaves out because there are too many. */
  revisions: string[];
}
/** Also while they look at another page. Whoever comes back later begins with what ends first. */
const visit = {
  time: 0,
  /** Empty until the person chooses or touches a card, or moves on after one finishes. */
  open: "",
  /** What was listed last. It says what came after the open one. */
  items: [] as OverviewItem[],
  /** What the person had answered, and needs them again. */
  back: new Set<string>(),
};

/** What they have written and not sent. If its card goes away, the text stays. */
export const unsent = $state({ text: "", uri: "", revision: "", title: "", isBusy: false });

/** Which of the things that wait is open. One is, until it is answered or the person chooses another. */
export class Turn {
  readonly #listed: () => Listed | undefined;
  #choices = $state(0);
  constructor(listed: () => Listed | undefined) {
    this.#listed = listed;
  }

  readonly #now = $derived.by(() => {
    void this.#choices;
    const listed = this.#listed();
    if (!listed) return { items: [], place: -1 };
    if (visit.time !== looked.since.time)
      Object.assign(visit, { time: looked.since.time, open: "", items: [], back: new Set() });
    const in_ = (items: OverviewItem[], uri: string) => items.find((item) => item.uri === uri);
    const firstOf = (items: OverviewItem[]) =>
      // Nobody goes on with it by itself, and its card says how to change that.
      items.find(needsPerson) ?? items.find(({ left }) => left);
    const before = visit.items;
    const chosen = in_(before, visit.open);
    const shownBefore = chosen ?? firstOf(before);
    // More urgent ones can push it out of a long list, and it is still what the person reads.
    const isCut =
      chosen && !in_(listed.items, chosen.uri) && listed.revisions.includes(chosen.revision);
    const items = isCut ? [...listed.items, chosen] : listed.items;
    for (const item of items) {
      const old = in_(before, item.uri);
      if (!needsPerson(item)) visit.back.delete(item.uri);
      else if (old && !needsPerson(old) && !item.left) visit.back.add(item.uri);
    }
    const still = shownBefore && in_(items, shownBefore.uri);
    const movedOn = !!shownBefore && (!still || (needsPerson(shownBefore) && !needsPerson(still)));
    let open = chosen && !movedOn ? still : undefined;
    if (!open) {
      const after = movedOn ? before.slice(before.indexOf(shownBefore) + 1) : [];
      open =
        after.map(({ uri }) => in_(items, uri)).find((item) => item && needsPerson(item)) ??
        firstOf(items);
    }
    const keep = items.length > 0 && (!!chosen || movedOn) ? (open?.uri ?? "") : "";
    Object.assign(visit, { open: keep, items });
    return { items, place: open ? items.indexOf(open) : -1 };
  });

  readonly items = $derived(this.#now.items);
  /** The place of the open one, or -1 if all that is left is being done. */
  readonly place = $derived(this.#now.place);
  readonly open = $derived(this.items[this.place]?.uri);

  choose({ uri }: OverviewItem): void {
    visit.open = uri;
    this.#choices++;
  }

  engage(): void {
    if (!visit.open && this.open) visit.open = this.open;
  }

  readonly isBack = ({ uri }: OverviewItem) => visit.back.has(uri);
}
