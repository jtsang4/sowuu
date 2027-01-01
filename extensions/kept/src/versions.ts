/**
 * The history of a copy. It is only what the files say, so it stays right when two devices add to it:
 *
 * - `original/v/20270103T090000Z-1a2b3c4d.md` is a text and when it was first seen, in UTC. What people
 *   handed in ends with `.handed`, and has only a day if they said from which day it is.
 * - `original/checks.txt` has a line for each check that counts: its time and the text it found.
 */
export const CHECKS = "original/checks.txt";
const FOLDER = "original/v/";
/** How many texts stay. The first, the newest and those that were handed in always do. */
const MOST = 60;
const NEWEST = 30;

export interface Version {
  /** Sorts by time. A day without a time comes before the times of that day. */
  name: string;
  hash: string;
  handed: boolean;
}

export interface Sighting {
  /** ISO time of a check or of handing in, or only the day that a text was given for. */
  at: string;
  hash: string;
  how: "checked" | "handed in on" | "handed in for";
}

const NAME = /^(\d{8})(T\d{6}Z)?-([0-9a-f]{8})(\.handed)?$/;

export const fileOf = (name: string): string => `${FOLDER}${name}.md`;
export const commentsOf = (name: string): string => `${FOLDER}${name}.comments.md`;

export const stampOf = (ms: number): string =>
  `${new Date(ms).toISOString().slice(0, 19).replace(/[-:]/g, "")}Z`;

const isoOf = (day: string, time = ""): string =>
  day.replace(/(....)(..)(..)/, "$1-$2-$3") + time.replace(/T(..)(..)(..)Z/, "T$1:$2:$3Z");

function parse(name: string): Version | null {
  const [, , , hash, handed] = NAME.exec(name) ?? [];
  return hash ? { name, hash, handed: Boolean(handed) } : null;
}

/** When a text was first seen, as an ISO time or only a day. */
export function timeOf({ name }: Version): string {
  const [, day = "", time] = NAME.exec(name)!;
  return isoOf(day, time);
}

/** The oldest first. */
export function versionsIn(paths: Iterable<string>): Version[] {
  return [...new Set(paths)]
    .filter((path) => path.startsWith(FOLDER) && path.endsWith(".md"))
    .flatMap((path) => parse(path.slice(FOLDER.length, -".md".length)) ?? [])
    .sort((a, b) => (a.name < b.name ? -1 : 1));
}

/** Which texts stay. All devices come to the same result, in whatever order they add theirs. */
export function settle(all: Version[]): Version[] {
  const kept = all.filter((v, i) => v.hash !== all[i - 1]?.hash || v.handed !== all[i - 1]?.handed);
  while (kept.length > MOST) {
    const span = (i: number) => momentOf(kept[i + 1]!) - momentOf(kept[i - 1]!);
    let least = 0;
    for (let i = 1; i < kept.length - NEWEST; i++) {
      if (!kept[i]!.handed && (!least || span(i) < span(least))) least = i;
    }
    if (!least) break;
    kept.splice(least, 1);
  }
  return kept;
}

const momentOf = (version: Version): number => Date.parse(timeOf(version));

/** Lines of `checks.txt`, sorted and each only once. */
export const mergeChecks = (...texts: string[]): string =>
  [...new Set(texts.flatMap((text) => text.split("\n")).filter(Boolean))]
    .sort()
    .map((line) => `${line}\n`)
    .join("");

/** Everything that is known about when the page said what, the oldest first. */
export function sightings(checks: string, versions: Version[]): Sighting[] {
  const checked = checks.split("\n").flatMap((line): Sighting[] => {
    const [, day = "", time, hash] = /^(\d{8})(T\d{6}Z) ([0-9a-f]{8})$/.exec(line) ?? [];
    return hash ? [{ at: isoOf(day, time), hash, how: "checked" }] : [];
  });
  const handed = versions
    .filter((v) => v.handed)
    .map((v): Sighting => {
      const at = timeOf(v);
      return { at, hash: v.hash, how: at.includes("T") ? "handed in on" : "handed in for" };
    });
  return [...checked, ...handed].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

/** The day on this device. */
export const dayOf = (at: string): string =>
  at.includes("T") ? new Date(at).toLocaleDateString("sv") : at;

/** What is known about one day: what was seen on it, or else the last before it and the first after it. */
export function around(
  all: Sighting[],
  day: string,
): { on: Sighting[]; before?: Sighting; after?: Sighting } {
  return {
    on: all.filter((s) => dayOf(s.at) === day),
    before: all.findLast((s) => dayOf(s.at) < day),
    after: all.find((s) => dayOf(s.at) > day),
  };
}
