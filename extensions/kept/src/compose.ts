/**
 * Composes `SourceContent` for a saved copy, maintaining `original/versions.json`,
 * `original/v/<id>.md`, `original/diff.json`, `comments.md`, and deterministic version thinning.
 */
import * as fs from "node:fs";
import { join } from "node:path";
import type { FileContent, Resource, SourceContent, StoredContent, Values } from "@sowuu/sdk";
import { compareDocuments } from "./diff.ts";
import type { DiffReport } from "./diff.ts";
import type { WatchPhase } from "./state.ts";
import { contentHash, makeVersionId, MAX_VERSIONS, thinVersions } from "./versions.ts";
import type { SnapshotOrigin, VersionEntry, VersionManifest } from "./versions.ts";

export type CopyStatus =
  | "ok"
  | "changed"
  | "login-expired"
  | "no-access"
  | "gone"
  | "moved"
  | "unavailable"
  | "error";

export interface KeptDetails {
  service?: string;
  serviceTitle?: string;
  status?: CopyStatus;
  watching?: WatchPhase;
  origin: SnapshotOrigin;
  fetched: string;
  checked: string;
  changed: string;
  versions: number;
  smallEdits: number;
  note?: string;
  error?: string;
  loginCommand?: string;
  movedTo?: string;
}

export function readDetails(meta: Values | undefined): Partial<KeptDetails> {
  if (!meta) return {};
  const nested =
    meta.details && typeof meta.details === "object" && !Array.isArray(meta.details)
      ? (meta.details as Record<string, unknown>)
      : meta;
  const str = (k: string) => (typeof nested[k] === "string" ? nested[k] : undefined);
  const num = (k: string) => (typeof nested[k] === "number" ? nested[k] : undefined);
  const origin = str("origin");
  const status = (str("status") ?? (typeof meta.status === "string" ? meta.status : undefined)) as
    | CopyStatus
    | undefined;
  const watching = (
    meta.checking === "Off"
      ? "stopped"
      : (str("watching") ?? (typeof meta.watching === "string" ? meta.watching : undefined))
  ) as WatchPhase | undefined;
  return {
    service: str("service") ?? (typeof meta.service === "string" ? meta.service : undefined),
    serviceTitle: str("serviceTitle"),
    ...(status && { status }),
    ...(watching && { watching }),
    ...(origin === "fetched" || origin === "handed-in" ? { origin } : {}),
    fetched: str("fetched"),
    checked: str("checked"),
    changed: str("changed"),
    versions: num("versions"),
    smallEdits: num("smallEdits"),
    note: str("note"),
    error: str("error"),
    loginCommand: str("loginCommand"),
    movedTo: str("movedTo"),
  };
}

export interface ExistingResource {
  dir?: string;
  title: string;
  meta: Values;
  body: string;
  files: { path: string; size: number }[];
}

export interface IncomingContent {
  at: string;
  title: string;
  body: string;
  comments: string;
  origin: SnapshotOrigin;
  notes?: string[];
  extraFiles?: Record<string, string>;
}

export interface WatchMeta {
  url: string;
  service: string;
  serviceTitle?: string;
  watching: WatchPhase;
  pinned: boolean;
  checkedAt: string;
  status: CopyStatus;
  error?: string;
  loginCommand?: string;
  movedTo?: string;
}

export interface ComposedCopy {
  content: SourceContent;
  version: VersionEntry;
  diff: DiffReport | null;
  changed: "initial" | "changed" | "small" | "unchanged";
  manifest: VersionManifest;
}

function readDiskFile(dir: string | undefined, rel: string): string | null {
  if (!dir) return null;
  const full = join(dir, rel);
  return fs.existsSync(full) ? fs.readFileSync(full, "utf8") : null;
}

export function readStoredManifest(dir: string | undefined): VersionManifest | null {
  const raw = readDiskFile(dir, "original/versions.json");
  if (!raw) return null;
  try {
    return JSON.parse(raw) as VersionManifest;
  } catch {
    return null;
  }
}

export function readStoredDiff(dir: string | undefined): DiffReport | null {
  const raw = readDiskFile(dir, "original/diff.json");
  if (!raw) return null;
  try {
    return JSON.parse(raw) as DiffReport;
  } catch {
    return null;
  }
}

