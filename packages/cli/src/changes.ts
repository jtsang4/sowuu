import type {
  ChangeAuthor,
  CollectedChanges,
  FileChange,
  ResourceChange,
  ResourceChanges,
} from "@sowuu/sdk";
import { INDEX } from "@sowuu/core";
import { shown } from "./places.ts";

export const CHANGES_HELP = `
It compares what is here now with what was here then, so whatever changed twenty times is there once. The last line is
the command for the next time. Its mark counts only on this device, and only for the same path.

  sowuu changes                                   what people and agents changed since yesterday
  sowuu changes todo --since 2027-01-31           one type, since the beginning of a day
  sowuu changes ~/sowuu/personal/note/diary       one resource, with everything that differs`;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** What comes from elsewhere must not look like a line of its own, or control the terminal. */
const inLine = (text: string) => text.replace(/[\p{Cc}\u2028\u2029]+/gu, " ");

/** The answer for people and agents. They asked about `path`, which is at the address `prefix`. */
export function describeChanges(found: ResourceChanges, path?: string, prefix?: string): string {
  const { changes, collected, same, more, mark, since, notedFrom } = found;
  const command = (at: string | undefined, from: string) =>
    `sowuu changes ${at ? `${shown(at)} ` : ""}--since ${from}`;
  const lines = [
    ...(notedFrom === undefined
      ? []
      : [
          `Until ${new Date(notedFrom).toLocaleString()}, this device did not note when a change arrived. Before that, this ` +
            "goes by when it was made, so one that arrived late can be missing.",
        ]),
    ...changes.flatMap((change) =>
      describeChange(change, change.uri === `sowuu://${prefix}`, (at) => command(at, since)),
    ),
    ...describeHidden(changes, (at) => command(at, since)),
    ...collected.flatMap((group) => describeCollected(group, command(group.type, since))),
    ...(changes.length + collected.length === 0 ? ["Nothing is different."] : []),
    ...(same > 0
      ? [`${plural(same, "resource")} changed meanwhile, with no difference in the end.`]
      : []),
    more > 0
      ? `${plural(more, "more resource")} changed. Go on: ${command(path, mark)}`
      : `Next time: ${command(path, mark)}`,
  ];
  return lines.join("\n");
}

function describeChange(
  change: ResourceChange,
  isAlone: boolean,
  command: (path: string) => string,
): string[] {
  const { dir, title, files = [], moreFiles = 0, shortened } = change;
  const notes = [
    `${change.change}${describeAuthors(change)}`,
    change.conflicted && "CONFLICT",
    change.gone && "gone at its source",
  ];
  const isUnknown = !change.files && !shortened;
  const isOnlyText = files.length === 1 && moreFiles === 0 && files[0]!.path === INDEX;
  const isNew = change.change === "new" && moreFiles === 0;
  const all = isNew ? `sowuu read ${shown(dir)}` : command(dir);
  const rest = isAlone ? "The rest is in the new files themselves." : `All of it: ${all}`;
  return [
    `${shown(dir)}  ${inLine(title)}  (${notes.filter(Boolean).join(", ")})`,
    ...(isUnknown
      ? ["    What differs is not known, because a version of it is not on this device any more."]
      : []),
    ...files.flatMap((file) => describeFile(file, isOnlyText)),
    ...(moreFiles > 0 ? [`    … ${plural(moreFiles, "more file")}`] : []),
    ...(shortened && change.files ? [`    ${rest}`] : []),
  ];
}

/** Of these, only the title is there. One line for all of them says so. */
function describeHidden(changes: ResourceChange[], command: (path: string) => string): string[] {
  const hidden = changes.find(({ files, shortened }) => shortened && !files);
  if (!hidden) return [];
  return [
    `The texts of what was deleted or came from sources are not shown here. To see one: ${command(hidden.dir)}`,
  ];
}

const nameOf = ({ actor, device }: ChangeAuthor) =>
  [actor && `by ${actor}`, `on ${device ?? "another device"}`].filter(Boolean).join(" ");

function describeAuthors({ by, origin }: ResourceChange): string {
  const source = origin && `from ${[origin.extension, origin.source].filter(Boolean).join("/")}`;
  const text = [source, by.map(nameOf).join(" and ")].filter(Boolean).join(" ");
  return text && ` ${inLine(text)}`;
}

const REASONS = {
  binary: "not text",
  missing: "a version of it is not on this device",
  large: "too large to compare",
};

function describeFile(file: FileChange, isOnlyText: boolean): string[] {
  const { path, change, from, size, reason, added = 0, removed = 0, places = [] } = file;
  const what =
    (from && `was ${from}`) ??
    (reason && `${change}, ${size} bytes, ${REASONS[reason]}`) ??
    (added + removed === 0 && change === "changed"
      ? "only blank lines or the ends of lines"
      : change);
  const lines = places.flatMap((place) => [
    ...place.removed.map((line) => `    - ${inLine(line)}`),
    ...place.added.map((line) => `    + ${inLine(line)}`),
  ]);
  const rest = added + removed - lines.length;
  return [
    ...(isOnlyText && !reason && added + removed > 0 ? [] : [`    ${inLine(path)}  (${what})`]),
    ...lines,
    ...(rest > 0 ? [`    … ${plural(rest, "more line")}`] : []),
  ];
}

function describeCollected(group: CollectedChanges, command: string): string[] {
  const { origin, actor, type, titles } = group;
  const counts = (["new", "changed", "deleted", "back"] as const).flatMap((kind) =>
    group[kind] > 0 ? [`${group[kind]} ${kind}`] : [],
  );
  const source = [origin.extension, origin.source].filter(Boolean).join("/");
  return [
    `${type} from ${source}: ${counts.join(", ")}${actor ? ` by ${inLine(actor)}` : ""}`,
    ...titles.map((title) => `    ${inLine(title)}`),
    `    One by one: ${command}`,
  ];
}
