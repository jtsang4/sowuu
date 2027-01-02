import type { ExtractedPage, ExtractionMethod, Values } from "@sowuu/sdk";
import type { Blobs } from "./blobs.ts";
import { parse } from "./document.ts";
import { mailText } from "./mail.ts";
import { chunksOf } from "./model.ts";
import type { FileEntry } from "./model.ts";
import { CONFLICTS, fold, INDEX, URI_PREFIX } from "./names.ts";

export const MAX_INDEXED = 1_000_000;
/** How many files of each resource a search shows, so that one folder does not push the others out. */
export const MAX_FILE_MATCHES = 5;
/** With many folders each shows fewer, because an agent pays for every line. */
export const sharedLimit = (folders: number) =>
  Math.min(MAX_FILE_MATCHES, Math.max(2, Math.ceil(20 / folders)));
/** The same for a search in a single resource. */
export { MAX_FILES_OF_ONE } from "./messages.ts";

// prettier-ignore
const SPECIAL_FOLD: Record<string, string> = {
  ß: "ss", ẞ: "ss", ł: "l", Ł: "l", ø: "o", Ø: "o", đ: "d", Đ: "d", ð: "d", Ð: "d",
  æ: "ae", Æ: "ae", œ: "oe", Œ: "oe", þ: "th", Þ: "th", ı: "i", İ: "i", ё: "е", Ё: "е",
};
// eslint-disable-next-line no-control-regex
const ASCII_ONLY = /^[\x00-\x7f]*$/;
const FOLD_CLUSTER =
  /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]\p{M}*|[\p{Script=Hiragana}\p{Script=Katakana}]\p{M}+|./gsu;
