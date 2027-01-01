import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Json } from "@sowuu/sdk";
import { z } from "zod";
import { fileNameProblem, isResourcePath, SAID } from "./names.ts";

/** Data shapes shared by the store, the merge rules and the sync protocol. */

/**
 * Who may change a resource.
 * - `authored`: the user and their agents.
 * - `synced`: only the extension that pulls it from upstream.
 * - `derived`: only the extension that computes it. Can be rebuilt.
 * - `system`: only Sowuu itself (extension list, subscriptions). Never written to the context directory.
 */
export type Kind = "authored" | "synced" | "derived" | "system";

export interface FileEntry {
  /** Relative to the resource directory, `/`-separated, NFC. */
  path: string;
  size: number;
  /** SHA-256 of the whole file. */
  hash: string;
  /** SHA-256 of each piece. Absent when the file is a single piece. */
  chunks?: string[];
}

/** The losing side of a merge that could not be decided. Stored and synced until someone resolves it. */
export interface ConflictCopy {
  /** Revision that lost. */
  id: string;
  /** Slug of the device that wrote it. */
  device: string;
  files: FileEntry[];
  /** The same files in the common ancestor, when it is known. */
  base: FileEntry[];
}

export interface Origin {
  extension: string;
  source?: string;
  relation?: "own" | "followed";
  /** ID of the subscription that brought this version in. Versions until 0.9.1 do not say it. */
  subscription?: string;
  /** The item disappeared upstream. */
  goneUpstream?: boolean;
}

/** The complete state of a resource at one point. */
export interface Snapshot {
  /** The oldest revision format that can read this change. Absent for format 1. */
  minFormat?: number;
  kind: Kind;
  deleted: boolean;
  /**
   * Only with `deleted`: its source may bring it back. Without it, what the user deleted stays away.
   */
  mayReturn?: boolean;
  /**
   * Only with `mayReturn`: somebody wants it back. A device that still has the content restores it.
   */
  wanted?: boolean;
  /** Only with `deleted`: the `digestOf` what was there, so that no older version returns in its place. */
  content?: string;
  files: FileEntry[];
  conflicts: ConflictCopy[];
  origin?: Origin;
}

export interface Revision extends Snapshot {
  id: string;
  /** `<space>/<type…>/<id>` */
  path: string;
  parent: string | null;
  /** The local revision folded into this one by a merge. */
  merged: string | null;
  /** ID of the device that created it. */
  device: string;
  /** Who acted on that device, when known. Informational. */
  actor: string | null;
  /** Device clock in ms. For display only, never for ordering. */
  time: number;
}

export const REVISION_FORMAT: number = 2;

const HASH = z.string().regex(/^[0-9a-f]{64}$/);
const fileSchema = z.looseObject({
  path: z.string().refine((path) => fileNameProblem(path) === null, "Unsafe file name"),
  size: z.number().int().nonnegative(),
  hash: HASH,
  chunks: z.array(HASH).optional(),
});
export const originSchema = z.object({
  extension: z.string(),
  source: z.string().optional(),
  relation: z.enum(["own", "followed"]).optional(),
  subscription: z.string().optional(),
  goneUpstream: z.boolean().optional(),
});
const conflictSchema = z.looseObject({
  id: z.string().regex(/^[a-z0-9]{6,64}$/),
  device: z.string().regex(/^[a-z0-9-]{1,64}$/),
  files: z.array(fileSchema),
  base: z.array(fileSchema),
});
export const revisionSchema = z.looseObject({
  minFormat: z.int().positive().optional(),
  id: z.string(),
  path: z.string().refine((path) => isResourcePath(path), "Unsafe resource path"),
  parent: z.string().nullable(),
  merged: z.string().nullable(),
  device: z.string(),
  actor: z.string().nullable(),
  time: z.number(),
  kind: z.enum(["authored", "synced", "derived", "system"]),
  deleted: z.boolean(),
  mayReturn: z.boolean().optional(),
  wanted: z.boolean().optional(),
  content: z.string().optional(),
  files: z.array(fileSchema),
  conflicts: z.array(conflictSchema),
  origin: originSchema.loose().optional(),
});

const shapes = {
  revision: revisionSchema.shape,
  origin: originSchema.shape,
  file: fileSchema.shape,
  conflict: conflictSchema.shape,
};

export type FieldOwner = keyof typeof shapes;

/** Fields that a newer device added. The schema decides which names are already taken. */
export function unknownFields(kind: FieldOwner, value?: object | null): Map<string, Json> {
  const fields = new Map<string, Json>();
  for (const [key, item] of Object.entries(value ?? {})) {
    if (key !== "__proto__" && !Object.hasOwn(shapes[kind], key)) fields.set(key, item);
  }
  return fields;
}

