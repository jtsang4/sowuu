import { createHash } from "node:crypto";
import type { ChangeAuthor, ChangeKind } from "@sowuu/sdk";
import { compareFile, markNow, resolveMark } from "./changes.ts";
import { byPath, changedFiles } from "./history.ts";
import { lostText } from "./lines.ts";
import { isPulled, mergeRevisions, sortFiles } from "./merge.ts";
import type { MergeIo } from "./merge.ts";
import type { FileEntry, Revision, Snapshot } from "./model.ts";
import { deletionOf, isHeld, sameSnapshot } from "./model.ts";
import { isWithin, pathOf, typeOf, uriOf } from "./names.ts";
import type { Store } from "./store.ts";

export interface UndoRequest {
  uri?: string;
  version?: string;
  since?: string;
  until?: string;
  prefixes?: string[];
  except?: string[];
  dryRun?: boolean;
  actor?: string;
}
export type UndoOutcome =
  | "reverted"
  | "merged"
  | "conflict"
  | "restored"
  | "deleted"
  | "waiting"
  | "kept"
  | "skipped"
  | "missing"
  | "noop";
export interface UndoItem {
  uri: string;
  dir: string;
  title: string;
  change: ChangeKind;
  outcome: UndoOutcome;
  removed: number;
  added: number;
  lost?: string;
  steps: number;
  by: ChangeAuthor[];
  later?: "kept" | "conflict" | "kept-file" | "deleted";
  written?: number;
  reason?: string;
  revision?: string;
}
export interface UndoResult {
  dryRun: boolean;
  items: UndoItem[];
  counts: Record<Exclude<UndoOutcome, "noop">, number>;
  takeBack?: { dir?: string; revision?: string; since?: string; until?: string };
}

interface MoveRow {
  position: number;
  revision: string;
  time: number;
}
interface Target {
  path: string;
  title: string;
  before: Revision | null;
  end: Revision | null;
  missingBefore: boolean;
  steps: number;
  by: ChangeAuthor[];
  written?: number;
}

const SLUG = /^[a-z0-9-]{1,64}$/;
const STAMP =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})?)?$/;

function parseTime(value: string, end: boolean): number {
  const two = (n: number) => String(n).padStart(2, "0");
  if (/^\d{2}:\d{2}(?::\d{2})?$/.test(value)) {
    const d = new Date();
    return parseTime(
      `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${value}`,
      end,
    );
  }
  const m = STAMP.exec(value);
  if (m) {
    const [, y, mo, dd, hh, mm, ss, ms, zone] = m;
    const frac = ms ? `.${ms.padEnd(3, "0")}` : end ? ".999" : ".000";
    const clock = hh
      ? `${hh}:${mm}:${ss ?? (end ? "59" : "00")}${frac}`
      : end
        ? "23:59:59.999"
        : "00:00:00.000";
    const parsed = new Date(`${y}-${mo}-${dd}T${clock}${zone ?? ""}`);
    if (Number.isFinite(parsed.getTime()) && (zone || parsed.getDate() === Number(dd)))
      return parsed.getTime();
  }
  throw new Error(
    `"${value}" is neither a mark nor a time (YYYY-MM-DD, HH:MM, or YYYY-MM-DDTHH:MM)`,
  );
}

function resolveSpan(store: Store, since: string, until?: string): { base: number; upto: number } {
  const last = store.lastMove();
  const timeAt = (pos: number) =>
    store.db.get<{ time: number }>("SELECT time FROM moves WHERE position = ?", pos)?.time;
  const bound = (value: string, end: boolean) => {
    if (value === "now") return { pos: last };
    const mark = resolveMark(store, value);
    if (mark !== null) return { pos: mark };
    const ms = parseTime(value, end);
    const pos = end
      ? store.db.get<{ pos: number }>(
          "SELECT ifnull(max(position), 0) AS pos FROM moves WHERE time <= ?",
          ms,
        )!.pos
      : store.db.get<{ pos: number }>(
          "SELECT ifnull(max(position), 0) AS pos FROM moves WHERE position < ifnull((SELECT min(position) FROM moves WHERE time >= ?), ?)",
          ms,
          Number.MAX_SAFE_INTEGER,
        )!.pos;
    return { pos, ms };
  };
  const from = bound(since, false);
  const to = until !== undefined ? bound(until, true) : { pos: last };
  const bad =
    (from.ms !== undefined && to.ms !== undefined && to.ms < from.ms) ||
    (from.ms === undefined && to.ms === undefined && to.pos < from.pos) ||
    (from.ms === undefined && to.ms !== undefined && (timeAt(from.pos) ?? -Infinity) > to.ms) ||
    (from.ms !== undefined && to.ms === undefined && (timeAt(to.pos) ?? Infinity) < from.ms);
  if (bad) throw new Error("--until cannot be before --since");
  return { base: from.pos, upto: Math.max(from.pos, to.pos) };
}

