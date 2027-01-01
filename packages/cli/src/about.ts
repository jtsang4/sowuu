import * as fs from "node:fs";
import { basename, dirname } from "node:path";
import type { About, Thing, Wrote } from "@sowuu/core/about";
import { localDay } from "@sowuu/core/dates";
import { namesOfFolder } from "@sowuu/core/folder";
import { linkKey } from "@sowuu/sdk";
import { pathOf } from "@sowuu/core/names";
import { inLine, plural } from "./changes.ts";
import { contentAt, folderAt, shown } from "./places.ts";

/** What somebody gives to `sowuu search`: things that they have at hand, and words. */
export function asked(root: string, given: string[]): { things: Thing[]; words: string[] } {
  const things: Thing[] = [];
  const words: string[] = [];
  for (const text of given) {
    if (linkKey(text)) {
      things.push({ link: text });
      continue;
    }
    const content = contentAt(root, text);
    if (content) {
      things.push({ address: pathOf(content) });
      continue;
    }
    const place = folderAt(text);
    if (place && fs.statSync(place).isFile()) {
      // Only its folder is in a field, and the text names the file.
      things.push({ folder: namesOfFolder(dirname(place)) });
      words.push(basename(place));
    } else if (place) things.push({ folder: namesOfFolder(place) });
    else words.push(text);
  }
  return { things, words };
}

const oneLine = (text: string) => inLine(text).replace(/\s+/g, " ").trim();
const plainTitle = (text: string) =>
  oneLine(
    text
      .replace(/^\s*(?:#+|>|[-*])\s+/gm, "")
      .replace(/\*\*|`/g, "")
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1"),
  );

/** Whether a title only repeats the first passage (whole, or truncated with `…`). */
export function repeatsTitle(title: string, text: string | undefined): boolean {
  if (!text) return false;
  const heading = plainTitle(title);
  const first = plainTitle(text);
  if (!heading || !first) return false;
  if (first === heading) return true;
  return heading.endsWith("…") && first.startsWith(heading.slice(0, -1));
}
const two = (n: number) => String(n).padStart(2, "0");
const timeOf = (date: Date) => `${two(date.getHours())}:${two(date.getMinutes())}`;
const day = (time: number) => localDay(time);

/** Each passage is one line, so none of them can look like something that Sowuu says. */
function describePassages({ passages }: Wrote, indent: string): string[] {
  let last = passages[0]?.at && day(Date.parse(passages[0].at));
  return passages.map(({ text, at, times, missing }) => {
    const date = at ? new Date(at) : null;
    const now = date && day(date.getTime());
    const isOther = now !== null && now !== last;
    if (now) last = now;
    const when = date && `${isOther ? `${now} ` : ""}${timeOf(date)}  `;
    const notes = [
      ...(times ? [`×${times}`] : []),
      ...(missing ? [`${missing.toLocaleString("en")} characters left out`] : []),
    ];
    return `${indent}${when ?? ""}${oneLine(text)}${notes.length ? ` (${notes.join(", ")})` : ""}`;
  });
}

const firstDay = ({ passages, updated }: Wrote) =>
  day(passages[0]?.at ? Date.parse(passages[0].at) : updated);

const UNKNOWN = "Sent in the user's name, by them or by a program (the source does not say)";

/** Below a resource that a search found by its words. */
export const describeWrote = (wrote: (Wrote & { more?: number })[]): string[] =>
  wrote.flatMap((place) => [
    `    ${place.by ? UNKNOWN : "The user wrote"}, ${firstDay(place)}:`,
    ...describePassages(place, "      "),
    ...(place.more ? [`      (${place.more} older left out)`] : []),
  ]);

/** `again`: the command that gave this answer. */
export function describeAbout(found: About, again: string, hasFolder: boolean): string {
  const { itself, wrote, left, shortened, others, othersCount } = found;
  const head = (r: { dir: string; title: string }, rest = "") =>
    `${shown(r.dir)}  ${oneLine(r.title)}${rest}`;
  const places = (by: Wrote["by"]) =>
    wrote
      .filter((place) => place.by === by)
      .flatMap((place) => [
        repeatsTitle(place.title, place.passages[0]?.text)
          ? `${shown(place.dir)}  (${firstDay(place)})`
          : head(place, `  (${firstDay(place)})`),
        ...describePassages(place, "    "),
      ]);
  const sections: [string, string[]][] = [
    ["Kept here:", itself.map((r) => head(r))],
    ["The user wrote, the latest place first (pasted text can be in it):", places(undefined)],
    [`${UNKNOWN}:`, places("unknown")],
    [
      hasFolder ? "Also belongs to it:" : "Also names it:",
      others.flatMap((r) => [
        head(r, `  (${day(r.updated)})`),
        ...(r.snippet
          ? [`    ${r.method === "recognised" ? "(OCR) " : ""}${oneLine(r.snippet)}`]
          : []),
        ...(r.latest ? [`    ${r.latest.path}  ${oneLine(r.latest.text)}`] : []),
      ]),
    ],
  ];
  const until = left && day(left.latest);
  const rest = [
    ...(shortened ? [`Shortened: ${plural(shortened, "long passage")}.`] : []),
    ...(left
      ? [
          `Left out: ${plural(left.passages, "passage")} of the user until ${until}. A ban or a decision can be among them.`,
          `See them: ${again} --until ${until}, or add a word. \`said.jsonl\` in each directory has all of them.`,
        ]
      : []),
    ...(others.length < othersCount
      ? [
          `Also left out: ${othersCount - others.length} more that name it. See them with --limit ${othersCount}.`,
        ]
      : []),
  ];
  return [
    ...sections
      .filter(([, lines]) => lines.length > 0)
      .map(([title, lines]) => [title, ...lines].join("\n")),
    rest.length > 0 ? rest.join("\n") : "All of it is shown.",
  ].join("\n\n");
}
