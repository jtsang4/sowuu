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

export interface WordToken {
  op: "same" | "del" | "add";
  text: string;
}

export type PassageDetail =
  | { kind: "cell"; row: string; column: string; before: string; after: string }
  | { kind: "row"; op: "added" | "removed"; cells: { column: string; value: string }[] }
  | { kind: "sentence"; tokens: WordToken[] }
  | {
      kind: "comment";
      op: "added" | "removed" | "edited";
      author: string;
      time: string;
      status?: string;
      quote?: string;
      body: string;
      tokens?: WordToken[];
    };

export interface ChangedPassage {
  file: string;
  section: string;
  line: number;
  tableHeader?: [string, string];
  removed: string[];
  added: string[];
  small: boolean;
  details?: PassageDetail[];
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
    const details = describePassage(entry);
    if (details.length > 0) entry.details = details;
    if (small) smallEdits.push(entry);
    else passages.push(entry);
  }
  return { passages, smallEdits };
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  return /^\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?$/.test(line.trim());
}

function describeTableChange(
  tableHeader: [string, string],
  removed: string[],
  added: string[],
): PassageDetail[] {
  const oldLines = removed.filter((l) => l.trim() && !isTableSeparator(l));
  const newLines = added.filter((l) => l.trim() && !isTableSeparator(l));
  if (oldLines.length === 0 && newLines.length === 0) return [];
  if (!oldLines.every(isTableLine) || !newLines.every(isTableLine)) return [];

  const headers = splitTableRow(tableHeader[0]);
  const oldRows = oldLines.map(splitTableRow);
  const newRows = newLines.map(splitTableRow);
  const matchedNew = new Set<number>();
  const matchedOld = new Set<number>();
  const pairs: [string[], string[]][] = [];

  for (let i = 0; i < oldRows.length; i++) {
    const key = oldRows[i]![0] ?? "";
    if (!key) continue;
    const j = newRows.findIndex((r, idx) => !matchedNew.has(idx) && r[0] === key);
    if (j >= 0) {
      matchedOld.add(i);
      matchedNew.add(j);
      pairs.push([oldRows[i]!, newRows[j]!]);
    }
  }
  if (pairs.length === 0 && oldRows.length === 1 && newRows.length === 1) {
    matchedOld.add(0);
    matchedNew.add(0);
    pairs.push([oldRows[0]!, newRows[0]!]);
  }

  const details: PassageDetail[] = [];
  for (const [oldRow, newRow] of pairs) {
    const maxCols = Math.max(oldRow.length, newRow.length, headers.length);
    const sameKey = oldRow[0] === newRow[0];
    for (let c = 0; c < maxCols; c++) {
      const before = oldRow[c] ?? "";
      const after = newRow[c] ?? "";
      if (before === after) continue;
      details.push({
        kind: "cell",
        row: c === 0 ? "" : sameKey ? (newRow[0] ?? "") : newRow[0] || oldRow[0] || "",
        column: headers[c] ?? "",
        before,
        after,
      });
    }
  }

  const toCells = (row: string[]) =>
    row.map((value, i) => ({ column: headers[i] ?? "", value })).filter((c) => c.value.length > 0);
  for (let i = 0; i < oldRows.length; i++) {
    if (!matchedOld.has(i))
      details.push({ kind: "row", op: "removed", cells: toCells(oldRows[i]!) });
  }
  for (let j = 0; j < newRows.length; j++) {
    if (!matchedNew.has(j)) details.push({ kind: "row", op: "added", cells: toCells(newRows[j]!) });
  }
  return details;
}

const COMMENT_STATUS = new Set(["resolved", "approved", "changes_requested", "dismissed"]);

interface ParsedComment {
  author: string;
  time: string;
  status?: string;
  quote?: string;
  body: string;
}

function parseCommentHeader(heading: string): { author: string; time: string; status?: string } {
  const parts = heading
    .split(/\s*·\s*/)
    .map((p) => p.trim())
    .filter(Boolean);
  let author = "";
  let time = "";
  let status: string | undefined;
  for (const part of parts) {
    if (!status && COMMENT_STATUS.has(part.toLowerCase())) {
      status = part.toLowerCase();
    } else if (!time && /^\d{4}-\d{2}-\d{2}/.test(part)) {
      time = part;
    } else if (!author) {
      author = part;
    }
  }
  return { author, time, ...(status && { status }) };
}