function diffStats(store: Store, before: Revision | null, end: Revision) {
  let removed = 0;
  let added = 0;
  const files = changedFiles(
    byPath(before && !before.deleted ? before.files : []),
    byPath(end.deleted ? [] : end.files),
  ).map((c) => {
    const d = compareFile(store.blobs, c, c.before, c.after);
    const places = (d.hunks ?? []).map((h) => ({
      removed: h.lines.filter((l) => l.startsWith("-")).map((l) => l.slice(1)),
      added: h.lines.filter((l) => l.startsWith("+")).map((l) => l.slice(1)),
    }));
    const r = places.reduce((s, p) => s + p.removed.length, 0);
    const a = places.reduce((s, p) => s + p.added.length, 0);
    removed += r;
    added += a;
    return { path: d.file, removed: r, added: a, places };
  });
  return { removed, added, lost: lostText(files)?.text };
}

/** Keeps `ours` (current head) in place on conflict and puts `theirs` (earlier version) in the conflict copy. */
function keepCurrent(snapshot: Snapshot, earlier: Revision, device: string): Snapshot {
  const copy = snapshot.conflicts.at(-1)!;
  const inPlace = new Map(snapshot.files.map((f) => [f.path, f]));
  const displaced: FileEntry[] = [];
  for (const current of copy.files) {
    for (const [p, entry] of inPlace) {
      if (p === current.path || isWithin(p, current.path) || isWithin(current.path, p)) {
        displaced.push(entry);
        inPlace.delete(p);
      }
    }
    inPlace.set(current.path, current);
  }
  return {
    ...snapshot,
    files: sortFiles([...inPlace.values()]),
    conflicts: [
      ...snapshot.conflicts.slice(0, -1),
      { ...copy, id: earlier.id, device, files: sortFiles(displaced) },
    ],
  };
}

