import type { Values } from "@sowuu/sdk";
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
export const MAX_FILES_OF_ONE = 50;

/** Offsets in the single string searched by FTS. The names of the files follow after the last of them. */
interface Part {
  file: string;
  end: number;
  /** Only in the first: an older Sowuu indexed the text without the names. */
  names?: true;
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
    } else if (file.toLowerCase().endsWith(".svg")) {
      text = svgText(text);
    } else {
      const mail = mailText(text);
      if (mail && !mail.isComplete && !partial) omitted.push({ file, reason: "encoded" });
      text = mail?.text ?? unfold(text);
    }
    texts.set(file, text);
  }
  // Keep the order of the resource, so the current copy wins when a word occurs in both.
  const parts: Part[] = [{ file: INDEX, end: body.length, names: true }];
  for (const [file] of files) {
    const text = texts.get(file);
    if (text === undefined) continue;
    body += "\n\n" + text;
    parts.push({ file, end: body.length });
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

/** As the index compares letters. None changes its length, so a place in the result is the same place in the text. */
const lowered = (text: string) => text.replaceAll("İ", "i").toLowerCase().replaceAll("ς", "σ");

/** Where the most words are close to each other, and there the first place. */
function bestPlace(text: string, terms: readonly string[]): number {
  let best = 0;
  let most = 0;
  for (const term of terms) {
    let at = text.indexOf(term);
    for (let n = 0; at >= 0 && n < 6; n++) {
      const near = text.slice(at, at + AFTER);
      const count = terms.filter((other) => near.includes(other)).length;
      if (count > most || (count === most && at < best)) [best, most] = [at, count];
      at = text.indexOf(term, at + term.length);
    }
  }
  return best;
}

interface Hit {
  file: string;
  start: number;
  end: number;
  /** Which words are in the file or its name, by their position in the query. */
  found: number[];
}

/**
 * The files of a resource with any of the words, the best first: all words, then more of them, then newer. Of words that
 * are in no file, it names the field. `more` is how many files the limit left out, and 0 stands for no limit.
 */
export function excerpts(
  { body, parts, omitted }: { body: string; parts: string; omitted: string | null },
  { title, meta }: { title: string; meta: Values },
  words: string[],
  {
    limit = MAX_FILE_MATCHES,
    newer,
  }: { limit?: number; newer?: (files: string[]) => ReadonlyMap<string, number> } = {},
): { matches: FileMatch[]; more: number } {
  const terms = [...new Set(words.map(lowered))];
  const lower = lowered(body);
  const texts = JSON.parse(parts) as Part[];
  const [index] = texts as [Part, ...Part[]];
  // The title is shown above the files, so the page itself begins after it.
  const heading = /^#{1,3}[ \t]+(.+?)[ \t#]*(?:\r?\n|$)/.exec(body.slice(0, index.end));
  const pageStart = heading?.[1] === title ? heading[0].length : 0;
  const titled = lowered(title);
  const inTitle = terms.flatMap((term, i) => (titled.includes(term) ? [i] : []));

  const hits: Hit[] = [];
  let start = pageStart;
  for (const { file, end } of texts) {
    const text = lower.slice(start, end);
    const name = lowered(nameOf(file));
    let found = terms.flatMap((term, i) => (text.includes(term) || name.includes(term) ? [i] : []));
    if (file === INDEX && (found.length || (inTitle.length === terms.length && text.trim())))
      found = [...new Set([...found, ...inTitle])];
    if (found.length) hits.push({ file, start, end, found });
    start = end + 2;
  }
  const withText = new Set(texts.map(({ file }) => file));
  for (const { file, reason } of JSON.parse(omitted ?? "[]") as Omission[]) {
    if (reason === "original" || withText.has(file)) continue;
    const name = lowered(nameOf(file));
    const found = terms.flatMap((term, i) => (name.includes(term) ? [i] : []));
    if (found.length) hits.push({ file, start: 0, end: 0, found });
  }
  if (!hits.length && inTitle.length)
    hits.push({ file: INDEX, start: pageStart, end: index.end, found: inTitle });

  const times = hits.length > 1 ? newer?.(hits.map(({ file }) => ownFile(file))) : undefined;
  const timeOf = ({ file }: Hit) => times?.get(ownFile(file)) ?? 0;
  hits.sort(
    (a, b) =>
      b.found.length - a.found.length ||
      Number(isCopy(a.file)) - Number(isCopy(b.file)) ||
      timeOf(b) - timeOf(a),
  );
  let shown = hits;
  if (limit > 0 && hits.length > limit) {
    // The best file for each word stays, or one common word would hide where the others are.
    const needed = new Set(
      terms.flatMap((_, i) => hits.find(({ found }) => found.includes(i)) ?? []),
    );
    let others = limit - needed.size;
    shown = hits.filter((hit) => needed.has(hit) || others-- > 0).slice(0, limit);
  }
  const matches = shown.map(({ file, start, end }): FileMatch => {
    const at = bestPlace(lower.slice(start, end), terms);
    return {
      path: file,
      snippet: snippet(body.slice(start, end), at),
      ...(isCopy(file) && { conflict: true }),
    };
  });

  const covered = new Set([...inTitle, ...hits.flatMap(({ found }) => found)]);
  const pieces: NonNullable<FileMatch["parts"]> = [];
  for (const [i, term] of terms.entries()) {
    const found = covered.has(i) ? undefined : fieldWith(meta, term);
    if (!found) continue;
    const text = snippet(found.value, found.at);
    if (!pieces.some((piece) => piece.field === found.name && piece.text === text))
      pieces.push({ field: found.name, text });
  }
  if (pieces.length) {
    const at = matches.findIndex(({ path }) => path === INDEX);
    const page = at >= 0 ? matches.splice(at, 1)[0]!.snippet : "";
    if (page) pieces.push({ text: page });
    const line = pieces.map(({ field, text }) => (field ? `${field}: ${text}` : text)).join(" · ");
    matches.unshift({ path: INDEX, snippet: line, parts: pieces });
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
