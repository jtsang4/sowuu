import { linkKey } from "@sowuu/sdk";
import type { ExtractionMethod, ResourceSummary, Said, Values } from "@sowuu/sdk";
import { fit } from "./fit.ts";
import type { LeftOut, Passage } from "./fit.ts";
import { finderOf, partsOf } from "./links.ts";
import { INDEX, pathOf } from "./names.ts";
import { matchesWord, previews, snippet, textsOf } from "./search.ts";
import type { Filter, Store } from "./store.ts";

/** What somebody has at hand and asks about: a link into the web, an address in the context, or a folder of this device. */
export type Thing =
  | { link: string }
  | { address: string }
  /** All names that a field can have for it. */
  | { folder: string[] };

/** Passages that the user wrote in one resource, in their order. */
export interface Wrote extends ResourceSummary {
  /** Their source cannot tell whether the user or a program wrote them. */
  by?: "unknown";
  passages: Passage[];
}

export interface Naming extends ResourceSummary {
  /** Where it names the thing. Empty if only a field does. */
  snippet: string;
  /** How the excerpt was read, if it is from a file that is no text. */
  method?: ExtractionMethod;
  /** The beginning of its latest file, if that is another one than where it names the thing. */
  latest?: { path: string; text: string };
}

export interface About {
  /** The things themselves, as far as they are in the context, and copies of them. */
  itself: ResourceSummary[];
  wrote: Wrote[];
  /** Passages that did not fit. */
  left: LeftOut | null;
  /** How many passages lost their middle. */
  shortened: number;
  /** What else names all of the things, and how many there are. */
  others: Naming[];
  othersCount: number;
}

export const WORDS_IN_ANSWER = 6000;

/** The thing with everything that means the same: the copy of a page and the link that it comes from. */
function sameAs(store: Store, thing: Thing) {
  const keys = new Set<string>();
  const addresses = new Set<string>();
  if ("folder" in thing) return { keys, addresses, names: thing.folder };
  if ("address" in thing) {
    addresses.add(thing.address);
    const origin = linkOf(store.read(thing.address)?.meta ?? {});
    if (origin) keys.add(origin);
  } else {
    const key = linkKey(thing.link);
    if (!key) throw new Error(`This is no link into the web: ${thing.link}`);
    keys.add(key);
  }
  if (keys.size > 0) {
    for (const { path, summary } of store.containing(wanted({ keys, addresses, names: [] })))
      if (keys.has(linkOf(summary.meta) ?? "")) addresses.add(path);
  }
  return { keys, addresses, names: [] };
}
type Same = ReturnType<typeof sameAs>;

const linkOf = ({ url }: Values) => (typeof url === "string" ? linkKey(url) : null);

const wanted = ({ keys, addresses, names }: Same) => ({
  texts: [...[...keys].flatMap(partsOf), ...addresses],
  addresses: [...addresses],
  values: names,
});

/** All simple values in the fields, also in lists. */
function* valuesIn(value: unknown): Generator<string> {
  if (typeof value === "string") yield value;
  else if (value && typeof value === "object")
    for (const item of Object.values(value)) yield* valuesIn(item);
}

/**
 * Everything that names these things, and nothing further away. What the user wrote is shown where they named the things
 * themselves, or in the folder. Elsewhere somebody else brought them up, so there is only a line.
 */