export function composeSnapshot(
  existing: ExistingResource | null,
  incoming: IncomingContent,
  watch: WatchMeta,
): ComposedCopy {
  const prevManifest = readStoredManifest(existing?.dir);
  const prevVersions = prevManifest?.versions ?? [];
  const prevLatest = prevVersions.at(-1) ?? null;
  const prevDiff = readStoredDiff(existing?.dir);
  const prevBody =
    (prevLatest ? readDiskFile(existing?.dir, prevLatest.file) : null) ?? existing?.body ?? "";
  const prevComments =
    (prevLatest?.commentsFile ? readDiskFile(existing?.dir, prevLatest.commentsFile) : null) ??
    readDiskFile(existing?.dir, "comments.md") ??
    "";

  const hash = contentHash(incoming.body, incoming.comments);
  const prevMeta = existing?.meta ?? {};
  const prevDetails = readDetails(prevMeta);
  const wasUnseen = prevDetails.status === "changed";
  const prevSmallCount = prevDetails.smallEdits ?? 0;

  // Identical content: refresh status/checked metadata without adding a duplicate version.
  if (prevLatest && prevLatest.hash === hash && existing) {
    const manifest: VersionManifest = {
      format: 1,
      url: watch.url,
      versions: prevVersions,
    };
    const nextStatus: CopyStatus = watch.status === "ok" && wasUnseen ? "changed" : watch.status;
    const details: Values = {
      service: watch.service,
      ...(watch.serviceTitle
        ? { serviceTitle: watch.serviceTitle }
        : prevDetails.serviceTitle
          ? { serviceTitle: prevDetails.serviceTitle }
          : {}),
      status: nextStatus,
      watching: watch.watching,
      origin: prevLatest.origin,
      fetched: prevLatest.at,
      checked: watch.checkedAt,
      changed: prevDetails.changed ?? prevLatest.at,
      versions: prevVersions.length,
      smallEdits: prevSmallCount,
      ...(incoming.notes?.length && { note: incoming.notes.join(" ") }),
    };
    const meta: Values = {
      url: watch.url,
      checking: watch.watching === "stopped" || watch.watching === "manual" ? "Off" : "",
      details,
    };
    return {
      content: {
        title: incoming.title || existing.title,
        meta,
        body: existing.body,
        keepsFiles: true,
        ...(incoming.comments ? { files: { "comments.md": incoming.comments } } : {}),
      },
      version: prevLatest,
      diff: prevDiff,
      changed: "unchanged",
      manifest,
    };
  }

  const id = makeVersionId(incoming.at, hash);
  const file = `original/v/${id}.md`;
  const commentsFile = incoming.comments ? `original/v/${id}.comments.md` : undefined;

  let diff: DiffReport | null = null;
  let change: "initial" | "changed" | "small" = "initial";
  let nextDiff: DiffReport | null = prevDiff;
  let unseen = false;
  let smallEdits = 0;
  let changedAt = incoming.at;

  if (existing && prevLatest) {
    diff = compareDocuments(
      { body: prevBody, comments: prevComments },
      { body: incoming.body, comments: incoming.comments },
      { fromVersion: prevLatest.id, toVersion: id, at: incoming.at },
    );
    if (diff.passages.length > 0) {
      change = "changed";
      unseen = true;
      smallEdits = diff.smallEdits.length;
      changedAt = incoming.at;
      nextDiff = diff;
    } else {
      change = "small";
      // Never erase an earlier unread notable change just because a small typo was fixed later.
      unseen = wasUnseen;
      smallEdits = prevSmallCount + Math.max(1, diff.smallEdits.length);
      changedAt = prevDetails.changed ?? prevLatest.at;
      nextDiff =
        wasUnseen && prevDiff
          ? {
              ...prevDiff,
              toVersion: id,
              smallEdits: [...prevDiff.smallEdits, ...diff.smallEdits],
            }
          : diff;
    }
  } else {
    change = "initial";
    unseen = false;
    smallEdits = 0;
    changedAt = incoming.at;
    nextDiff = null;
  }

  const newEntry: VersionEntry = {
    id,
    at: incoming.at,
    title: incoming.title,
    hash,
    file,
    ...(commentsFile && { commentsFile }),
    origin: incoming.origin,
    change,
    ...(change === "small" && { smallEdits: diff?.smallEdits.length ?? 1 }),
  };

  const { kept, dropped } = thinVersions([...prevVersions, newEntry], MAX_VERSIONS);
  const manifest: VersionManifest = {
    format: 1,
    url: watch.url,
    versions: kept,
  };

  const newFiles: Record<string, FileContent> = {
    "original/versions.json": JSON.stringify(manifest, null, 2) + "\n",
    [file]: incoming.body,
    ...(commentsFile && { [commentsFile]: incoming.comments }),
    ...(incoming.comments ? { "comments.md": incoming.comments } : {}),
    ...(nextDiff && { "original/diff.json": JSON.stringify(nextDiff, null, 2) + "\n" }),
    ...incoming.extraFiles,
  };

  // When old middle snapshots were thinned out, replace the file set if all retained files exist
  // locally so dropped snapshots are removed cleanly on every device.
  let keepsFiles = true;
  let files: Record<string, FileContent> = newFiles;
  if (dropped.length > 0 && existing?.dir) {
    const complete: Record<string, FileContent> = { ...newFiles };
    let allPresent = true;
    for (const entry of kept) {
      if (!(entry.file in complete)) {
        const text = readDiskFile(existing.dir, entry.file);
        if (text === null) {
          allPresent = false;
          break;
        }
        complete[entry.file] = text;
      }
      if (entry.commentsFile && !(entry.commentsFile in complete)) {
        const text = readDiskFile(existing.dir, entry.commentsFile);
        if (text === null) {
          allPresent = false;
          break;
        }
        complete[entry.commentsFile] = text;
      }
    }
    if (allPresent) {
      for (const f of existing.files) {
        if (f.path.startsWith("files/") && !(f.path in complete)) {
          const full = join(existing.dir, f.path);
          if (fs.existsSync(full)) complete[f.path] = fs.readFileSync(full);
        }
      }
      files = complete;
      keepsFiles = false;
    }
  }

  const nextStatus: CopyStatus = watch.status === "ok" && unseen ? "changed" : watch.status;
  const details: Values = {
    service: watch.service,
    ...(watch.serviceTitle
      ? { serviceTitle: watch.serviceTitle }
      : prevDetails.serviceTitle
        ? { serviceTitle: prevDetails.serviceTitle }
        : {}),
    status: nextStatus,
    watching: watch.watching,
    origin: incoming.origin,
    fetched: incoming.at,
    checked: watch.checkedAt,
    changed: changedAt,
    versions: kept.length,
    smallEdits,
    ...(incoming.notes?.length && { note: incoming.notes.join(" ") }),
  };

  const meta: Values = {
    url: watch.url,
    checking: watch.watching === "stopped" || watch.watching === "manual" ? "Off" : "",
    details,
  };

  return {
    content: {
      title: incoming.title,
      meta,
      body: incoming.body,
      keepsFiles,
      files,
    },
    version: newEntry,
    diff: nextDiff,
    changed: change,
    manifest,
  };
}

