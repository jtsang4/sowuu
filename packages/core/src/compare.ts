import { isUtf8 } from "node:buffer";
import { structuredPatch } from "diff";
import type { Blobs } from "./blobs.ts";
import type { FileChange } from "./history.ts";
import type { FileEntry } from "./model.ts";

/** Why there is no text to show. `large`: too much of it. */
export type NoText = "binary" | "missing" | "large";

/** Lines that changed, and some around them. Each begins with a space, `+`, `-`, or `\` for a remark. */
export interface Hunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[];
}

export interface FileDiff extends FileChange {
  /** In bytes, before and after. Null where there is no file. */
  sizes: [before: number | null, after: number | null];
  hunks?: Hunk[];
  why?: NoText;
}

const MAX_TEXT = 4 * 1024 * 1024;
/** In ms. Two long texts without anything in common would keep everyone else waiting. */
export const LONGEST = 1000;

export function textOf(blobs: Blobs, entry: FileEntry): { text: string } | { why: NoText } {
  if (blobs.missing(entry).length > 0) return { why: "missing" };
  if (entry.size > MAX_TEXT) return { why: "large" };
  const content = blobs.read(entry);
  if (!content) return { why: "missing" };
  // Much that is not text can still be read as UTF-8, such as a simple PDF.
  if (content.includes(0) || !isUtf8(content) || content.subarray(0, 5).equals(PDF)) {
    return { why: "binary" };
  }
  return { text: content.toString("utf8") };
}
const PDF = Buffer.from("%PDF-");

export function compareFile(
  blobs: Blobs,
  change: FileChange,
  before: FileEntry | undefined,
  after: FileEntry | undefined,
  timeout: number = LONGEST,
): FileDiff {
  const result = { ...change, sizes: [before?.size ?? null, after?.size ?? null] as const };
  const [old, now] = [before, after].map((entry) => (entry ? textOf(blobs, entry) : { text: "" }));
  const failed = [old!, now!].find((side) => "why" in side);
  if (failed && "why" in failed) return { ...result, sizes: [...result.sizes], why: failed.why };
  const [from, to] = [old, now].map((side) => (side as { text: string }).text);
  const patch = structuredPatch("", "", from!, to!, "", "", { context: 3, timeout });
  const text = patch ? { hunks: patch.hunks } : { why: "large" as const };
  return { ...result, sizes: [...result.sizes], ...text };
}
