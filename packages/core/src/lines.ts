/** From one line to before another, counted from 0. */
type Range = [from: number, to: number];

/** Lines of the old text that the new one has others for. */
/** A line of Markdown as somebody reads it, without the signs. */
export const plain = (line: string): string =>
  line
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^[\s#>*+-]+|[*_`]/g, "")
    .trim();

const FIELD_LINE = /^(---|[a-z][\w-]*:(\s.*)?|\s*-\s+sowuu:.*)$/;
const PROSE_FILE = /\.(?:md|markdown|txt)$/i;
const TOKENS = /\p{Script=Han}|[\p{L}\p{N}]+/gu;

/** Prose lines from a diff, skipping frontmatter fields in Markdown files. */
export function proseLines(path: string, lines: readonly string[]): string[] {
  if (!PROSE_FILE.test(path)) return [];
  let isField = false;
  return lines.flatMap((line) => {
    isField =
      /\.(?:md|markdown)$/i.test(path) && (FIELD_LINE.test(line) || (isField && /^\s/.test(line)));
    return (!isField && plain(line)) || [];
  });
}

/**
 * Text genuinely lost in a change, ignoring pure additions and punctuation/tiny rewordings.
 * Returns the most significant removed line and total removed line count, or null if nothing meaningful was lost.
 * `now` is the line that stands in its place, unless the change removed more than it wrote.
 */
export function lostText(
  files: readonly {
    path: string;
    added?: number;
    removed?: number;
    places?: readonly { removed: readonly string[]; added: readonly string[] }[];
  }[],
): { text: string; lines: number; now?: string } | null {
  const sum = (numbers: number[]) => numbers.reduce((total, n) => total + n, 0);
  const removed = sum(
    files.map((f) => f.removed ?? sum((f.places ?? []).map((p) => p.removed.length))),
  );
  const added = sum(files.map((f) => f.added ?? sum((f.places ?? []).map((p) => p.added.length))));
  const places = files.flatMap(({ path, places = [] }) =>
    places.map((p) => ({ old: proseLines(path, p.removed), new: proseLines(path, p.added) })),
  );
  const written = places.flatMap((p) => p.new);
  const kept = new Set(written.flatMap((line) => line.toLowerCase().match(TOKENS) ?? []));
  for (const place of places) {
    for (const [i, line] of place.old.entries()) {
      const missing = (line.toLowerCase().match(TOKENS) ?? []).filter((w) => !kept.has(w));
      if (!missing.length) continue;
      const substantive =
        written.length === 0 ||
        removed > added ||
        missing.length >= 3 ||
        missing.join("").length >= 12 ||
        missing.some((w) => /\d/.test(w));
      if (!substantive) continue;
      const now = removed > added ? undefined : place.new[i];
      return { text: line, lines: Math.max(removed, 1), ...(now && { now }) };
    }
  }
  return null;
}

export interface Difference {
  old: Range;
  now: Range;
}

/** Steps for one pair of texts, which take about a tenth of a second. */
const BUDGET = 30_000_000;
/** Differences that the exact way looks for before the texts are cut. What it remembers grows with the square. */
const MAX_DIFFERENCES = 1000;
/** How often texts are cut into smaller ones. */
const MAX_DEPTH = 8;

/**
 * The places where two texts differ. Few differences are found exactly, however long the texts are. Where there are
 * many, lines that are in both only once cut the texts into parts that are compared on their own. Without such a line, or
 * when it takes too long, a part counts as replaced. So a long text of numbers cannot stop everything else.
 */
export function differences(old: string[], now: string[]): Difference[] {
  const numbers = new Map<string, number>();
  const numbered = (lines: string[]) =>
    Int32Array.from(lines, (line) => {
      const number = numbers.get(line) ?? numbers.size;
      numbers.set(line, number);
      return number;
    });
  const a = numbered(old);
  const b = numbered(now);
  /** For each old line, where it is in the new text, or -1. */
  const kept = new Int32Array(a.length).fill(-1);
  let budget = BUDGET;

  const match = ([a0, a1]: Range, [b0, b1]: Range, depth: number): void => {
    while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) kept[a0++] = b0++;
    while (a0 < a1 && b0 < b1 && a[a1 - 1] === b[b1 - 1]) kept[--a1] = --b1;
    if (a0 === a1 || b0 === b1 || matchExactly(a0, a1, b0, b1) || depth === 0) return;
    const fixed = onlyOnce(a, [a0, a1], b, [b0, b1]);
    if (fixed.length === 0) return;
    let [i, j] = [a0, b0];
    for (const [x, y] of fixed) {
      kept[x] = y;
      match([i, x], [j, y], depth - 1);
      [i, j] = [x + 1, y + 1];
    }
    match([i, a1], [j, b1], depth - 1);
  };

  /** The algorithm of Myers: for each number of differences, how far one gets on each diagonal. */
  const matchExactly = (a0: number, a1: number, b0: number, b1: number): boolean => {
    const [n, m] = [a1 - a0, b1 - b0];
    const limit = Math.min(n + m, MAX_DIFFERENCES);
    const middle = limit + 1;
    const far = new Int32Array(2 * limit + 3);
    const earlier: Int32Array[] = [];
    for (let d = 0; d <= limit && budget > 0; d++) {
      earlier.push(far.slice(middle - d - 1, middle + d + 2));
      for (let k = -d; k <= d; k += 2) {
        const isDown = k === -d || (k !== d && far[middle + k - 1]! < far[middle + k + 1]!);
        const start = isDown ? far[middle + k + 1]! : far[middle + k - 1]! + 1;
        let x = start;
        while (x < n && x - k < m && a[a0 + x] === b[b0 + x - k]) x++;
        far[middle + k] = x;
        budget -= x - start + 1;
        if (x < n || x - k < m) continue;
        keep(a0, b0, n, m, earlier);
        return true;
      }
    }
    return false;
  };

  /** Goes back the way that `matchExactly` found. */
  const keep = (a0: number, b0: number, n: number, m: number, earlier: Int32Array[]): void => {
    let [x, y] = [n, m];
    for (let d = earlier.length - 1; d > 0; d--) {
      const far = (k: number) => earlier[d]![k + d + 1]!;
      const k = x - y;
      const isDown = k === -d || (k !== d && far(k - 1) < far(k + 1));
      const start = isDown ? far(k + 1) : far(k - 1) + 1;
      while (x > start) kept[a0 + --x] = b0 + --y;
      if (isDown) y--;
      else x--;
    }
    while (x > 0) kept[a0 + --x] = b0 + --y;
  };

  match([0, a.length], [0, b.length], MAX_DEPTH);

  const found: Difference[] = [];
  let [i, j] = [0, 0];
  for (let x = 0; x <= a.length; x++) {
    const y = x < a.length ? kept[x]! : b.length;
    if (y < 0) continue;
    if (x > i || y > j) found.push({ old: [i, x], now: [j, y] });
    [i, j] = [x + 1, y + 1];
  }
  return found;
}

