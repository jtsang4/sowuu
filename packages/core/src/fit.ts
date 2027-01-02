/** How much of what somebody wrote fits into an answer. */

export interface Passage {
  text: string;
  /** ISO date with a time. */
  at?: string;
  /** How often it was written there, if more than once. */
  times?: number;
  /** How many characters are left out of its middle. */
  missing?: number;
  /** It names what somebody asked about itself. The others are beside such a passage. */
  isNaming?: true;
}

/** What somebody wrote in one place. */
interface Written {
  passages: Passage[];
}

export interface LeftOut {
  passages: number;
  /** The latest of them, in milliseconds. */
  latest: number;
}

/** So much of a long passage stays. */
const SHORTEST = 160;
const GAP = " … ";

export interface FitOptions<T> {
  /** Higher values are kept before lower ones when trimming to `size`. */
  priority?: (place: T) => number;
  /** Fixed character overhead counted once per distinct place kept in the answer. */
  placeCost?: number;
  /** Fixed character overhead counted per kept passage (such as its timestamp and indent). */
  passageCost?: number;
}

/**
 * First, what was written several times in one place comes once. Then long passages lose their middle, the longest first.
 * If that is not enough, the oldest go. `isWanted`: what somebody asked for by a word goes last.
 */
export function fit<T extends Written>(
  places: T[],
  size: number,
  timeOf: (passage: Passage, place: T) => number,
  isWanted: (text: string) => boolean = () => true,
  { priority = () => 0, placeCost = 0, passageCost = 0 }: FitOptions<T> = {},
): { places: T[]; left: LeftOut | null; shortened: number } {
  const once = places.map((place) => ({ ...place, passages: withoutRepeats(place.passages) }));
  const all = once
    .flatMap((place) => {
      const rank = priority(place);
      return place.passages.map((passage) => ({
        place,
        passage,
        rank,
        time: timeOf(passage, place),
        wanted: isWanted(passage.text),
      }));
    })
    .toSorted((a, b) => b.rank - a.rank || Number(b.wanted) - Number(a.wanted) || b.time - a.time);
  const overhead =
    once.filter((p) => p.passages.length > 0).length * placeCost + all.length * passageCost;
  const limit = limitFor(
    all.map(({ passage }) => passage.text.length),
    Math.max(0, size - overhead),
  );
  const kept = new Map<Passage, Passage>();
  const seenPlaces = new Set<T>();
  let used = 0;
  let shortened = 0;
  let left = null as LeftOut | null;
  for (const { place, passage, time } of all) {
    const short = left ? passage : cut(passage, limit);
    const cost = short.text.length + passageCost + (seenPlaces.has(place) ? 0 : placeCost);
    // Whatever is older than the first one that does not fit goes too, so that the rest has no holes.
    if (left || (used + cost > size && kept.size > 0)) {
      left = {
        passages: (left?.passages ?? 0) + (passage.times ?? 1),
        latest: Math.max(left?.latest ?? 0, time),
      };
      continue;
    }
    used += cost;
    seenPlaces.add(place);
    if (short.missing) shortened++;
    kept.set(passage, short);
  }
  return {
    places: once
      .map((place) => ({
        ...place,
        passages: place.passages.flatMap((passage) => kept.get(passage) ?? []),
      }))
      .filter(({ passages }) => passages.length > 0),
    left,
    shortened,
  };
}

function withoutRepeats(passages: Passage[]): Passage[] {
  const found = new Map<string, Passage>();
  for (const passage of passages) {
    const key = passage.text.replace(/\s+/g, " ");
    const same = found.get(key);
    if (same) same.times = (same.times ?? 1) + 1;
    else found.set(key, { ...passage });
  }
  return [...found.values()];
}

/** The longest that a passage can be so that all of them fit. */
function limitFor(lengths: number[], size: number): number {
  let left = size;
  const sorted = lengths.toSorted((a, b) => a - b);
  for (const [i, length] of sorted.entries()) {
    const share = Math.floor(left / (sorted.length - i));
    if (length > share) return Math.max(share, SHORTEST);
    left -= length;
  }
  return Infinity;
}

/** What somebody wants often stands at the end, so that stays too. */
function cut(passage: Passage, limit: number): Passage {
  const { text } = passage;
  if (text.length <= limit) return passage;
  const kept = limit - GAP.length;
  const end = Math.floor(kept / 3);
  const head = text.slice(0, kept - end).toWellFormed();
  const tail = text.slice(text.length - end).toWellFormed();
  return { ...passage, text: head + GAP + tail, missing: text.length - kept };
}
