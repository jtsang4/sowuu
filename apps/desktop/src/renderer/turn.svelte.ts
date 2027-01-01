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
    const before = visit.items;
    const last = in_(before, visit.open);
    // More urgent ones can push it out of a long list, and it is still what the person reads.
    const isCut = last && !in_(listed.items, last.uri) && listed.revisions.includes(last.revision);
    const items = isCut ? [...listed.items, last] : listed.items;
    for (const item of items) {
      const old = in_(before, item.uri);
      if (!needsPerson(item)) visit.back.delete(item.uri);
      else if (old && !needsPerson(old) && !item.left) visit.back.add(item.uri);
    }
    let open = last && in_(items, last.uri);
    if (!open || (needsPerson(last!) && !needsPerson(open))) {
      const after = last ? before.slice(before.indexOf(last) + 1) : [];
      open =
        after.map(({ uri }) => in_(items, uri)).find((item) => item && needsPerson(item)) ??
        items.find(needsPerson) ??
        // Nobody goes on with it by itself, and its card says how to change that.
        items.find(({ left }) => left);
    }
    Object.assign(visit, { open: open?.uri ?? "", items });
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

  readonly isBack = ({ uri }: OverviewItem) => visit.back.has(uri);
}
