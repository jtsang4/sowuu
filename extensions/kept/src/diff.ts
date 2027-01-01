/**
 * Bounded line diff, heading/table-anchored passage extraction, and small-edit classification.
 *
 * Small edits (typos, spacing, view counters) are always counted and inspectable; they simply do
 * not ask for attention. Numbers, dates, negations, names, tables, headings, and CJK edits are
 * never classified as small edits.
 */

type Range = [from: number, to: number];

interface Difference {
  old: Range;
  now: Range;
}

const BUDGET = 30_000_000;
const MAX_DIFFERENCES = 1000;
const MAX_DEPTH = 8;

/**
 * Finds differing line ranges between two texts using bounded Myers + patience-anchor splitting.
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

function onlyOnce(a: Int32Array, inA: Range, b: Int32Array, inB: Range): [number, number][] {
  const places = (lines: Int32Array, [from, to]: Range) => {
    const at = new Map<number, number>();
    for (let i = from; i < to; i++) at.set(lines[i]!, at.has(lines[i]!) ? -1 : i);
    return at;
  };
  const others = places(b, inB);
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

function levenshtein(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const dp = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0]!;
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j]!;
      dp[j] = a[i - 1] === b[j - 1] ? prev : 1 + Math.min(prev, dp[j]!, dp[j - 1]!);
      prev = tmp;
    }
  }
  return dp[b.length]!;
}

const CRITICAL_WORDS = new Set([
  "no",
  "not",
  "never",
  "none",
  "only",
  "must",
  "shall",
  "should",
  "may",
  "can",
  "cannot",
  "all",
  "any",
  "every",
  "each",
  "before",
  "after",
  "until",
  "unless",
  "except",
  "with",
  "without",
  "true",
  "false",
  "yes",
  "allow",
  "allowed",
  "deny",
  "denied",
  "forbid",
  "forbidden",
  "required",
  "optional",
  "min",
  "max",
  "minimum",
  "maximum",
  "january",
  "february",
  "march",
  "april",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
]);

const DYNAMIC_NOISE =
  /^\s*(?:last\s+(?:viewed|updated|checked|edited)|updated\s+\d+\s+\w+\s+ago|\d+\s+views?|阅读量\s*\d+|浏览\s*\d+)\b/i;

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const NUMBER_OR_UNIT = /[\d$€£¥₹%零一二三四五六七八九十百千万亿两]/;

function isTableLine(line: string): boolean {
  const t = line.trim();
  return t.startsWith("|") || /^[-:| ]+\|[-:| ]+$/.test(t);
}

/**
 * Returns true only when a single changed line pair is clearly spacing, dynamic view/timestamp
 * chrome, or a 1-2 character spelling fix on long lowercase English words (never touching tables,
 * headings, numbers, dates, negations, names/capitalized words, code, links, or CJK characters).
 */