export function about(
  store: Store,
  things: Thing[],
  { query = "", between, ...filter }: Filter,
  { size = WORDS_IN_ANSWER, limit = 10 }: { size?: number; limit?: number },
): About {
  const all = things.map((thing) => {
    const same = sameAs(store, thing);
    const names = new Set(same.names);
    return {
      same,
      find: finderOf(same.keys, same.addresses),
      isIn: (meta: Values) => names.size > 0 && [...valuesIn(meta)].some((v) => names.has(v)),
    };
  });
  const own = new Set(all.flatMap(({ same }) => [...same.addresses]));
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const isDuring = (time: number | null) =>
    !between || (time !== null && time >= between[0] && time < between[1]);

  const wrote: Wrote[] = [];
  const others: (() => Naming)[] = [];
  const [first, ...rest] = all.map(
    ({ same }) =>
      new Map(store.containing(wanted(same), { ...filter, query }).map((r) => [r.path, r])),
  );
  for (const [path, { kind, summary, time, text }] of first ?? []) {
    if (own.has(path) || !rest.every((found) => found.has(path))) continue;
    const named = all.filter(({ isIn }) => !isIn(summary.meta));
    const fields = [...valuesIn(summary.meta)].join("\n");
    const texts = named.length > 0 ? textsOf(text()) : [];
    const isNamed = named.every(
      ({ find }) => find(fields) >= 0 || texts.some((file) => find(file.text) >= 0),
    );
    if (!isNamed) continue;

    const said = kind === "synced" ? store.saidIn(path) : [];
    const isTheirs =
      named.every(({ find }) => said.some((passage) => find(passage.text) >= 0)) &&
      has(words, said);
    if (said.length > 0 && isTheirs) {
      const then = said.filter(({ at }) => isDuring(at ? Date.parse(at) : summary.updated));
      wrote.push(...byWriter(summary, then).map(withNaming(named.map(({ find }) => find))));
      continue;
    }
    if (!isDuring(time)) continue;
    others.push(() => {
      const place = named.length > 0 ? texts : textsOf(text());
      const where = place.find((file) => named.some(({ find }) => find(file.text) >= 0));
      const at = where && Math.max(...named.map(({ find }) => find(where.text)));
      const [newest] = kind === "authored" ? previews(text()).files : [];
      // Nobody here wrote what stands in a file.
      const latest = newest?.method ? undefined : newest;
      return {
        ...summary,
        snippet: where ? snippet(where.text, at!) : "",
        ...(where?.method && { method: where.method }),
        ...(latest &&
          latest.file !== (where?.file ?? INDEX) && {
            latest: { path: latest.file, text: latest.text },
          }),
      };
    });
  }
  const { places, left, shortened } = fitted(wrote, size, words);
  return {
    itself: [...own].flatMap((path) => store.summary(path) ?? []),
    wrote: places,
    left,
    shortened,
    others: others.slice(0, limit).map((describe) => describe()),
    othersCount: others.length,
  };
}

const withNaming =
  (finds: ((text: string) => number)[]) =>
  (wrote: Wrote): Wrote => ({
    ...wrote,
    passages: wrote.passages.map((passage) =>
      finds.some((find) => find(passage.text) >= 0) ? { ...passage, isNaming: true } : passage,
    ),
  });

/** Whether the user used each of the words somewhere in there. */
export function has(words: string[], said: Said[]): boolean {
  return words.every((word) => said.some(({ text }) => matchesWord(text, word)));
}

/**
 * Adds to what a search found what the user wrote there, where they used all of the words themselves. That has also what
 * does not have the words, because what somebody rules out later rarely names the matter again.
 */
export function withWrote<T extends ResourceSummary>(
  store: Store,
  found: T[],
  query: string,
  size: number,
): (T & { wrote?: (Wrote & { more?: number })[] })[] {
  const words = query.split(/\s+/).filter(Boolean);
  const wrote = found.flatMap((resource) => {
    const said = store.saidIn(pathOf(resource.uri));
    const { uri, dir, type, title, revision, updated, meta } = resource;
    const summary = { uri, dir, type, title, revision, updated, meta };
    return said.length > 0 && has(words, said) ? byWriter(summary, said) : [];
  });
  const places = Map.groupBy(fitted(wrote, size, words).places, ({ uri }) => uri);
  const count = ({ passages }: Wrote) => passages.reduce((sum, { times = 1 }) => sum + times, 0);
  return found.map((resource) => {
    const own = places.get(resource.uri)?.map((place) => {
      const all = wrote.find(({ uri, by }) => uri === place.uri && by === place.by)!;
      const more = count(all) - count(place);
      return { ...place, ...(more > 0 && { more }) };
    });
    return own ? { ...resource, wrote: own } : resource;
  });
}

/** What the user wrote, and apart from it what a program can have written. */
export function byWriter(summary: ResourceSummary, said: Said[]): Wrote[] {
  const of = (wanted: Said["by"]): Wrote[] => {
    const passages = said.flatMap(({ text, at, by }) => (by === wanted ? [{ text, at }] : []));
    return passages.length > 0 ? [{ ...summary, ...(wanted && { by: wanted }), passages }] : [];
  };
  return [...of(undefined), ...of("unknown")];
}

/** The place where the user wrote last comes first, and confirmed user words are never evicted by unknown-origin ones. */
export function fitted(wrote: Wrote[], size: number, words: string[]) {
  const timeOf = ({ at }: Passage, { updated }: Wrote) => (at ? Date.parse(at) : updated);
  const latest = (place: Wrote) => Math.max(...place.passages.map((p) => timeOf(p, place)));
  const sorted = wrote.toSorted((a, b) => latest(b) - latest(a));
  return fit(sorted, size, timeOf, (text) => words.every((word) => matchesWord(text, word)), {
    priority: (place) => (place.by ? 0 : 1),
    placeCost: 80,
    passageCost: 10,
  });
}