function computeOne(
  store: Store,
  { before: A, end: B, missingBefore }: Target,
  head: Revision | null,
  slugOf: (device: string) => string,
  dryRun: boolean,
): { outcome: UndoOutcome; snapshot?: Snapshot; later?: UndoItem["later"]; reason?: string } {
  const has = (r: Revision) => r.files.every((f) => store.blobs.missing(f).length === 0);
  if (!B || !head || missingBefore)
    return { outcome: "missing", reason: "Earlier version is not on this device" };
  if (A && !A.deleted && !has(A))
    return { outcome: "missing", reason: "Content of earlier version is not on this device" };
  if (isPulled(B) || isPulled(head)) {
    if (B.deleted && isHeld(B) && head.deleted) {
      return A && !A.deleted && has(A)
        ? { outcome: "restored", snapshot: { ...A, deleted: false, conflicts: [] } }
        : {
            outcome: "waiting",
            snapshot: { ...head, mayReturn: true, wanted: true },
            reason: "Can return when its source or another device offers it",
          };
    }
    return { outcome: "skipped", reason: "Collected from a source (pause or clear the source)" };
  }
  if (!A || A.deleted) {
    if (B.deleted || head.deleted) return { outcome: "noop" };
    return sameSnapshot(B, head)
      ? { outcome: "deleted", snapshot: deletionOf(head, false) }
      : { outcome: "kept", later: "kept-file", reason: "Created here and edited later; kept" };
  }
  if (B.deleted) {
    if (head.deleted)
      return { outcome: "restored", snapshot: { ...A, deleted: false, conflicts: [] } };
    if (sameSnapshot(head, A) || head.conflicts.some((c) => c.id === A.id))
      return { outcome: "noop" };
    return {
      outcome: "conflict",
      later: "conflict",
      snapshot: {
        ...head,
        conflicts: [
          ...head.conflicts,
          { id: A.id, device: slugOf(A.device), files: A.files, base: [] },
        ],
      },
      reason: "Recreated after deletion; current version stays, earlier version in conflict copy",
    };
  }
  if (sameSnapshot(A, B) || sameSnapshot(head, A) || head.conflicts.some((c) => c.id === A.id))
    return { outcome: "noop" };
  if (head.deleted)
    return { outcome: "kept", later: "deleted", reason: "Deleted later; kept deleted" };
  if (sameSnapshot(B, head))
    return { outcome: "reverted", snapshot: { ...head, files: A.files, conflicts: A.conflicts } };
  if (!has(B)) return { outcome: "missing", reason: "Intermediate version is not on this device" };

  const io: MergeIo = {
    from: "shared",
    read: (entry) => store.blobs.read(entry),
    put: dryRun
      ? (path, content) => ({
          path,
          size: content.length,
          hash: createHash("sha256").update(content).digest("hex"),
        })
      : (path, content) => store.blobs.putFile(path, content),
  };
  const slug = slugOf(A.device);
  const { snapshot: raw } = mergeRevisions(B, head, A, slug, io);
  const conflicted = raw.conflicts.length > head.conflicts.length;
  const snapshot = conflicted ? keepCurrent(raw, A, slug) : raw;
  if (sameSnapshot(head, snapshot)) return { outcome: "noop" };
  return conflicted
    ? {
        outcome: "conflict",
        later: "conflict",
        snapshot,
        reason: "Later edit clashes; current version stays, earlier version in conflict copy",
      }
    : { outcome: "merged", later: "kept", snapshot };
}

const matchesPrefix = (path: string, prefix: string) =>
  isWithin(path, prefix) || (!prefix.includes("/") && isWithin(typeOf(path), prefix));