function parseCommentsBlock(lines: string[], fallbackSection: string): ParsedComment[] {
  const result: ParsedComment[] = [];
  let current: { heading: string; quote: string[]; body: string[] } | null = null;
  const flush = () => {
    if (!current) return;
    const body = current.body.join("\n").trim();
    const quote = current.quote.join("\n").trim();
    if (!body && !quote) return;
    const header = parseCommentHeader(current.heading);
    result.push({
      ...header,
      ...(quote && { quote }),
      body,
    });
  };
  for (const raw of lines) {
    const line = raw.trim();
    if (/^###\s+/.test(line)) {
      flush();
      current = { heading: line.replace(/^###\s+/, "").trim(), quote: [], body: [] };
      continue;
    }
    if (!current) {
      if (!line) continue;
      current = { heading: fallbackSection, quote: [], body: [] };
    }
    if (line.startsWith(">")) {
      current.quote.push(line.replace(/^>\s?/, ""));
    } else if (line) {
      current.body.push(line);
    }
  }
  flush();
  return result;
}

function describeCommentChange(
  section: string,
  removed: string[],
  added: string[],
): PassageDetail[] {
  const oldList = parseCommentsBlock(removed, section);
  const newList = parseCommentsBlock(added, section);
  if (oldList.length === 0 && newList.length === 0) return [];
  if (oldList.length === 0) {
    return newList.map((c) => ({ kind: "comment", op: "added", ...c }));
  }
  if (newList.length === 0) {
    return oldList.map((c) => ({ kind: "comment", op: "removed", ...c }));
  }
  if (oldList.length === 1 && newList.length === 1) {
    const before = oldList[0]!;
    const after = newList[0]!;
    return [
      {
        kind: "comment",
        op: "edited",
        ...after,
        tokens: diffWords(before.body, after.body),
      },
    ];
  }
  return [
    ...oldList.map((c) => ({ kind: "comment" as const, op: "removed" as const, ...c })),
    ...newList.map((c) => ({ kind: "comment" as const, op: "added" as const, ...c })),
  ];
}

function splitSentences(text: string): string[] {
  const compact = text.replace(/\s+/g, " ").trim();
  if (!compact) return [];
  const parts: string[] = [];
  let start = 0;
  for (let i = 0; i < compact.length; i++) {
    const ch = compact[i]!;
    const isCjkEnd = ch === "。" || ch === "！" || ch === "？";
    const isLatinEnd =
      (ch === "." || ch === "!" || ch === "?") &&
      (i + 1 === compact.length || /\s/.test(compact[i + 1]!));
    if (isCjkEnd || isLatinEnd) {
      const piece = compact.slice(start, i + 1).trim();
      if (piece) parts.push(piece);
      start = i + 1;
      while (start < compact.length && /\s/.test(compact[start]!)) start++;
      i = start - 1;
    }
  }
  const rest = compact.slice(start).trim();
  if (rest) parts.push(rest);
  return parts;
}

function tokenizeWords(text: string): string[] {
  const tokens: string[] = [];
  const re =
    /[A-Za-z0-9]+(?:[._:/-][A-Za-z0-9]+)*|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|\s+|./gu;
  for (const m of text.matchAll(re)) tokens.push(m[0]);
  return tokens;
}

/** Word/CJK-level diff producing merged `same` / `del` / `add` spans with clean whitespace edges. */
export function diffWords(before: string, after: string): WordToken[] {
  const a = tokenizeWords(before);
  const b = tokenizeWords(after);
  const ranges = differences(a, b);
  const raw: WordToken[] = [];
  let i = 0;
  for (const {
    old: [a0, a1],
    now: [b0, b1],
  } of ranges) {
    if (a0 > i) raw.push({ op: "same", text: a.slice(i, a0).join("") });
    const delText = a.slice(a0, a1).join("");
    const addText = b.slice(b0, b1).join("");
    if (delText) raw.push({ op: "del", text: delText });
    if (addText) raw.push({ op: "add", text: addText });
    i = a1;
  }
  if (i < a.length) raw.push({ op: "same", text: a.slice(i).join("") });

  const merged: WordToken[] = [];
  for (const tok of raw) {
    const prev = merged.at(-1);
    if (prev && prev.op === tok.op) prev.text += tok.text;
    else merged.push({ ...tok });
  }
  return merged;
}

function isPlainProseLines(lines: string[]): boolean {
  const nonEmpty = lines.filter((l) => l.trim().length > 0);
  if (nonEmpty.length === 0 || nonEmpty.length > 4) return false;
  return nonEmpty.every((l) => {
    const t = l.trim();
    if (isTableLine(t)) return false;
    if (/^(?:#{1,6}\s|```|~~~|>\s?|[-*+]\s|\d+\.\s)/.test(t)) return false;
    return true;
  });
}

function describeProseChange(removed: string[], added: string[]): PassageDetail[] {
  const hasRemoved = removed.some((l) => l.trim().length > 0);
  const hasAdded = added.some((l) => l.trim().length > 0);
  if (!hasRemoved && !hasAdded) return [];
  if ((hasRemoved && !isPlainProseLines(removed)) || (hasAdded && !isPlainProseLines(added))) {
    return [];
  }
  const oldText = removed.join(" ").trim();
  const newText = added.join(" ").trim();
  if (oldText.length + newText.length > 2000) return [];

  const oldSents = splitSentences(oldText);
  const newSents = splitSentences(newText);
  let start = 0;
  while (
    start < oldSents.length &&
    start < newSents.length &&
    oldSents[start] === newSents[start]
  ) {
    start++;
  }
  let endOld = oldSents.length;
  let endNew = newSents.length;
  while (endOld > start && endNew > start && oldSents[endOld - 1] === newSents[endNew - 1]) {
    endOld--;
    endNew--;
  }
  const changedOld = oldSents.slice(start, endOld);
  const changedNew = newSents.slice(start, endNew);
  if (changedOld.length === 0 && changedNew.length === 0) return [];

  const details: PassageDetail[] = [];
  const count = Math.max(changedOld.length, changedNew.length);
  if (changedOld.length === changedNew.length) {
    for (let i = 0; i < count; i++) {
      details.push({ kind: "sentence", tokens: diffWords(changedOld[i]!, changedNew[i]!) });
    }
  } else if (changedOld.length <= 2 && changedNew.length <= 2) {
    details.push({
      kind: "sentence",
      tokens: diffWords(changedOld.join(" "), changedNew.join(" ")),
    });
  } else {
    return [];
  }
  return details;
}

/** Extracts human-readable structured changes (table cells, prose sentences, or comments). */
export function describePassage(passage: ChangedPassage): PassageDetail[] {
  if (passage.details && passage.details.length > 0) return passage.details;
  if (passage.file === "comments.md") {
    return describeCommentChange(passage.section, passage.removed, passage.added);
  }
  if (passage.tableHeader) {
    const table = describeTableChange(passage.tableHeader, passage.removed, passage.added);
    if (table.length > 0) return table;
  }
  return describeProseChange(passage.removed, passage.added);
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
    const details = describePassage(p);
    const location = [
      p.file !== "index.md" ? p.file : "",
      p.section ? p.section : "",
      `line ${p.line}`,
    ]
      .filter(Boolean)
      .join(" · ");
    const tableDetails = details.filter((d) => d.kind === "cell" || d.kind === "row");
    const lines =
      tableDetails.length > 0
        ? [
            `  ${location}:`,
            ...tableDetails.slice(0, 8).map((d) => {
              if (d.kind === "cell") {
                const label = [d.row, d.column].filter(Boolean).join(" · ");
                return `    ${label ? `${label}: ` : ""}${d.before} → ${d.after}`;
              }
              const prefix = d.op === "added" ? "+ " : "- ";
              return `    ${prefix}${d.cells.map((c) => (c.column ? `${c.column}: ${c.value}` : c.value)).join(" · ")}`;
            }),
          ]
        : [
            `  ${location}:`,
            ...(p.tableHeader ? p.tableHeader.map((h) => `    ${h}`) : []),
            ...p.removed.slice(0, 6).map((l) => `    - ${l}`),
            ...(p.removed.length > 6
              ? [`    - … (${p.removed.length - 6} more lines removed)`]
              : []),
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
