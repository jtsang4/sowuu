import type { Values } from "@sowuu/sdk";
import type { Blobs } from "./blobs.ts";
import { parse } from "./document.ts";
import { mailText } from "./mail.ts";
import { chunksOf } from "./model.ts";
import type { FileEntry } from "./model.ts";
import { CONFLICTS, fold, INDEX, URI_PREFIX } from "./names.ts";

export const MAX_INDEXED = 1_000_000;
/** Default cap on matching files returned per resource so one folder does not hide other results. */
export const MAX_FILE_MATCHES = 5;

/** Offsets in the single string searched by FTS. No file name is part of the text. */
interface Part {
  file: string;
  end: number;
}

export interface Omission {
  file: string;
  reason: "original" | "missing" | "binary" | "encoded" | "partial" | "limit";
}

/**
 * The text of a file, or null if it has none to search or to compare.
 * A cutoff can fall inside a character. With `partial`, an incomplete last one is dropped.
 */
export function decode(bytes: Buffer, partial: boolean): string | null {
  const bom = bytes.length >= 2 ? bytes.readUInt16BE() : 0;
  const encoding = bom === 0xfeff ? "utf-16be" : bom === 0xfffe ? "utf-16le" : "utf-8";
  try {
    const text = new TextDecoder(encoding, { fatal: true }).decode(bytes, { stream: partial });
    // Some PDFs consist entirely of ASCII.
    // eslint-disable-next-line no-control-regex
    if (text.startsWith("%PDF-") || /[\x00-\x08\x0b\x0e-\x1f\x7f]/.test(text)) return null;
    return text;
  } catch {
    return null;
  }
}

/** Calendars and contacts wrap long lines, also within a word. */
const unfold = (text: string) =>
  /^\s*BEGIN:V(?:CALENDAR|CARD)\b/i.test(text) ? text.replace(/\r?\n[ \t]/g, "") : text;

export function indexedText(blobs: Blobs, body: string, files: [string, FileEntry][]) {
  const texts = new Map<string, string>();
  const omitted: Omission[] = [];
  let left = 4 * MAX_INDEXED;
  // Give small files a chance even beside several long ones. Each version's index comes first.
  const priority = (f: FileEntry) => (f.path === INDEX ? -1 : f.size);
  for (const [file, entry] of files.toSorted(([, a], [, b]) => priority(a) - priority(b))) {
    if (file === INDEX) {
      if (entry.size > MAX_INDEXED) omitted.push({ file, reason: "partial" });
      continue;
    }
    if (fold(entry.path).startsWith("original/")) {
      omitted.push({ file, reason: "original" });
      continue;
    }
    if (!left) {
      omitted.push({ file, reason: "limit" });
      continue;
    }
    const chunk = blobs.get(chunksOf(entry)[0]!);
    if (!chunk || (entry.chunks && blobs.missing(entry).length)) {
      omitted.push({ file, reason: "missing" });
      continue;
    }
    const bytes = chunk.subarray(0, Math.min(left, MAX_INDEXED));
    const partial = bytes.length < entry.size;
    let text = decode(bytes, partial);
    if (text === null) {
      omitted.push({ file, reason: "binary" });
      continue;
    }
    if (partial) omitted.push({ file, reason: "partial" });
    left -= bytes.length;
    if (file.endsWith(".md")) {
      const doc = parse(text);
      text = (typeof doc.meta.title === "string" ? doc.meta.title : "") + "\n" + doc.body;
    } else {
      const mail = mailText(text);
      if (mail && !mail.isComplete && !partial) omitted.push({ file, reason: "encoded" });
      text = mail?.text ?? unfold(text);
    }
    texts.set(file, text);
  }
  // Keep the order of the resource, so the current copy wins when a word occurs in both.
  const parts: Part[] = [{ file: INDEX, end: body.length }];
  for (const [file] of files) {
    const text = texts.get(file);
    if (text === undefined) continue;
    body += "\n\n" + text;
    parts.push({ file, end: body.length });
  }
  return {
    body,
    size: Buffer.byteLength(body),
    parts: JSON.stringify(parts),
    omitted: omitted.length ? JSON.stringify(omitted) : null,
  };
}

/** Show the last names first so that recent dated notes fit even in a long series. */
export function previews(indexed: { body: string; parts: string; omitted: string | null }) {
  const omitted = JSON.parse(indexed.omitted ?? "[]") as Omission[];
  const files = textsOf(indexed).flatMap(({ file, text }) =>
    file !== INDEX && text.trim() ? [{ file, text: text.trim() }] : [],
  );
  files.sort((a, b) => (a.file < b.file ? 1 : -1));
  return {
    omitted,
    files: files.slice(0, 8).map(({ file, text }) => ({
      file,
      text: text.length > 600 ? text.slice(0, 400) + "\n…\n" + text.slice(-200) : text,
    })),
  };
}

