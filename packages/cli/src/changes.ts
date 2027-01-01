import type {
  AuthoredChange,
  ChangeAuthor,
  ChangeCounts,
  CollectedChanges,
  FileChange,
  ResourceChange,
  ResourceChanges,
} from "@sowuu/sdk";
import { INDEX, uriOf } from "@sowuu/core/names";
import { localDay } from "@sowuu/core/dates";
import { lostText } from "@sowuu/core/lines";
import { AUTHORED_FIRST } from "@sowuu/core/messages";
import type { UndoItem, UndoResult } from "@sowuu/core/undo";
import { shown } from "./places.ts";

export const CHANGES_HELP = `
Changes are grouped by resource, latest first. Use “More” for details and items only counted.
“Next time” starts after everything shown or counted, on this device and path.

  sowuu changes
  sowuu changes note --since 2027-01-31
  sowuu changes ~/sowuu/personal/note/diary`;

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** What comes from elsewhere must not look like a line of its own, or control the terminal. */
export const inLine = (text: string) => text.replace(/[\p{Cc}\u2028\u2029]+/gu, " ");

/** The answer for people and agents. They asked about `path`, which is at the address `prefix`. */
export function describeChanges(found: ResourceChanges, path?: string, prefix?: string): string {
  const { authored = [], changes, collected, rest, same, mark, since, notedFrom } = found;
  const command = (at: string | undefined, from: string) =>
    `sowuu changes ${at ? `${shown(at)} ` : ""}--since ${shown(from)}`;
  const lines = [
    ...(notedFrom === undefined
      ? []
      : [
          `Before ${new Date(notedFrom).toLocaleString()} only edit dates are known. Late arrivals may be missing.`,
        ]),
    ...describeAuthored(authored, (type) => command(type, since)),
    ...changes.flatMap((change) =>
      describeChange(change, !!prefix && change.uri === uriOf(prefix), (at) => command(at, since)),
    ),
    ...describeHidden(changes, (at) => command(at, since)),
    ...collected.flatMap((group) => describeCollected(group, command(group.type, since))),
    ...(authored.length + changes.length + collected.length === 0 ? ["Nothing is different."] : []),
    ...(same > 0 ? [`${plural(same, "resource")} changed and ended up the same.`] : []),
    ...rest.flatMap(({ place, request, ...counts }) => [
      `Not shown in ${shown(place)}: ${describeCounts(counts)}`,
      `    More: ${command(prefix ? path : request.prefix, request.since)}`,
    ]),
    ...(prefix && rest.length > 0 ? [] : [`Next time: ${command(path, mark)}`]),
  ];
  return lines.join("\n");
}

function describeChange(
  change: ResourceChange,
  isAlone: boolean,
  command: (path: string) => string,
): string[] {
  const { dir, title, files = [], moreFiles = 0, shortened } = change;
  const lost = change.change === "changed" ? lostText(files) : null;
  const notes = [
    `${change.change}${describeAuthors(change)}`,
    lost &&
      `${lost.now ? "before" : `${plural(lost.lines, "line")} removed`}: ${inLine(lost.text.slice(0, 80))}`,
    describeDelay(change),
    change.conflicted && "CONFLICT",
    change.gone && "gone at its source",
  ];
  const isUnknown = !change.files && !shortened;
  const isOnlyText = files.length === 1 && moreFiles === 0 && files[0]!.path === INDEX;
  const rest = isAlone ? "Read the new files for the rest." : `More: ${command(dir)}`;
  return [
    `${shown(dir)}  ${inLine(title)}  (${notes.filter(Boolean).join(", ")})`,
    ...(isUnknown ? ["    Cannot compare. A version is missing on this device."] : []),
    ...files.flatMap((file) => describeFile(file, isOnlyText)),
    ...(moreFiles > 0 ? [`    … ${plural(moreFiles, "more file")}`] : []),
    ...(shortened && change.files ? [`    ${rest}`] : []),
  ];
}

/** The same ones as on the first page of the app, in the same order. */
function describeAuthored(all: AuthoredChange[], command: (type: string) => string): string[] {
  const hidden = all.slice(AUTHORED_FIRST);
  return [
    ...(all.length > 0 ? ["Written for the user:"] : []),
    ...all.slice(0, AUTHORED_FIRST).flatMap((change) => {
      const [head = ""] = describeChange(change, false, command);
      return [head, ...(change.begins ? [`    ${inLine(change.begins)}`] : [])];
    }),
    ...(hidden.length > 0
      ? [
          `    ${hidden.length} more. One by one: ${[
            ...new Set(hidden.map(({ type }) => type.split("/")[0]!)),
          ]
            .map(command)
            .join(", ")}`,
        ]
      : []),
  ];
}

/** Of these, only the title is there. One line for all of them says so. */
function describeHidden(changes: ResourceChange[], command: (path: string) => string): string[] {
  const hidden = changes.find(({ files, shortened }) => shortened && !files);
  if (!hidden) return [];
  return [`The text of what was deleted or collected is left out. For one: ${command(hidden.dir)}`];
}