/**
 * Updates only status/error metadata on an existing saved copy so the last good text, comments,
 * and version history remain untouched when login expires, access is denied, or a page moves.
 */
export function composeStatusOnly(
  existing: StoredContent | Resource,
  patch: Partial<WatchMeta>,
): SourceContent {
  const prev = existing.meta;
  const prevDetails = readDetails(prev);
  const nextStatus =
    patch.status !== undefined
      ? patch.status === "ok" && prevDetails.status === "changed"
        ? "changed"
        : patch.status
      : prevDetails.status;
  const nextWatching = patch.watching ?? prevDetails.watching;
  const nextDetails: Values = {
    ...(prevDetails.service && { service: prevDetails.service }),
    ...(patch.serviceTitle
      ? { serviceTitle: patch.serviceTitle }
      : prevDetails.serviceTitle
        ? { serviceTitle: prevDetails.serviceTitle }
        : {}),
    ...(nextStatus !== undefined && { status: nextStatus }),
    ...(nextWatching !== undefined && { watching: nextWatching }),
    ...(prevDetails.origin && { origin: prevDetails.origin }),
    ...(prevDetails.fetched && { fetched: prevDetails.fetched }),
    ...(patch.checkedAt !== undefined
      ? { checked: patch.checkedAt }
      : prevDetails.checked
        ? { checked: prevDetails.checked }
        : {}),
    ...(prevDetails.changed && { changed: prevDetails.changed }),
    ...(prevDetails.versions !== undefined && { versions: prevDetails.versions }),
    ...(prevDetails.smallEdits !== undefined && { smallEdits: prevDetails.smallEdits }),
    ...(prevDetails.note && { note: prevDetails.note }),
    ...(patch.error !== undefined && { error: patch.error }),
    ...(patch.loginCommand !== undefined && { loginCommand: patch.loginCommand }),
    ...(patch.movedTo !== undefined && { movedTo: patch.movedTo }),
  };
  const meta: Values = {
    ...(typeof prev.url === "string" && { url: prev.url }),
    checking: nextWatching === "stopped" || nextWatching === "manual" ? "Off" : "",
    details: nextDetails,
  };
  return {
    title: existing.title,
    meta,
    body: existing.body,
    keepsFiles: true,
  };
}