/** The text of each file, except for other versions of them. */
export const textsOf = (indexed: { body: string; parts: string }) => {
  const parts = JSON.parse(indexed.parts) as Part[];
  return parts
    .map(({ file, end }, i) => ({
      file,
      text: indexed.body.slice(i === 0 ? 0 : parts[i - 1]!.end + 2, end),
    }))
    .filter(({ file }) => !file.startsWith(CONFLICTS + "/"));
};

export interface FileMatch {
  path: string;
  snippet: string;
  /** When a field matched, the same excerpt in pieces so the window can translate its name. */
  parts?: { field?: string; text: string }[];
  conflict?: boolean;
}

/** IDs, revisions and cursors are also often qualified, as in messageId or next_cursor. */
const technical =
  /^(title|type|uri)$|(?:^|[-_])(?:uuids?|ids?|rev(?:ision)?s?|cursors?|hash(?:es)?|tokens?)$/i;
const day = /^\d{4}-\d\d-\d\d(?:[T ]\d\d:|$)/;
const latin = /[\p{Script=Latin}\d]/u;

/** Only simple values and lists of them. A record inside a field is for programs. */
export function fieldWith(meta: Values, word: string) {
  const wanted = word.toLowerCase();
  // A word can start anywhere in scripts such as Chinese that do not use spaces.
  const needsStart = latin.test(wanted[0]!);
  for (const [name, field] of Object.entries(meta)) {
    for (const item of Array.isArray(field) ? field : [field]) {
      if (typeof item !== "string" && typeof item !== "number") continue;
      const value = String(item);
      if (value.startsWith(URI_PREFIX)) continue;
      const text = value.toLowerCase();
      if (!text.includes(wanted) || technical.test(name.replace(/([a-z])([A-Z])/g, "$1_$2")))
        continue;
      // Even a single digit would otherwise find thousands of timestamps.
      if (day.test(value) && (wanted.length < 10 || !text.startsWith(wanted))) continue;
      for (let at = text.indexOf(wanted); at >= 0; at = text.indexOf(wanted, at + 1)) {
        if (!needsStart || at === 0 || !latin.test(text[at - 1]!)) return { name, value, at };
      }
    }
  }
}

/** Resource title, its path below the space, and the names of its indexed files for full-text search. */
export function indexedNames(title: string, path: string, partsJson: string): string {
  const base = title + "\n" + path.slice(path.indexOf("/") + 1);
  const parts = JSON.parse(partsJson) as Part[];
  if (parts.length <= 1) return base;
  const names = [base];
  let bytes = Buffer.byteLength(base);
  for (const { file } of parts) {
    if (file === INDEX || file.startsWith(CONFLICTS + "/")) continue;
    const add = Buffer.byteLength(file) + 1;
    if (bytes + add > MAX_INDEXED) break;
    names.push(file);
    bytes += add;
  }
  return names.join("\n");
}

export interface ExcerptOptions {
  /** Maximum number of matching files to return (<= 0 means unlimited). Defaults to MAX_FILE_MATCHES. */
  limit?: number;
  /** Returns recency rank (higher is newer) for the given file paths. Called only when several files match. */
  newer?: (files: readonly string[]) => ReadonlyMap<string, number>;
}

export interface ExcerptResult {
  matches: FileMatch[];
  /** Additional matching files omitted by `limit`. */
  more: number;
}

