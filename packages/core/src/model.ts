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
  /** The item disappeared upstream. */
  goneUpstream?: boolean;
}

/** The complete state of a resource at one point. */
export interface Snapshot {
  kind: Kind;
  deleted: boolean;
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

export function chunksOf(entry: FileEntry): readonly string[] {
  return entry.chunks ?? [entry.hash];
}

export function allFiles(snapshot: Snapshot): FileEntry[] {
  return [...snapshot.files, ...snapshot.conflicts.flatMap((c) => [...c.files, ...c.base])];
}

export function sameFiles(a: readonly FileEntry[], b: readonly FileEntry[]): boolean {
  if (a.length !== b.length) return false;
  const hashes = new Map(a.map((f) => [f.path, f.hash]));
  return b.every((f) => hashes.get(f.path) === f.hash);
}

export function sameSnapshot(a: Snapshot, b: Snapshot): boolean {
  return (
    a.deleted === b.deleted &&
    a.origin?.goneUpstream === b.origin?.goneUpstream &&
    sameFiles(a.files, b.files) &&
    a.conflicts.length === b.conflicts.length &&
    a.conflicts.every((c) => b.conflicts.some((d) => d.id === c.id))
  );
}