/** Pairs of equal lines that each text has only once, as many as are in the same order in both. */
function onlyOnce(a: Int32Array, inA: Range, b: Int32Array, inB: Range): [number, number][] {
  const places = (lines: Int32Array, [from, to]: Range) => {
    const at = new Map<number, number>();
    for (let i = from; i < to; i++) at.set(lines[i]!, at.has(lines[i]!) ? -1 : i);
    return at;
  };
  const others = places(b, inB);
  /** The last pair of the best row of each length, each with the pair before it. */
  const ends: { x: number; y: number; before?: (typeof ends)[number] }[] = [];
  for (const [line, x] of places(a, inA)) {
    const y = others.get(line) ?? -1;
    if (x < 0 || y < 0) continue;
    let [low, high] = [0, ends.length];
    while (low < high) {
      const half = (low + high) >> 1;
      if (ends[half]!.y < y) low = half + 1;
      else high = half;
    }
    ends[low] = { x, y, before: ends[low - 1] };
  }
  const pairs: [number, number][] = [];
  for (let pair = ends.at(-1); pair; pair = pair.before) pairs.push([pair.x, pair.y]);
  return pairs.reverse();
}

/** A unified diff, including up to three unchanged lines either side. Positions begin at 1. */
export interface Hunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[];
}

export function hunksOf(before: string, after: string): Hunk[] {
  const split = (text: string) => (text ? text.split(/(?<=\n)/) : []);
  const old = split(before);
  const now = split(after);
  const hunks: Hunk[] = [];
  const ranges = differences(old, now);
  for (const [
    i,
    {
      old: [a, b],
      now: [x, y],
    },
  ] of ranges.entries()) {
    const start = Math.max(0, a - 3);
    const end = Math.min(old.length, b + 3, ranges[i + 1]?.old[0] ?? Infinity);
    let h = hunks.at(-1);
    if (!h || h.oldStart - 1 + h.oldLines < start) {
      h = {
        oldStart: start + 1,
        newStart: x - (a - start) + 1,
        oldLines: 0,
        newLines: 0,
        lines: [],
      };
      hunks.push(h);
    }
    const lines = h.lines;
    const add = (sign: string, source: string[], from: number, to: number) => {
      for (let j = from; j < to; j++) {
        const line = source[j]!;
        lines.push(sign + line.replace(/\n$/, ""));
        if (!line.endsWith("\n")) lines.push("\\ No newline at end of file");
      }
    };
    add(" ", old, h.oldStart - 1 + h.oldLines, a);
    add("-", old, a, b);
    add("+", now, x, y);
    add(" ", old, b, end);
    h.oldLines = end - h.oldStart + 1;
    h.newLines = y + (end - b) - h.newStart + 1;
  }
  return hunks;
}