const CJK_RUN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]{2,}/gu;
const PURE_ALPHA = /^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}]+$/u;
const WORD_CHAR = /[\p{L}\p{N}_]/u;
const PLAIN_NUMBER = /^[1-9]\d{3,}$/;
const GROUPED_NUMBER = /^[1-9]\d{0,2}([,.'’ \u00a0\u202f\u2009])(?:\d{3}\1)*\d{3}$/;
const NUMBER_SEP = /[,.'’ \u00a0\u202f\u2009]/g;
const QUERY_TOKEN = /[1-9]\d{0,2}(?:[\u00a0\u202f\u2009]\d{3})+(?=$|\s)|\S+/g;

/** Splits a query into terms while keeping narrow/non-breaking-space grouped numbers intact. */
export const searchTerms = (query: string): string[] => [
  ...new Set(query.normalize().trim().match(QUERY_TOKEN) ?? []),
];

/**
 * Splits a 4+-digit plain number or valid 3-digit grouped number (comma, dot, space, narrow space,
 * or apostrophe) into its plain digits and groups of three. Codes, dates, versions, and invalid
 * groupings such as `2027.100` return null and stay exact.
 */
export function numberParts(
  term: string,
): { plain: string; groups: string[]; grouped: boolean } | null {
  if (PLAIN_NUMBER.test(term)) {
    const groups: string[] = [];
    for (let i = term.length; i > 0; i -= 3) groups.unshift(term.slice(Math.max(0, i - 3), i));
    return { plain: term, groups, grouped: false };
  }
  if (GROUPED_NUMBER.test(term)) {
    const plain = term.replace(NUMBER_SEP, "");
    const groups = term.split(NUMBER_SEP);
    return { plain, groups, grouped: true };
  }
  return null;
}

/** Matches of a plain or grouped number in text across thousand-grouping separators, bounded against codes/versions/dates. */
export function numberRanges(text: string, term: string): [number, number][] {
  const parsed = numberParts(term);
  if (!parsed) return [];
  const grouped = `${parsed.groups[0]}(?<sep>[,.'’ \\u00a0\\u202f\\u2009])${parsed.groups.slice(1).join("\\k<sep>")}`;
  const pattern = new RegExp(`${grouped}|${parsed.plain}`, "g");
  const ranges: [number, number][] = [];
  for (const match of text.matchAll(pattern)) {
    const start = match.index;
    const end = start + match[0].length;
    const sep = match[1] ?? "";
    const prev = start > 0 ? text[start - 1]! : "";
    const next = end < text.length ? text[end]! : "";
    if (/[\p{L}\d]/u.test(prev) || /\d/.test(next)) continue;
    if (sep) {
      if ((prev === sep || prev === "-") && start >= 2 && /\d/.test(text[start - 2]!)) continue;
      if ((next === sep || next === "-") && end + 1 < text.length && /\d/.test(text[end + 1]!))
        continue;
    } else {
      if ((prev === "-" || prev === ".") && start >= 2 && /\d/.test(text[start - 2]!)) continue;
      if (next === "-" && end + 1 < text.length && /\d/.test(text[end + 1]!)) continue;
    }
    ranges.push([start, end]);
  }
  return ranges;
}

export const hasNumber = (text: string, term: string): boolean =>
  numberRanges(text, term).length > 0;

function foldCluster(cluster: string): string {
  const nfc = cluster.normalize("NFC");
  if (SPECIAL_FOLD[nfc]) return SPECIAL_FOLD[nfc];
  if (!/^[\p{Script=Latin}\p{Script=Greek}]/u.test(nfc))
    return /^\p{Script=Cyrillic}/u.test(nfc) ? nfc.toLowerCase() : nfc;
  const base = nfc.normalize("NFD").replace(/\p{M}/gu, "");
  return SPECIAL_FOLD[base] ?? base.toLowerCase();
}

/** Search folding: folds case, Latin/Greek accents, ß/ł/ø/đ/æ/œ/þ/ı and ё; keeps CJK, й and dakuten. */
export const foldSearch = (text: string): string =>
  !text || ASCII_ONLY.test(text) ? text.toLowerCase() : text.replace(FOLD_CLUSTER, foldCluster);

/** Folded text with a map from each folded UTF-16 offset back to the original text offset. */
export function foldWithOffsets(text: string): { folded: string; toOrig: number[] | null } {
  if (!text || ASCII_ONLY.test(text)) return { folded: text.toLowerCase(), toOrig: null };
  let folded = "";
  const toOrig: number[] = [];
  for (const m of text.matchAll(FOLD_CLUSTER)) {
    const piece = foldCluster(m[0]);
    for (let i = 0; i < piece.length; i++) toOrig.push(m.index);
    folded += piece;
  }
  toOrig.push(text.length);
  return { folded, toOrig };
}

export const isCjkBigram = (folded: string) =>
  /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]{2}$/u.test(folded);

export function withCjkBigrams(folded: string): string {
  const out: string[] = [];
  for (const [run] of folded.matchAll(CJK_RUN))
    for (let i = 0; i < run.length - 1; i++) out.push(run.slice(i, i + 2));
  return out.length ? `${folded} ${out.join(" ")}` : folded;
}

const maxDrop = (n: number) => (n === 5 ? 1 : n <= 9 ? 2 : 3);
const lcpOf = (a: string, b: string) => {
  let i = 0;
  for (const n = Math.min(a.length, b.length); i < n && a.charCodeAt(i) === b.charCodeAt(i); i++);
  return i;
};

/** Whether other forms of a word are close to it. Letters in capitals only are more often a code. */
export const hasForms = (word: string) =>
  wordFormRange(foldSearch(word)) !== null && word !== word.toUpperCase();

/** `[start, end)` prefix range in `search_w_vocab` for close word forms, or null if exact only. */
export function wordFormRange(folded: string): [string, string] | null {
  if (folded.length < 5 || !PURE_ALPHA.test(folded)) return null;
  const p = folded.slice(0, Math.max(4, folded.length - maxDrop(folded.length)));
  return [p, p.slice(0, -1) + String.fromCharCode(p.charCodeAt(p.length - 1) + 1)];
}

/** Language-agnostic word-form check with length and suffix-edit bounds (>90% precision across 6 languages). */
export function isWordForm(query: string, candidate: string): boolean {
  const [n, m] = [query.length, candidate.length];
  if (
    n < 5 ||
    m < 4 ||
    candidate === query ||
    !PURE_ALPHA.test(query) ||
    !PURE_ALPHA.test(candidate)
  )
    return false;
  const lcp = lcpOf(query, candidate);
  if (lcp < Math.max(4, n - maxDrop(n))) return false;
  const [tq, tt, maxLen] = [n - lcp, m - lcp, Math.max(n, m)];
  if (tq === 0) return tt <= (n === 5 ? 2 : 3) && lcp * 3 >= maxLen * 2;
  if (tt === 0) return tq <= maxDrop(n) && lcp * 3 >= maxLen * 2;
  return lcp >= 5 && tt <= 2 && tq + tt <= (lcp >= 7 ? 4 : 3) && lcp * 10 >= maxLen * 7;
}

/** Filters and ranks `search_w_vocab` candidates for one folded word. */
export const pickWordForms = (f: string, rows: { term: string; doc: number }[]): string[] =>
  rows
    .filter((r) => isWordForm(f, r.term))
    .sort(
      (a, b) =>
        a.term.length - 2 * lcpOf(f, a.term) - (b.term.length - 2 * lcpOf(f, b.term)) ||
        b.doc - a.doc,
    )
    .slice(0, 48)
    .map((r) => r.term);

/** Folded ranges where a word matches `folded` directly, as a grouped/plain number, or as a close word form. */
function variantRanges(folded: string, term: string, similar: boolean): [number, number][] {
  const ranges: [number, number][] = [];
  for (let at = folded.indexOf(term); at >= 0; at = folded.indexOf(term, at + term.length))
    ranges.push([at, at + term.length]);
  if (numberParts(term)) {
    for (const range of numberRanges(folded, term)) {
      if (!ranges.some(([s, e]) => s === range[0] && e === range[1])) ranges.push(range);
    }
  }
  const prefix = !similar || ranges.length ? null : wordFormRange(term)?.[0];
  if (!prefix) return ranges;
  for (let at = folded.indexOf(prefix); at >= 0;) {
    if (at === 0 || !WORD_CHAR.test(folded[at - 1]!)) {
      let end = at + prefix.length;
      while (end < folded.length && WORD_CHAR.test(folded[end]!)) end++;
      if (isWordForm(term, folded.slice(at, end))) ranges.push([at, end]);
      at = folded.indexOf(prefix, end);
    } else at = folded.indexOf(prefix, at + 1);
  }
  return ranges;
}

const matchKind = (folded: string, term: string, similar: boolean): 0 | 1 | 2 | 3 =>
  folded.includes(term)
    ? 3
    : numberParts(term) && hasNumber(folded, term)
      ? 2
      : similar && variantRanges(folded, term, true).length
        ? 1
        : 0;

/** Whether `text` matches a query word (folded exact, grouped/plain number, or a close word form when eligible). */
export const matchesWord = (text: string, word: string): boolean =>
  !foldSearch(word) || variantRanges(foldSearch(text), foldSearch(word), hasForms(word)).length > 0;

/** Matching pieces of a text for highlighting search words, folded and including close word forms. */
export function splitMatches(text: string, words: string): { text: string; found: boolean }[] {
  const terms = searchTerms(words);
  if (!terms.length || !text) return [{ text, found: false }];
  const { folded, toOrig } = foldWithOffsets(text);
  const ranges = terms
    .flatMap((t) => variantRanges(folded, foldSearch(t), hasForms(t)))
    .map(([s, e]): [number, number] => [toOrig ? toOrig[s]! : s, toOrig ? toOrig[e]! : e])
    .sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  if (!ranges.length) return [{ text, found: false }];
  const parts: { text: string; found: boolean }[] = [];
  let cur = 0;
  for (let i = 0; i < ranges.length;) {
    let [s, e] = ranges[i++]!;
    while (i < ranges.length && ranges[i]![0] <= e) e = Math.max(e, ranges[i++]![1]);
    if (s > cur) parts.push({ text: text.slice(cur, s), found: false });
    if (e > s) parts.push({ text: text.slice(s, e), found: true });
    cur = Math.max(cur, e);
  }
  if (cur < text.length) parts.push({ text: text.slice(cur), found: false });
  return parts;
}

interface PageSpan {
  page: number;
  end: number;
  method: ExtractionMethod;
  label?: string;
}

/** Offsets in the single string searched by FTS. The names of the files follow after the last of them. */
interface Part {
  file: string;
  end: number;
  /** Only in the first: an older Sowuu indexed the text without the names. */
  names?: true;
  pages?: PageSpan[];
}

export interface Omission {
  file: string;
  /** The others say why an extension found no text, as in `ExtractionResult`. */
  reason: "original" | "missing" | "binary" | "encoded" | "partial" | "limit" | (string & {});
}

/** What an extension read in a file. */
export interface Extraction {
  /** The extractor and its version. */
  key: string;
  status: string;
  reason?: string;
  pages: ExtractedPage[];
  truncated: boolean;
}

/** Recognised text can be wrong, and a part of it is enough to say so. */
export const methodOf = (pages: readonly { method: ExtractionMethod }[]): ExtractionMethod =>
  pages.some(({ method }) => method === "recognised") ? "recognised" : "text";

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

const XML_ENTITY: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

/** Readable text of an SVG file, without XML markup, styles, scripts, metadata, or comments. */
export function svgText(xml: string): string {
  return xml
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(style|script|metadata)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(
      /<!\[CDATA\[([\s\S]*?)\]\]>|<[^>]*(?:>|$)/g,
      (_, cdata: string | undefined) => cdata ?? "\n",
    )
    .replace(/&(?:#(\d+)|#x([0-9a-f]+)|(amp|lt|gt|quot|apos));/gi, (all, dec, hex, name) => {
      if (name) return XML_ENTITY[name.toLowerCase()] ?? all;
      const code = dec ? Number(dec) : parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
    })
    .replace(/[ \t]+/g, " ")
    .replace(/[ \t]*\n[ \t]*/g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

function joined({ pages, truncated }: Extraction, room: number) {
  let text = "";
  const spans: PageSpan[] = [];
  for (const { text: added, ...page } of pages) {
    const bytes = Buffer.from((text && "\n\n") + added.normalize());
    text += bytes.subarray(0, room).toString("utf8");
    spans.push({ ...page, end: text.length });
    room -= bytes.length;
    if (room <= 0)
      return { text, spans, truncated: truncated || room < 0 || pages.length > spans.length };
  }
  return { text, spans, truncated };
}

export function indexedText(
  blobs: Blobs,
  body: string,
  files: [string, FileEntry][],
  extracted: (entry: FileEntry) => Extraction | null,
) {
  // A Mac can write an accent or a Korean syllable in pieces. A query always has it in one.
  body = body.normalize();
  const texts = new Map<string, string>();
  const pagesOf = new Map<string, PageSpan[]>();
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
    // Before its content is read, which takes long for thousands of pictures.
    const read = extracted(entry);
    if (read?.status === "ok") {
      const { text, spans, truncated } = joined(read, Math.min(left, MAX_INDEXED));
      texts.set(file, text);
      pagesOf.set(file, spans);
      left = Math.max(0, left - Buffer.byteLength(text));
      if (truncated) omitted.push({ file, reason: "partial" });
      continue;
    }
    if (read?.status === "empty") continue;
    const chunk = blobs.get(chunksOf(entry)[0]!);
    if (!chunk || (entry.chunks && blobs.missing(entry).length)) {
      omitted.push({ file, reason: "missing" });
      continue;
    }
    const bytes = chunk.subarray(0, Math.min(left, MAX_INDEXED));
    const partial = bytes.length < entry.size;
    let text = decode(bytes, partial);
    if (text === null) {
      omitted.push({ file, reason: read?.status ?? "binary" });
      continue;
    }
    if (partial) omitted.push({ file, reason: "partial" });
    left -= bytes.length;
    if (file.endsWith(".md")) {
      const doc = parse(text);
      text = (typeof doc.meta.title === "string" ? doc.meta.title : "") + "\n" + doc.body;
    } else if (file.toLowerCase().endsWith(".svg")) {
      text = svgText(text);
    } else {
      const mail = mailText(text);
      if (mail && !mail.isComplete && !partial) omitted.push({ file, reason: "encoded" });
      text = mail?.text ?? unfold(text);
    }
    texts.set(file, text.normalize());
  }
  // Keep the order of the resource, so the current copy wins when a word occurs in both.
  const parts: Part[] = [{ file: INDEX, end: body.length, names: true }];
  for (const [file] of files) {
    const text = texts.get(file);
    if (text === undefined) continue;
    body += "\n\n" + text;
    const pages = pagesOf.get(file);
    parts.push({ file, end: body.length, ...(pages && { pages }) });
  }
  let room = MAX_INDEXED;
  for (const [file] of files) {
    if (isCopy(file) || file === INDEX || fold(file).startsWith("original/")) continue;
    const name = "\n\n" + nameOf(file);
    room -= Buffer.byteLength(name);
    if (room < 0) break;
    body += name;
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
  const files = textsOf(indexed).flatMap(({ file, text, method }) =>
    file !== INDEX && text.trim() ? [{ file, text: text.trim(), ...(method && { method }) }] : [],
  );
  // What somebody wrote beside the page comes before what stands in a file.
  files.sort(
    (a, b) =>
      Number(a.method !== undefined) - Number(b.method !== undefined) || (a.file < b.file ? 1 : -1),
  );
  return {
    omitted,
    files: files.slice(0, 8).map(({ file, text, method }) => ({
      file,
      text: text.length > 600 ? text.slice(0, 400) + "\n…\n" + text.slice(-200) : text,
      ...(method && { method }),
    })),
  };
}

/** The text of each file, except for other versions of them. */
export const textsOf = (indexed: { body: string; parts: string }) => {
  const parts = JSON.parse(indexed.parts) as Part[];
  return parts
    .map(({ file, end, pages }, i) => ({
      file,
      text: indexed.body.slice(i === 0 ? 0 : parts[i - 1]!.end + 2, end),
      ...(pages?.length && {
        method: methodOf(pages),
      }),
    }))
    .filter(({ file }) => !file.startsWith(CONFLICTS + "/"));
};

export interface FileMatch {
  path: string;
  snippet: string;
  /** When a field matched, the same excerpt in pieces so the window can translate its name. */
  parts?: { field?: string; text: string }[];
  conflict?: boolean;
  /** True when this file matched only through a similar word form rather than the exact words. */
  similar?: boolean;
  page?: number;
  label?: string;
  method?: ExtractionMethod;
}

/** IDs, revisions and cursors are also often qualified, as in messageId or next_cursor. */
const technical =
  /^(title|type|uri)$|(?:^|[-_])(?:uuids?|ids?|rev(?:ision)?s?|cursors?|hash(?:es)?|tokens?)$/i;
const day = /^\d{4}-\d\d-\d\d(?:[T ]\d\d:|$)/;
const wordStartScript = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\d]/u;

function* searchableFields(meta: Values): Generator<[string, string]> {
  for (const [name, field] of Object.entries(meta)) {
    if (technical.test(name.replace(/([a-z])([A-Z])/g, "$1_$2"))) continue;
    for (const item of Array.isArray(field) ? field : [field]) {
      if (typeof item !== "string" && typeof item !== "number") continue;
      const value = String(item);
      if (!value.startsWith(URI_PREFIX)) yield [name, value];
    }
  }
}

/** What counts of the fields, one word at a time. A day is found only as a whole, like in `fieldWith`. */
export const indexableFields = (meta: Values): string =>
  [...searchableFields(meta)].flatMap(([, value]) => (day.test(value) ? [] : value)).join("\n");

/** Full sub-file names of a resource (with endings), capped at MAX_INDEXED characters. */
export const fileNamesOf = (parts: string | null, omitted: string | null): string =>
  [
    ...new Set([
      ...(JSON.parse(parts ?? "[]") as Part[]).map((p) => p.file),
      ...(JSON.parse(omitted ?? "[]") as Omission[])
        .filter((o) => o.reason !== "original")
        .map((o) => o.file),
    ]),
  ]
    .filter((f) => !isCopy(f) && f !== INDEX && !fold(f).startsWith("original/"))
    .join("\n")
    .slice(0, MAX_INDEXED);

/** Only simple values and lists of them. A record inside a field is for programs. */
export function fieldWith(meta: Values, word: string, similar = false, allowNumber = false) {
  const wanted = foldSearch(word);
  if (!wanted) return undefined;
  const needsStart = wordStartScript.test(wanted[0]!);
  const allowSim = similar && wordFormRange(wanted) !== null;
  const isNum = allowNumber && numberParts(wanted) !== null;
  let numFallback: { name: string; value: string; at: number; similar: false } | undefined;
  let fallback: { name: string; value: string; at: number; similar: true } | undefined;
  for (const [name, value] of searchableFields(meta)) {
    const { folded, toOrig } = foldWithOffsets(value);
    const isDay = day.test(value);
    if (folded.includes(wanted) && (!isDay || (wanted.length >= 10 && folded.startsWith(wanted)))) {
      for (let at = folded.indexOf(wanted); at >= 0; at = folded.indexOf(wanted, at + 1))
        if (!needsStart || at === 0 || !wordStartScript.test(folded[at - 1]!))
          return { name, value, at: toOrig ? toOrig[at]! : at, similar: false };
    }
    if (isNum && !numFallback && !isDay) {
      const hit = numberRanges(folded, wanted)[0];
      if (hit) numFallback = { name, value, at: toOrig ? toOrig[hit[0]]! : hit[0], similar: false };
    }
    if (allowSim && !fallback && !isDay) {
      const hit = variantRanges(folded, wanted, true)[0];
      if (hit) fallback = { name, value, at: toOrig ? toOrig[hit[0]]! : hit[0], similar: true };
    }
  }
  return numFallback ?? fallback;
}

/** Conflict copies are of the same file, `conflicts/<copy>/` is only where they are. */
const ownFile = (file: string) => (isCopy(file) ? file.split("/").slice(2).join("/") : file);
const isCopy = (file: string) => file.startsWith(CONFLICTS + "/");

/**
 * What a name says. The ending only tells the format: with it, `json` would find everything that has an export beside
 * it before the one page about JSON.
 */
function nameOf(file: string): string {
  const own = ownFile(file);
  return own === INDEX ? "" : own.replace(/\.(?=[^.]*[a-z])[a-z0-9]{1,8}$/i, "");
}

/** Where the most words are close to each other, and there the first place (in original offsets). */
function bestPlace(
  display: string,
  terms: readonly string[],
  similar: (term: string) => boolean,
): number {
  const { folded, toOrig } = foldWithOffsets(display);
  const hitsByTerm = terms.map((term) => variantRanges(folded, term, similar(term)));
  let [best, most] = [0, 0];
  for (const ranges of hitsByTerm) {
    for (const [at] of ranges.slice(0, 6)) {
      const count = hitsByTerm.filter((r) => r.some(([s, e]) => s >= at && e <= at + AFTER)).length;
      const orig = toOrig ? toOrig[at]! : at;
      if (count > most || (count === most && orig < best)) [best, most] = [orig, count];
    }
  }
  return best;
}

interface Hit {
  file: string;
  start: number;
  end: number;
  /** Per-term match strength: 0 = absent, 1 = similar word form, 2 = exact (folded). */
  kinds: number[];
  pages?: PageSpan[];
}

/**
 * The files of a resource with any of the words, the best first: all words, exact before similar, then newer.
 * Of words that are in no file, it names the field. `more` is how many files the limit left out, and 0 stands for no limit.
 */
export function excerpts(
  { body, parts, omitted }: { body: string; parts: string; omitted: string | null },
  { title, meta }: { title: string; meta: Values },
  words: string[],
  {
    limit = MAX_FILE_MATCHES,
    newer,
    folder,
  }: {
    limit?: number;
    newer?: (files: string[]) => ReadonlyMap<string, number>;
    folder?: string;
  } = {},
): { matches: FileMatch[]; more: number } {
  const terms = [...new Set(words.map(foldSearch).filter(Boolean))];
  if (!terms.length) return { matches: [], more: 0 };
  const withForms = new Set(words.filter(hasForms).map(foldSearch));
  const similar = (term: string) => withForms.has(term);
  const texts = JSON.parse(parts) as Part[];
  const [index] = texts as [Part, ...Part[]];
  const inFolder = (file: string) => {
    if (!folder) return true;
    const own = ownFile(file);
    return own === folder || own.startsWith(`${folder}/`);
  };
  // The title is shown above the files, so the page itself begins after it.
  const heading = /^#{1,3}[ \t]+(.+?)[ \t#]*(?:\r?\n|$)/.exec(body.slice(0, index.end));
  const pageStart = heading?.[1] === title.normalize() ? heading[0].length : 0;
  const titled = foldSearch(title);
  const titleKinds = folder
    ? terms.map(() => 0)
    : terms.map((t) => matchKind(titled, t, similar(t)));
  const nameMatch = (file: string, t: string) => {
    const target = foldSearch(t.includes(".") ? ownFile(file) : nameOf(file));
    return target ? matchKind(target, t, similar(t)) : 0;
  };
  const count = (k: number[], min: number) => k.filter((x) => x >= min).length;

  const hits: Hit[] = [];
  let start = pageStart;
  for (const { file, end, pages } of texts) {
    if (inFolder(file)) {
      const text = foldSearch(body.slice(start, end));
      const kinds = terms.map((t) => Math.max(matchKind(text, t, similar(t)), nameMatch(file, t)));
      if (file === INDEX && (kinds.some(Boolean) || (titleKinds.every(Boolean) && text.trim())))
        titleKinds.forEach((k, i) => (kinds[i] = Math.max(kinds[i]!, k)));
      if (kinds.some(Boolean)) hits.push({ file, start, end, kinds, pages });
    }
    start = end + 2;
  }
  const withText = new Set(texts.map(({ file }) => file));
  for (const { file, reason } of JSON.parse(omitted ?? "[]") as Omission[]) {
    if (reason === "original" || withText.has(file) || !inFolder(file)) continue;
    const kinds = terms.map((t) => nameMatch(file, t));
    if (kinds.some(Boolean)) hits.push({ file, start: 0, end: 0, kinds });
  }
  if (!hits.length && titleKinds.some(Boolean))
    hits.push({ file: INDEX, start: pageStart, end: index.end, kinds: titleKinds });
  if (folder && !terms.every((_, i) => hits.some((h) => h.kinds[i]! > 0)))
    return { matches: [], more: 0 };

  const times = hits.length > 1 ? newer?.(hits.map(({ file }) => ownFile(file))) : undefined;
  const timeOf = ({ file }: Hit) => times?.get(ownFile(file)) ?? 0;
  hits.sort(
    (a, b) =>
      count(b.kinds, 1) - count(a.kinds, 1) ||
      count(b.kinds, 2) - count(a.kinds, 2) ||
      count(b.kinds, 3) - count(a.kinds, 3) ||
      Number(isCopy(a.file)) - Number(isCopy(b.file)) ||
      timeOf(b) - timeOf(a),
  );
  let shown = hits;
  if (limit > 0 && hits.length > limit) {
    const needed = new Set(
      terms.flatMap(
        (_, i) =>
          hits.find((h) => h.kinds[i] === 3) ??
          hits.find((h) => h.kinds[i] === 2) ??
          hits.find((h) => h.kinds[i]! > 0) ??
          [],
      ),
    );
    let others = limit - needed.size;
    shown = hits.filter((hit) => needed.has(hit) || others-- > 0).slice(0, limit);
  }
  const matches = shown.map(({ file, start, end, kinds, pages }): FileMatch => {
    const display = body.slice(start, end);
    const at = bestPlace(display, terms, similar);
    const page = pages?.find((p) => at < p.end) ?? pages?.at(-1);
    // The excerpt can reach into the pages beside it.
    const near = pages?.filter(
      (p, i) => p.end > at - BEFORE && (pages[i - 1]?.end ?? 0) < at + AFTER,
    );
    return {
      path: file,
      snippet: snippet(display, at),
      ...(isCopy(file) && { conflict: true }),
      ...(kinds.includes(1) && { similar: true }),
      ...(page && {
        method: methodOf(near?.length ? near : [page]),
        // A file without pages has just one.
        ...(pages!.length > 1 && { page: page.page }),
        ...(page.label && { label: page.label }),
      }),
    };
  });

  const pieces: NonNullable<FileMatch["parts"]> = [];
  let fieldSimilar = false;
  for (const [i, term] of terms.entries()) {
    const covered = titleKinds[i]! > 0 || hits.some((h) => h.kinds[i]! > 0);
    const found = covered ? undefined : fieldWith(meta, term, similar(term), true);
    if (!found) continue;
    if (found.similar) fieldSimilar = true;
    const text = snippet(found.value, found.at);
    if (!pieces.some((piece) => piece.field === found.name && piece.text === text))
      pieces.push({ field: found.name, text });
  }
  if (pieces.length) {
    const at = matches.findIndex(({ path }) => path === INDEX);
    const page = at >= 0 ? matches.splice(at, 1)[0]! : undefined;
    if (page?.snippet) pieces.push({ text: page.snippet });
    const line = pieces.map(({ field, text }) => (field ? `${field}: ${text}` : text)).join(" · ");
    matches.unshift({
      path: INDEX,
      snippet: line,
      parts: pieces,
      ...((fieldSimilar || page?.similar) && { similar: true }),
    });
  }
  return { matches, more: hits.length - shown.length };
}

const BEFORE = 60;
const AFTER = 140;

export function snippet(body: string, at: number): string {
  let start = Math.max(0, at - BEFORE);
  let end = Math.min(body.length, at + AFTER);
  // Not in the middle of a letter with its accent, or of an emoji.
  while (start > 0 && start < at && /[\p{M}\u200d\udc00-\udfff]/u.test(body[start]!)) start++;
  if (end < body.length && /[\ud800-\udbff]/.test(body[end - 1]!)) end--;
  const part = body
    .slice(start, end)
    .replace(/^[ \t]*(#{1,6}|>|[-*+])[ \t]+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  return `${start > 0 ? "…" : ""}${part}${end < body.length ? "…" : ""}`;
}