export function isSmallEditLine(oldLine: string, newLine: string): boolean {
  const a = oldLine.trim();
  const b = newLine.trim();
  if (a === b) return true;
  if (isTableLine(a) || isTableLine(b)) return false;
  if (/^#{1,6}\s|^```|^~~~/.test(a) || /^#{1,6}\s|^```|^~~~/.test(b)) return false;
  if (a.replace(/\s+/g, " ") === b.replace(/\s+/g, " ")) return true;
  if (DYNAMIC_NOISE.test(a) && DYNAMIC_NOISE.test(b)) return true;
  if (CJK.test(a) || CJK.test(b)) {
    return a.replace(/\s+/g, "") === b.replace(/\s+/g, "");
  }
  const tokA = a.split(/\s+/);
  const tokB = b.split(/\s+/);
  if (tokA.length !== tokB.length) return false;
  let changedWords = 0;
  for (let i = 0; i < tokA.length; i++) {
    const wa = tokA[i]!;
    const wb = tokB[i]!;
    if (wa === wb) continue;
    changedWords++;
    if (changedWords > 2) return false;
    // Any digit, currency, code span, link, or symbol change is never small.
    if (NUMBER_OR_UNIT.test(wa) || NUMBER_OR_UNIT.test(wb)) return false;
    if (/[`/@#$%^&*+=<>\\[\]{}|]/.test(wa) || /[`/@#$%^&*+=<>\\[\]{}|]/.test(wb)) return false;
    const ca = wa.replace(/^[("'“‘]+|[.,;:!?)'"”’]+$/g, "");
    const cb = wb.replace(/^[("'“‘]+|[.,;:!?)'"”’]+$/g, "");
    if (ca === cb) continue;
    // Capitalized words may be names, proper nouns, or acronyms — never minor.
    if (!/^[a-z]{5,}$/.test(ca) || !/^[a-z]{5,}$/.test(cb)) return false;
    if (CRITICAL_WORDS.has(ca) || CRITICAL_WORDS.has(cb)) return false;
    if (levenshtein(ca, cb) > 2) return false;
  }
  return changedWords > 0;
}

export interface ChangedPassage {
  file: string;
  section: string;
  line: number;
  tableHeader?: [string, string];
  removed: string[];
  added: string[];
  small: boolean;
}

export interface DiffReport {
  fromVersion: string | null;
  toVersion: string;
  at: string;
  passages: ChangedPassage[];
  smallEdits: ChangedPassage[];
}

function headingAt(lines: string[], index: number): string {
  for (let i = Math.min(index, lines.length - 1); i >= 0; i--) {
    const line = lines[i]?.trim() ?? "";
    if (/^#{1,6}\s/.test(line)) return line.replace(/^#{1,6}\s+/, "").trim();
  }
  return "";
}

function tableHeaderAt(lines: string[], index: number): [string, string] | undefined {
  const at = Math.min(index, lines.length - 1);
  if (at < 0 || !isTableLine(lines[at] ?? "")) return undefined;
  let top = at;
  while (top > 0 && isTableLine(lines[top - 1] ?? "")) top--;
  const sep = lines[top + 1]?.trim() ?? "";
  if (/^\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?$/.test(sep)) {
    return [lines[top]!.trim(), sep];
  }
  return undefined;
}

export function diffFile(
  file: string,
  before: string,
  after: string,
): {
  passages: ChangedPassage[];
  smallEdits: ChangedPassage[];
} {
  const oldLines = before === "" ? [] : before.replace(/\r\n/g, "\n").split("\n");
  const newLines = after === "" ? [] : after.replace(/\r\n/g, "\n").split("\n");
  const ranges = differences(oldLines, newLines);
  const passages: ChangedPassage[] = [];
  const smallEdits: ChangedPassage[] = [];

  for (const {
    old: [a, b],
    now: [x, y],
  } of ranges) {
    const removed = oldLines.slice(a, b);
    const added = newLines.slice(x, y);
    let small = false;
    if (removed.every((l) => !l.trim()) && added.every((l) => !l.trim())) {
      small = true;
    } else if (removed.length === added.length && removed.length <= 3) {
      small = removed.every((line, i) => isSmallEditLine(line, added[i]!));
    }
    const anchorIdx = x < newLines.length ? x : Math.max(0, newLines.length - 1);
    const tableHeader =
      tableHeaderAt(newLines, anchorIdx) ??
      tableHeaderAt(oldLines, Math.min(a, Math.max(0, oldLines.length - 1)));
    const entry: ChangedPassage = {
      file,
      section: headingAt(newLines, anchorIdx) || headingAt(oldLines, a),
      line: x + 1,
      ...(tableHeader && { tableHeader }),
      removed,
      added,
      small,
    };
    if (small) smallEdits.push(entry);
    else passages.push(entry);
  }
  return { passages, smallEdits };
}

export function compareDocuments(
  before: { body: string; comments?: string },
  after: { body: string; comments?: string },
  info: { fromVersion: string | null; toVersion: string; at: string },
): DiffReport {
  const main = diffFile("index.md", before.body, after.body);
  const comments =
    (before.comments ?? "") !== (after.comments ?? "")
      ? diffFile("comments.md", before.comments ?? "", after.comments ?? "")
      : { passages: [], smallEdits: [] };
  return {
    ...info,
    passages: [...main.passages, ...comments.passages],
    smallEdits: [...main.smallEdits, ...comments.smallEdits],
  };
}

/** Formats changed passages concisely for terminal or agent output within a character budget. */
export function formatPassages(
  passages: ChangedPassage[],
  options: { maxChars?: number } = {},
): { text: string; omitted: number } {
  const maxChars = options.maxChars ?? 2500;
  const blocks: string[] = [];
  let used = 0;
  let omitted = 0;

  for (const p of passages) {
    const location = [
      p.file !== "index.md" ? p.file : "",
      p.section ? p.section : "",
      `line ${p.line}`,
    ]
      .filter(Boolean)
      .join(" · ");
    const lines = [
      `  ${location}:`,
      ...(p.tableHeader ? p.tableHeader.map((h) => `    ${h}`) : []),
      ...p.removed.slice(0, 6).map((l) => `    - ${l}`),
      ...(p.removed.length > 6 ? [`    - … (${p.removed.length - 6} more lines removed)`] : []),
      ...p.added.slice(0, 6).map((l) => `    + ${l}`),
      ...(p.added.length > 6 ? [`    + … (${p.added.length - 6} more lines added)`] : []),
    ];
    const block = lines.join("\n");
    if (blocks.length > 0 && used + block.length + 1 > maxChars) {
      omitted++;
      continue;
    }
    blocks.push(block);
    used += block.length + 1;
  }
  return { text: blocks.join("\n"), omitted };
}
