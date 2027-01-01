/** What changed between two texts of a page, told by its headings, tables and sentences. */

interface Range {
  old: [number, number];
  now: [number, number];
}

/** Steps to compare one pair of texts, which take about a tenth of a second. */
const MOST_STEPS = 25_000_000;

/** The places where two lists differ. When there is too much to compare, the whole middle counts as changed. */
function differences(old: string[], now: string[]): Range[] {
  let start = 0;
  while (start < old.length && start < now.length && old[start] === now[start]) start++;
  let [n, m] = [old.length, now.length];
  while (n > start && m > start && old[n - 1] === now[m - 1]) [n, m] = [n - 1, m - 1];
  const [rows, columns] = [n - start, m - start];
  if (rows === 0 && columns === 0) return [];
  if (rows * columns > MOST_STEPS) return [{ old: [start, n], now: [start, m] }];
  // The length of the longest common rest from each pair of places on.
  const width = columns + 1;
  const common = new Uint32Array((rows + 1) * width);
  for (let i = rows - 1; i >= 0; i--) {
    for (let j = columns - 1; j >= 0; j--) {
      common[i * width + j] =
        old[start + i] === now[start + j]
          ? common[(i + 1) * width + j + 1]! + 1
          : Math.max(common[(i + 1) * width + j]!, common[i * width + j + 1]!);
    }
  }
  const found: Range[] = [];
  let [i, j] = [0, 0];
  let [fromI, fromJ] = [0, 0];
  const close = () => {
    if (i > fromI || j > fromJ)
      found.push({ old: [start + fromI, start + i], now: [start + fromJ, start + j] });
  };
  while (i < rows && j < columns) {
    if (old[start + i] === now[start + j]) {
      close();
      [fromI, fromJ] = [++i, ++j];
    } else if (common[(i + 1) * width + j]! >= common[i * width + j + 1]!) i++;
    else j++;
  }
  [i, j] = [rows, columns];
  close();
  return found;
}

const isTableLine = (line: string): boolean => line.trim().startsWith("|");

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

function compareFile(file: string, before: string, after: string): ChangedPassage[] {
  const oldLines = before === "" ? [] : before.split("\n");
  const newLines = after === "" ? [] : after.split("\n");
  return differences(oldLines, newLines).flatMap(({ old: [a, b], now: [x, y] }) => {
    const removed = oldLines.slice(a, b);
    const added = newLines.slice(x, y);
    if ([...removed, ...added].every((line) => !line.trim())) return [];
    // What only went away is no longer in the new text. The line that is now there can belong to the next section.
    const isGone = x === y;
    const header = isGone ? tableHeaderAt(oldLines, a) : tableHeaderAt(newLines, x);
    // With other columns, a cell of the old table has no place in the new one.
    const isInside = [...removed, ...added].every((line) => line.trim() !== header?.[0]);
    const tableHeader = isInside ? header : undefined;
    const section = isGone ? headingAt(oldLines, a) : headingAt(newLines, x);
    return [{ file, section, line: x + 1, ...(tableHeader && { tableHeader }), removed, added }];
  });
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split(/(?<!\\)\|/).map((cell) => cell.trim().replaceAll("\\|", "|"));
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
    const key = oldRows[i]![0];
    const isOne = [oldRows, newRows].every((rows) => rows.filter((r) => r[0] === key).length === 1);
    if (key && isOne) {
      const j = newRows.findIndex((r) => r[0] === key);
      matchedOld.add(i);
      matchedNew.add(j);
      pairs.push([oldRows[i]!, newRows[j]!]);
    }
  }
  // Another name for the same row, and not another row in its place.
  const isRenamed = oldRows[0]?.some((cell, i) => cell && cell === newRows[0]?.[i]);
  if (pairs.length === 0 && oldRows.length === 1 && newRows.length === 1 && isRenamed) {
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
  if (passage.file === "comments.md") {
    return describeCommentChange(passage.section, passage.removed, passage.added);
  }
  if (passage.tableHeader) {
    const table = describeTableChange(passage.tableHeader, passage.removed, passage.added);
    if (table.length > 0) return table;
  }
  return describeProseChange(passage.removed, passage.added);
}

interface Document {
  text: string;
  comments: string;
}

export const compare = (before: Document, after: Document): ChangedPassage[] => [
  ...compareFile("index.md", before.text, after.text),
  ...compareFile("comments.md", before.comments, after.comments),
];

const MOST_LINES = 6;

/** For a terminal or an agent, within about so many characters. */
export function inWords(passages: ChangedPassage[], limit = 3000): string {
  const blocks: string[] = [];
  let used = 0;
  for (const passage of passages) {
    const { file, section, line, tableHeader, removed, added } = passage;
    const place = [file === "comments.md" ? "Comments" : "", section, `line ${line}`];
    const signed = (sign: string, lines: string[]) => [
      ...lines.slice(0, MOST_LINES).map((l) => `${sign} ${l}`),
      ...(lines.length > MOST_LINES ? [`${sign} … ${lines.length - MOST_LINES} more lines`] : []),
    ];
    const cells = describePassage(passage).flatMap((d) => {
      if (d.kind === "cell")
        return `${[d.row, d.column].filter(Boolean).join(" · ")}: ${d.before} → ${d.after}`;
      if (d.kind !== "row") return [];
      const values = d.cells.map((c) => (c.column ? `${c.column}: ${c.value}` : c.value));
      return `${d.op === "added" ? "+" : "-"} ${values.join(" · ")}`;
    });
    const lines =
      cells.length > 0
        ? cells
        : [...(tableHeader ?? []), ...signed("-", removed), ...signed("+", added)];
    const block = `  ${place.filter(Boolean).join(" · ")}\n${lines.map((l) => `    ${l}`).join("\n")}`;
    if (blocks.length > 0 && used + block.length > limit) break;
    blocks.push(block);
    used += block.length;
  }
  const rest = passages.length - blocks.length;
  return [...blocks, ...(rest > 0 ? [`  … ${rest} more changed passages`] : [])].join("\n");
}