/** Smallest part index whose `end` exceeds `offset`. `parts` is sorted by ascending `end`. */
function partAt(parts: readonly Part[], offset: number): number {
  let lo = 0;
  let hi = parts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (parts[mid]!.end <= offset) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Strips `conflicts/<copy>/` so conflict copies rank and match by the underlying file name. */
const ownFile = (file: string) =>
  file.startsWith(CONFLICTS + "/") ? file.split("/").slice(2).join("/") : file;

/** Earliest offset in `lower` where two different query terms appear near each other, or the earliest match. */
function bestOffset(lower: string, terms: readonly string[]): number {
  let first = -1;
  const found: number[][] = [];
  for (const term of terms) {
    const hits: number[] = [];
    for (let pos = 0; hits.length < 6;) {
      const at = lower.indexOf(term, pos);
      if (at < 0) break;
      if (first < 0 || at < first) first = at;
      hits.push(at);
      pos = at + term.length;
    }
    if (hits.length) found.push(hits);
  }
  if (found.length < 2) return first;
  // Prefer an occurrence where at least two matched terms sit within one excerpt window.
  let best = -1;
  for (let i = 0; i < found.length; i++) {
    for (const a of found[i]!) {
      for (let j = i + 1; j < found.length; j++) {
        for (const b of found[j]!) {
          if (Math.abs(a - b) <= 100) {
            const start = Math.min(a, b);
            if (best < 0 || start < best) best = start;
          }
        }
      }
    }
  }
  return best >= 0 ? best : first;
}

/**
 * Finds all matching files in a resource, ranked best-first (all query words, then more of them,
 * then newer), keeping up to `limit` files and reporting how many more matched.
 */
export function excerpts(
  body: string,
  partsJson: string,
  { title, meta }: { title: string; meta: Values },
  words: string[],
  options: ExcerptOptions = {},
): ExcerptResult {
  const limit = options.limit ?? MAX_FILE_MATCHES;
  const terms = [...new Set(words.map((word) => word.toLowerCase()).filter(Boolean))];
  if (terms.length === 0) return { matches: [], more: 0 };
  const parts = JSON.parse(partsJson) as Part[];
  if (parts.length === 0) return { matches: [], more: 0 };

  interface Hit {
    p: number;
    words: number;
    occurrences: number;
    inName: number;
    lastTerm: number;
    /** Indices of matched query terms, kept only when there are multiple terms to ensure cross-file coverage. */
    termIds?: number[];
  }
  const found = new Map<number, Hit>();
  const touch = (p: number, ti: number, inName: boolean): Hit => {
    let hit = found.get(p);
    if (!hit) {
      hit = { p, words: 0, occurrences: 0, inName: 0, lastTerm: -1 };
      found.set(p, hit);
    }
    if (hit.lastTerm !== ti) {
      hit.words++;
      hit.lastTerm = ti;
      if (terms.length > 1) (hit.termIds ??= []).push(ti);
    }
    if (inName) hit.inName++;
    return hit;
  };

  const lower = body.toLowerCase();
  const titleLower = title.toLowerCase();
  const coveredTerms = new Set<number>();

  // Build one joined string of sub-file names so filename matching stays O(hits) even at 100,000 files.
  const subParts: { p: number; end: number }[] = [];
  let namesLower = "";
  if (parts.length > 1) {
    const chunks: string[] = [];
    let off = 0;
    for (let p = 1; p < parts.length; p++) {
      const name = ownFile(parts[p]!.file).toLowerCase();
      if (off > 0) off++;
      chunks.push(name);
      off += name.length;
      subParts.push({ p, end: off });
    }
    namesLower = chunks.join("\n");
  }

  for (let ti = 0; ti < terms.length; ti++) {
    const word = terms[ti]!;
    // 1. Scan body via indexOf + binary search into `parts`, skipping the `\n\n` boundary between files.
    let pos = 0;
    let lastPart = -1;
    let inThisPart = 0;
    while (pos < lower.length) {
      const at = lower.indexOf(word, pos);
      if (at < 0) break;
      const p = partAt(parts, at);
      const partStart = p === 0 ? 0 : parts[p - 1]!.end + 2;
      const partEnd = parts[p]!.end;
      if (at < partStart || at + word.length > partEnd) {
        pos = at + 1;
        continue;
      }
      const hit = touch(p, ti, false);
      hit.occurrences++;
      coveredTerms.add(ti);
      if (p !== lastPart) {
        lastPart = p;
        inThisPart = 1;
      } else {
        inThisPart++;
      }
      // Cap per-word occurrence counting per file and jump straight to the next file.
      pos = inThisPart >= 8 ? partEnd + 2 : at + word.length;
    }

    // 2. Resource title counts on index.md.
    if (titleLower.includes(word)) {
      touch(0, ti, true);
      coveredTerms.add(ti);
    }

    // 3. Sub-file names count on their own file.
    if (namesLower) {
      let npos = 0;
      while (npos < namesLower.length) {
        const at = namesLower.indexOf(word, npos);
        if (at < 0) break;
        let lo = 0;
        let hi = subParts.length - 1;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (subParts[mid]!.end <= at) lo = mid + 1;
          else hi = mid;
        }
        const entry = subParts[lo]!;
        const nameStart = lo === 0 ? 0 : subParts[lo - 1]!.end + 1;
        if (at >= nameStart && at + word.length <= entry.end) {
          touch(entry.p, ti, true);
          coveredTerms.add(ti);
          npos = entry.end + 1;
        } else {
          npos = at + 1;
        }
      }
    }
  }

  const hits = [...found.values()];
  const recency =
    hits.length > 1 && options.newer
      ? options.newer(hits.map((h) => ownFile(parts[h.p]!.file)))
      : undefined;

  const isConflict = (p: number) => parts[p]!.file.startsWith(CONFLICTS + "/");
  hits.sort((a, b) => {
    if (b.words !== a.words) return b.words - a.words;
    const ca = Number(isConflict(a.p));
    const cb = Number(isConflict(b.p));
    if (ca !== cb) return ca - cb;
    if (recency) {
      const ra = recency.get(ownFile(parts[a.p]!.file)) ?? 0;
      const rb = recency.get(ownFile(parts[b.p]!.file)) ?? 0;
      if (rb !== ra) return rb - ra;
    }
    if (b.inName !== a.inName) return b.inName - a.inName;
    if (b.occurrences !== a.occurrences) return b.occurrences - a.occurrences;
    return a.p - b.p;
  });

  // When truncating a cross-file multi-word match, make sure each covered word is shown if possible.
  let chosen = hits;
  if (limit > 0 && hits.length > limit) {
    if (terms.length > 1 && hits[0]!.words < coveredTerms.size) {
      const picked = new Set<number>();
      const seen = new Set<number>();
      const ordered: Hit[] = [];
      for (const h of hits) {
        if (ordered.length >= limit) break;
        const missing = coveredTerms.size - seen.size;
        const slotsLeft = limit - ordered.length;
        const addsNew = (h.termIds ?? []).some((ti) => !seen.has(ti));
        if (slotsLeft <= missing && !addsNew) continue;
        ordered.push(h);
        picked.add(h.p);
        for (const ti of h.termIds ?? []) seen.add(ti);
      }
      for (const h of hits) {
        if (ordered.length >= limit) break;
        if (!picked.has(h.p)) ordered.push(h);
      }
      chosen = ordered;
    } else {
      chosen = hits.slice(0, limit);
    }
  }
  const more = Math.max(0, hits.length - chosen.length);

  const matches: FileMatch[] = chosen.map((h) => {
    const part = parts[h.p]!;
    const partStart = h.p === 0 ? 0 : parts[h.p - 1]!.end + 2;
    const text = body.slice(partStart, part.end);
    const conflict = part.file.startsWith(CONFLICTS + "/");
    const heading = h.p === 0 && /^#{1,3}[ \t]+(.+?)[ \t#]*\r?\n/.exec(text);
    const skip = heading && heading[1] === title ? heading[0].length : 0;
    const display = text.slice(skip);
    const at = bestOffset(display.toLowerCase(), terms);
    return {
      path: part.file,
      snippet: snippet(display, at >= 0 ? at : 0),
      ...(conflict && { conflict: true }),
    };
  });

  const pieces: NonNullable<FileMatch["parts"]> = [];
  for (let ti = 0; ti < terms.length; ti++) {
    if (coveredTerms.has(ti)) continue;
    const foundField = fieldWith(meta, terms[ti]!);
    if (!foundField) continue;
    const text = snippet(foundField.value, foundField.at);
    if (!pieces.some((piece) => piece.field === foundField.name && piece.text === text))
      pieces.push({ field: foundField.name, text });
  }
  if (pieces.length) {
    const indexAt = matches.findIndex((m) => m.path === INDEX);
    const indexBody = indexAt >= 0 ? matches.splice(indexAt, 1)[0]!.snippet : "";
    if (indexBody) pieces.push({ text: indexBody });
    const line = pieces.map(({ field, text }) => (field ? `${field}: ${text}` : text)).join(" · ");
    matches.unshift({ path: INDEX, snippet: line, parts: pieces });
  }
  return { matches, more };
}

/** Approximate display width in narrow columns so CJK excerpts keep the matched word inside narrow views. */
const charWidth = (code: number) => (code > 0x2e7f ? 2 : 1);
const LEAD_WIDTH = 18;

export function snippet(body: string, at: number): string {
  let start = at;
  let width = 0;
  while (start > 0 && width < LEAD_WIDTH) {
    start--;
    width += charWidth(body.charCodeAt(start));
  }
  if (start > 0 && /[A-Za-z0-9]/.test(body[start - 1]!) && /[A-Za-z0-9]/.test(body[start]!)) {
    let snap = start;
    while (snap < at && snap - start < 12 && /[A-Za-z0-9]/.test(body[snap]!)) snap++;
    while (snap < at && body[snap] === " ") snap++;
    if (snap < at) start = snap;
  }
  const part = body
    .slice(start, at + 140)
    .replace(/^[ \t]*(#{1,6}|>|[-*+])[ \t]+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  return `${start > 0 ? "…" : ""}${part}${at + 140 < body.length ? "…" : ""}`;
}