export async function runUndo(
  store: Store,
  request: UndoRequest,
  nameOf: (device: string) => string | null,
  slugOf: (device: string) => string,
  eachPath: (paths: string[], work: (path: string) => void) => Promise<void>,
): Promise<UndoResult> {
  const { uri, version, since, until, prefixes = [], except = [], dryRun = false, actor } = request;
  if (uri && (since !== undefined || until !== undefined))
    throw new Error("Use either <path> [version] or --since/--until, not both");
  if (!uri && since === undefined) throw new Error("Give <path> [version] or --since <time|mark>");
  const safeSlug = (d: string) => (SLUG.test(slugOf(d)) ? slugOf(d) : SLUG.test(d) ? d : "before");
  const targets: Target[] = [];

  if (uri) {
    const path = pathOf(uri);
    if (!dryRun) store.lookAt(path);
    await store.versions.complete(path);
    const all = store.versions.versions(path);
    if (!all.length) throw new Error(`There is no history at ${uri}`);
    const chosen = version
      ? all.find((v) => v.id === version)
      : (all.find((v) => !v.merged) ?? all[0]);
    if (!chosen) throw new Error("No such revision");
    if (chosen.merged !== null)
      throw new Error("This version only joined two devices' changes; undo one before it");
    const B = store.revision(chosen.id);
    const prev = store.versions.before(path, chosen);
    const A = prev ? store.revision(prev.id) : B?.parent ? store.revision(B.parent) : null;
    targets.push({
      path,
      title: store.row(path)?.title ?? path,
      before: A,
      end: B,
      missingBefore: !A && Boolean(B?.parent),
      steps: 1,
      by: B ? [{ actor: B.actor, device: nameOf(B.device) }] : [],
    });
  } else {
    const { base, upto } = resolveSpan(store, since!, until);
    const wanted = prefixes.map(pathOf);
    const excluded = except.map(pathOf);
    const rows = store.db.all<{ path: string; title: string }>(
      "SELECT DISTINCT m.path, r.title FROM moves m JOIN resources r ON r.path = m.path WHERE m.position > ? AND m.position <= ? AND r.kind != 'system'",
      base,
      upto,
    );
    for (const { path, title } of rows) {
      if (
        (wanted.length && !wanted.some((p) => matchesPrefix(path, p))) ||
        excluded.some((p) => matchesPrefix(path, p))
      )
        continue;
      const moves = store.db.all<MoveRow>(
        "SELECT position, revision, time FROM moves WHERE path = ? AND position > ? AND position <= ? ORDER BY position",
        path,
        base,
        upto,
      );
      const revs = moves
        .map((m) => store.revision(m.revision))
        .filter((r): r is Revision => r !== null);
      const nonMerge = revs.filter((r) => r.merged === null);
      const B = store.revision(moves.at(-1)!.revision);
      const was = store.db.get<MoveRow>(
        "SELECT position, revision, time FROM moves WHERE path = ? AND position <= ? ORDER BY position DESC LIMIT 1",
        path,
        base,
      );
      const first = revs[0];
      const A = was
        ? store.revision(was.revision)
        : first?.parent
          ? store.revision(first.parent)
          : null;
      const by = [
        ...new Map(
          nonMerge.map((r) => [
            JSON.stringify([r.device, r.actor]),
            { actor: r.actor, device: nameOf(r.device) },
          ]),
        ).values(),
      ];
      const written =
        B && B.device !== store.device.id && Math.abs(B.time - moves.at(-1)!.time) > 60_000
          ? B.time
          : undefined;
      targets.push({
        path,
        title,
        before: A,
        end: B,
        missingBefore: (was !== undefined || Boolean(first?.parent)) && !A,
        steps: Math.max(nonMerge.length, 1),
        by,
        ...(written !== undefined && { written }),
      });
    }
  }

  const beforeMark = !dryRun ? markNow(store) : undefined;
  const items: UndoItem[] = [];
  const applied: { dir: string; revision: string }[] = [];
  const runTarget = (target: Target) => {
    const { path, title, before, end, steps, by, written } = target;
    const stats = end ? diffStats(store, before, end) : { removed: 0, added: 0, lost: undefined };
    const change: ChangeKind = !end
      ? "changed"
      : end.deleted
        ? "deleted"
        : !before
          ? "new"
          : before.deleted
            ? "back"
            : "changed";
    let plan: ReturnType<typeof computeOne> | undefined;
    let rev: string | undefined;
    if (dryRun) plan = computeOne(store, target, store.head(path), safeSlug, true);
    else {
      const next = store.apply(
        path,
        (head) => (plan = computeOne(store, target, head, safeSlug, false)).snapshot ?? null,
        actor ?? null,
      );
      if (plan?.snapshot && next)
        applied.push({ dir: store.placeOf(path), revision: (rev = next.id) });
    }
    if (!plan || plan.outcome === "noop") return;
    items.push({
      uri: uriOf(path),
      dir: store.placeOf(path),
      title,
      change,
      outcome: plan.outcome,
      removed: stats.removed,
      added: stats.added,
      ...(stats.lost && { lost: stats.lost }),
      steps,
      by,
      ...(plan.later && { later: plan.later }),
      ...(written !== undefined && { written }),
      ...(plan.reason && { reason: plan.reason }),
      ...(rev && { revision: rev }),
    });
  };
  if (dryRun) for (const t of targets) runTarget(t);
  else {
    const byPathMap = new Map(targets.map((t) => [t.path, t]));
    await eachPath(
      targets.map((t) => t.path),
      (p) => runTarget(byPathMap.get(p)!),
    );
  }
  items.sort(
    (a, b) =>
      b.removed - a.removed ||
      Number(Boolean(b.lost)) - Number(Boolean(a.lost)) ||
      a.dir.localeCompare(b.dir),
  );
  const counts = {
    reverted: 0,
    merged: 0,
    conflict: 0,
    restored: 0,
    deleted: 0,
    waiting: 0,
    kept: 0,
    skipped: 0,
    missing: 0,
  };
  for (const item of items) if (item.outcome !== "noop") counts[item.outcome]++;
  const takeBack =
    !dryRun && applied.length > 0
      ? uri && applied.length === 1
        ? applied[0]!
        : { since: beforeMark!, until: markNow(store) }
      : undefined;
  return { dryRun, items, counts, ...(takeBack && { takeBack }) };
}