export const describeAuthor = ({ actor, device }: ChangeAuthor) =>
  inLine(
    [actor && actor !== "cli" && `by ${actor}`, `on ${device ?? "another device"}`]
      .filter(Boolean)
      .join(" "),
  );

function describeAuthors({ by, origin }: ResourceChange): string {
  const source = origin && `from ${[origin.extension, origin.source].filter(Boolean).join("/")}`;
  const text = [source, by.map(describeAuthor).join(" and ")].filter(Boolean).join(" ");
  return text && ` ${inLine(text)}`;
}

/** Who reads "since yesterday" takes everything for new, also what a device wrote a week ago without a connection. */
function describeDelay({ time, written }: ResourceChange): string | false {
  if (written === undefined || localDay(written) === localDay(time)) return false;
  return `written ${localDay(written)}, arrived ${localDay(time)}`;
}

const REASONS = {
  binary: "not text",
  missing: "a version of it is not on this device",
  large: "too large to compare",
};

export function fileLabel(path: string, change: string, from?: string): string {
  const verb = from ? "moved" : change === "new" ? "added" : change;
  return inLine(`${verb ? verb + " " : ""}${from ? from + " to " : ""}${path}`);
}

function describeFile(file: FileChange, isOnlyText: boolean): string[] {
  const { path, change, from, size, reason, added = 0, removed = 0, places = [] } = file;
  const detail = reason
    ? `, ${plural(size, "byte")}, ${REASONS[reason]}`
    : added + removed === 0 && change === "changed"
      ? " (only blank lines or the ends of lines)"
      : "";
  const lines = places.flatMap((place) => [
    ...place.removed.map((line) => `    - ${inLine(line)}`),
    ...place.added.map((line) => `    + ${inLine(line)}`),
  ]);
  const rest = added + removed - lines.length;
  return [
    ...(isOnlyText && !reason && added + removed > 0
      ? []
      : [`    ${fileLabel(path, change, from)}${detail}`]),
    ...lines,
    ...(rest > 0 ? [`    … ${plural(rest, "more line")}`] : []),
  ];
}

/** As the lines for single resources say it. */
const describeCounts = (counts: ChangeCounts) =>
  [
    ...(["new", "changed", "deleted", "back"] as const).flatMap((kind) =>
      counts[kind] > 0 ? [`${counts[kind].toLocaleString("en")} ${kind}`] : [],
    ),
    ...(counts.conflicted > 0
      ? [`CONFLICT in ${counts.conflicted.toLocaleString("en")} of them`]
      : []),
  ].join(", ");

function describeCollected(group: CollectedChanges, command: string): string[] {
  const { origin, actor, type, titles } = group;
  const source = [origin.extension, origin.source].filter(Boolean).join("/");
  return [
    `${type} from ${inLine(source)}: ${describeCounts(group)}${actor && actor !== "cli" ? ` by ${inLine(actor)}` : ""}`,
    ...titles.map((title) => `    ${inLine(title)}`),
    `    More: ${command}`,
  ];
}

export function describeUndo({ dryRun, items, counts, takeBack }: UndoResult, cli: string): string {
  if (!items.length) return "Nothing to take back.";
  const summary = [
    counts.reverted && `${counts.reverted} reverted`,
    counts.merged && `${counts.merged} keeping later edits`,
    counts.conflict && `${counts.conflict} with conflicts`,
    counts.restored && `${counts.restored} restored`,
    counts.deleted && `${counts.deleted} deleted`,
    counts.waiting && `${counts.waiting} waiting to return`,
    counts.kept && `${counts.kept} kept`,
    counts.skipped && `${counts.skipped} skipped`,
    counts.missing && `${counts.missing} missing history`,
  ]
    .filter(Boolean)
    .join(", ");
  const head = `${dryRun ? "Dry run — " : ""}${plural(items.length, "page")} (${summary}):`;
  const row = (item: UndoItem) => {
    const notes = [
      item.removed + item.added > 0 ? `-${item.removed}/+${item.added}` : item.change,
      item.lost && `lost: ${inLine(item.lost.slice(0, 80))}`,
      item.steps > 1 &&
        `changed ${item.steps} times in this stretch, cannot separate — check ${cli} history ${shown(item.dir)}`,
      item.later === "kept" && "later edit kept",
      item.later === "conflict" && "later edit clashes (conflict copy)",
      item.written !== undefined && `written ${new Date(item.written).toLocaleString()}`,
      item.reason && item.later !== "conflict" && item.reason,
    ].filter(Boolean);
    return `  ${shown(item.dir)}  ${inLine(item.title)}  (${notes.join(" · ")})`;
  };
  const back = takeBack
    ? takeBack.revision
      ? `Take this back: ${cli} undo ${shown(takeBack.dir!)} ${takeBack.revision}`
      : `Take this back: ${cli} undo --since ${shown(takeBack.since!)} --until ${shown(takeBack.until!)}`
    : null;
  return [head, ...items.map(row), ...(back ? [back] : [])].join("\n");
}
