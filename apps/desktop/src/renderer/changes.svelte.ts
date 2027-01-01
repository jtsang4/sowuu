import type { ChangeCounts, ResourceChange, ResourceChanges } from "@sowuu/sdk";
import { count, t } from "@sowuu/ui";
import { live } from "./core.svelte.ts";

/** What somebody saw last: the mark of that answer, or only the time. */
export interface Since {
  mark: string | null;
  time: number;
}

/** What has changed since then, as live data. */
export function changesSince(input: () => Since): {
  readonly data: ResourceChanges | undefined;
  readonly failed: boolean;
} {
  const ask = (since: () => string | null) =>
    live("changes", () => {
      const mark = since();
      return mark === null ? null : { since: mark };
    });
  const day = () => new Date(input().time).toLocaleDateString("sv");
  const exact = ask(() => input().mark ?? day());
  // The core can have forgotten a mark, for example after it was set up again. The day is less exact, and still right.
  const byDay = ask(() => (exact.failed ? day() : null));
  return {
    get data() {
      return exact.failed ? byDay.data : exact.data;
    },
    get failed() {
      return exact.failed && byDay.failed;
    },
  };
}

/** Programs that act for the person, by the name that they gave. `claude-code` reads better as `Claude Code`. */
const humanize = (actor: string) =>
  actor.replace(/(^|-)([a-z])/g, (_, dash: string, c: string) => (dash && " ") + c.toUpperCase());

/** Who it was, if that is known. */
export function authorOf({ by }: Pick<ResourceChange, "by">): string {
  const actors = by.flatMap(({ actor }) => (actor ? [actor] : []));
  return [...new Set(actors.map((a) => (a === "desktop" ? t("you") : humanize(a))))].join(t(", "));
}

/** The other devices that it came from. */
export const devicesOf = ({ by }: Pick<ResourceChange, "by">, here: string): string[] => [
  ...new Set(by.flatMap(({ device }) => (device && device !== here ? [device] : []))),
];

/** When somebody wrote it, as far as that is known. */
export const writtenAt = ({ written, time }: ResourceChange): number => written ?? time;

/** A field of the frontmatter, or the lines around it. A text says "Breakfast: for two" with a capital. */
const FIELD = /^(---|[a-z][\w-]*:(\s.*)?|\s*-\s+sowuu:.*)$/;
const plain = (line: string) =>
  line
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^[\s#>*+-]+|[*_`]/g, "")
    .trim();

/** What is different, in a few words. The first words that were added say the most. */
export function gistOf({ change, files = [] }: ResourceChange): string {
  if (change === "deleted") return t("Deleted");
  for (const { path, places = [] } of files) {
    const isIndex = path === "index.md";
    let isField = false;
    for (const line of places.flatMap(({ added }) => added)) {
      // A field can have more of them below it, further to the right.
      isField = isIndex && (FIELD.test(line) || (isField && /^\s/.test(line)));
      const text = isField ? "" : plain(line);
      if (text) return text;
    }
    if (!isIndex) return path.split("/").at(-1)!;
  }
  // A field that got another value is no text that somebody removed.
  const isText = (path: string, line: string) => !(path === "index.md" && FIELD.test(line));
  const isLess = files.some(({ path, places = [] }) =>
    places.some(({ removed }) => removed.some((line) => isText(path, line) && plain(line))),
  );
  if (isLess) return t("Something was removed");
  return change === "new" ? t("New") : change === "back" ? t("Brought back") : "";
}

/** How much of each kind, such as "2 new, 4 changed". */
export function amountsOf(numbers: Omit<ChangeCounts, "conflicted">): string {
  return [
    numbers.new > 0 && t("{n} new", { n: count(numbers.new) }),
    numbers.changed > 0 && t("{n} changed", { n: count(numbers.changed) }),
    numbers.back > 0 && t("{n} brought back", { n: count(numbers.back) }),
    numbers.deleted > 0 && t("{n} deleted", { n: count(numbers.deleted) }),
  ]
    .filter(Boolean)
    .join(t(", "));
}