export function chunksOf(entry: FileEntry): readonly string[] {
  return entry.chunks ?? [entry.hash];
}

export function allFiles(snapshot: Snapshot): FileEntry[] {
  return [...snapshot.files, ...snapshot.conflicts.flatMap((c) => [...c.files, ...c.base])];
}

/** A rename keeps the fields of the same content. Prefer the name when several files are alike. */
export function matchingFile(files: FileEntry[]) {
  const byPath = new Map(files.map((f) => [f.path, f]));
  const byHash = new Map<string, FileEntry | undefined>();
  for (const file of files) byHash.set(file.hash, byHash.has(file.hash) ? undefined : file);
  return (file: FileEntry) => {
    const match = byPath.get(file.path) ?? byHash.get(file.hash);
    return match?.hash === file.hash ? match : undefined;
  };
}

export function sameFiles(a: readonly FileEntry[], b: readonly FileEntry[]): boolean {
  if (a.length !== b.length) return false;
  const files = new Map(a.map((f) => [f.path, f]));
  return b.every((f) => {
    const other = files.get(f.path);
    return (
      other?.hash === f.hash &&
      isDeepStrictEqual(unknownFields("file", other), unknownFields("file", f))
    );
  });
}

/** The user deleted it, and no source brings it back. */
export function isHeld({ deleted, mayReturn }: Pick<Snapshot, "deleted" | "mayReturn">): boolean {
  return deleted && !mayReturn;
}

/** It is deleted, and somebody wants it back. */
export function isWanted({ deleted, mayReturn, wanted }: Snapshot): boolean {
  return deleted && mayReturn === true && wanted === true;
}

/** Tells whether two revisions have the same files. For a deletion, it is about those that were there. */
export function digestOf({ deleted, content, files }: Snapshot): string | undefined {
  if (deleted) return content;
  const lines = files.map(({ path, hash }) => `${hash} ${path}`).toSorted();
  return createHash("sha256").update(lines.join("\n")).digest("hex").slice(0, 32);
}

/** Whether it is what was there before the deletion. Undefined if the deletion does not say so. */
export function wasDeletedAs(live: Snapshot, { content }: Snapshot): boolean | undefined {
  // Sowuu 0.6.1 carries the field along, also in what is not deleted. Then it is about an earlier time.
  return content && live.content !== content ? digestOf(live) === content : undefined;
}

/** `mayReturn`: whether its source may bring it back. */
export const deletionOf = (head: Snapshot, mayReturn: boolean): Snapshot => ({
  ...head,
  deleted: true,
  mayReturn,
  wanted: false,
  content: digestOf(head),
  files: [],
  conflicts: [],
});

/**
 * Whether `after` is an automatic synced update that kept title, metadata, text, and every other file
 * unchanged and only added, renewed, or removed Sowuu's own `said.jsonl`.
 */
export function isSaidOnly(before: Revision, after: Revision): boolean {
  if (before.deleted || after.deleted) return false;
  if (before.kind !== "synced" || after.kind !== "synced") return false;
  if (Boolean(before.origin?.goneUpstream) !== Boolean(after.origin?.goneUpstream)) return false;
  if (before.conflicts.length > 0 || after.conflicts.length > 0) return false;
  const a = before.files.filter((f) => f.path !== SAID);
  const b = after.files.filter((f) => f.path !== SAID);
  if (a.length !== b.length) return false;
  const byPath = new Map(a.map((f) => [f.path, f.hash]));
  return b.every((f) => byPath.get(f.path) === f.hash);
}

export function sameSnapshot(a: Snapshot, b: Snapshot): boolean {
  return (
    (a.minFormat ?? 1) === (b.minFormat ?? 1) &&
    a.deleted === b.deleted &&
    isHeld(a) === isHeld(b) &&
    isWanted(a) === isWanted(b) &&
    (!a.deleted || a.content === b.content) &&
    a.origin?.goneUpstream === b.origin?.goneUpstream &&
    a.origin?.subscription === b.origin?.subscription &&
    isDeepStrictEqual(unknownFields("revision", a), unknownFields("revision", b)) &&
    isDeepStrictEqual(unknownFields("origin", a.origin), unknownFields("origin", b.origin)) &&
    sameFiles(a.files, b.files) &&
    a.conflicts.length === b.conflicts.length &&
    a.conflicts.every((c) => {
      const d = b.conflicts.find((copy) => copy.id === c.id);
      return (
        d?.device === c.device &&
        isDeepStrictEqual(unknownFields("conflict", c), unknownFields("conflict", d)) &&
        sameFiles(c.files, d.files) &&
        sameFiles(c.base, d.base)
      );
    })
  );
}
