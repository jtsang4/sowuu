import type { Values } from "@sowuu/sdk";
import type { Blobs } from "./blobs.ts";
import { parse } from "./document.ts";
import { mailText } from "./mail.ts";
import { chunksOf } from "./model.ts";
import type { FileEntry } from "./model.ts";
import { CONFLICTS, fold, INDEX, URI_PREFIX } from "./names.ts";

export const MAX_INDEXED = 1_000_000;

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

/** Show each word where it first occurs, without continuing into a neighbouring file. */
export function excerpts(
  body: string,
  parts: string,
  { title, meta }: { title: string; meta: Values },
  words: string[],
) {
  const matches: FileMatch[] = [];
  let remaining = words.map((word) => word.toLowerCase());
  let start = 0;
  for (const { file, end } of JSON.parse(parts) as Part[]) {
    const text = body.slice(start, end);
    start = end + 2;
    const lower = text.toLowerCase();
    const hits: number[] = [];
    remaining = remaining.filter((word) => {
      const at = lower.indexOf(word);
      if (at >= 0) hits.push(at);
      return at < 0 && !(file === INDEX && title.toLowerCase().includes(word));
    });
    if (hits.length || (file === INDEX && remaining.length < words.length)) {
      const at = hits.length ? Math.min(...hits) : 0;
      const conflict = file.startsWith(CONFLICTS + "/");
      const heading = file === INDEX && /^#{1,3}[ \t]+(.+?)[ \t#]*\r?\n/.exec(text);
      const skip = heading && heading[1] === title ? heading[0].length : 0;
      matches.push({
        path: file,
        snippet: snippet(text.slice(skip), Math.max(0, at - skip)),
        ...(conflict && { conflict: true }),
      });
      if (!remaining.length) break;
    }
  }
  const pieces: NonNullable<FileMatch["parts"]> = [];
  for (const word of remaining) {
    const found = fieldWith(meta, word);
    if (!found) continue;
    const text = snippet(found.value, found.at);
    if (!pieces.some((piece) => piece.field === found.name && piece.text === text))
      pieces.push({ field: found.name, text });
  }
  if (pieces.length) {
    const body = matches[0]?.path === INDEX ? matches.shift()!.snippet : "";
    if (body) pieces.push({ text: body });
    const line = pieces.map(({ field, text }) => (field ? `${field}: ${text}` : text)).join(" · ");
    matches.unshift({ path: INDEX, snippet: line, parts: pieces });
  }
  return matches;
}

export function snippet(body: string, at: number): string {
  const start = Math.max(0, at - 60);
  const part = body
    .slice(start, at + 140)
    .replace(/^[ \t]*(#{1,6}|>|[-*+])[ \t]+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  return `${start > 0 ? "…" : ""}${part}${at + 140 < body.length ? "…" : ""}`;
}
