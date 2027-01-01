import { count, t } from "@sowuu/ui";
import { live } from "./core.svelte.ts";

/** What is different since an earlier look. The form is that of `ctx.resources.changes`. */
export interface ResourceChanges {
  /** What people and agents write, in the order in which it last changed. */
  changes: ResourceChange[];
  /** What sources brought in, only counted, because it can be thousands. */
  collected: CollectedChanges[];
  same: number;
  notedFrom?: number;
  recentOnly?: boolean;
  /** How many changes did not fit in this answer. */
  more: number;
  mark: string;
  since: string;
}

export interface ResourceChange {
  uri: string;
  type: string;
  title: string;
  change: "new" | "changed" | "deleted" | "back";
  time: number;
  /** `actor` is null for a file that was edited directly. */
  by: { actor: string | null; device: string | null }[];
  files?: {
    path: string;
    change: "new" | "changed" | "deleted";
    places?: { line: number; removed: string[]; added: string[] }[];
  }[];
}

export interface CollectedChanges {
  actor?: string;
  origin: { extension: string; source?: string };
  type: string;
  new: number;
  changed: number;
  deleted: number;
  back: number;
  titles: string[];
}

/** What somebody saw last: the mark of that answer, or only the time. */
export interface Since {
  mark: string | null;
  time: number;
}

/**
 * What has changed since then, as live data.
 *
 * `sowuu changes` is being built beside this. Until the core has it, the answer is made of the latest changes, which are
 * few. After that, `latest` goes away.
 */
export function changesSince(input: () => Since): { readonly data: ResourceChanges | undefined } {
  const method = "changes" as never;
  const ask = (since: () => string | null) =>
    live<never>(method, () => {
      const mark = since();
      return (mark === null ? null : { since: mark }) as never;
    }) as { data: ResourceChanges | undefined; failed: boolean };
  const day = () => new Date(input().time).toLocaleDateString("sv");
  const exact = ask(() => input().mark ?? day());
  // The core can have forgotten a mark, for example after it was set up again. The day is less exact, and still right.
  const byDay = ask(() => (exact.failed ? day() : null));
  const overview = live("overview");
  const status = live("status");
  const latest = $derived.by((): ResourceChanges | undefined => {
    if (!overview.data || !status.data) return undefined;
    const names = new Map(status.data.devices.map(({ id, name }) => [id, name]));
    const changes = overview.data.latest
      .filter(({ time }) => time >= input().time)
      .map(({ actor, device, ...change }): ResourceChange => {
        const by = [{ actor, device: names.get(device) ?? null }];
        return { ...change, change: "changed", by };
      });
    return { changes, collected: [], same: 0, more: 0, mark: "", since: "", recentOnly: true };
  });
  return {
    get data() {
      if (!exact.failed) return exact.data;
      return byDay.failed ? latest : byDay.data;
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
    for (const line of places.flatMap(({ added }) => added)) {
      const text = isIndex && FIELD.test(line) ? "" : plain(line);
      if (text) return text;
    }
    if (!isIndex) return path.split("/").at(-1)!;
  }
  if (files.some(({ places = [] }) => places.some(({ removed }) => removed.some(plain)))) {
    return t("Something was removed");
  }
  return change === "new" ? t("New") : change === "back" ? t("Brought back") : "";
}

/** How much of each kind, such as "2 new, 4 changed". */
export function amountsOf(numbers: Record<ResourceChange["change"], number>): string {
  return [
    numbers.new > 0 && t("{n} new", { n: count(numbers.new) }),
    numbers.changed > 0 && t("{n} changed", { n: count(numbers.changed) }),
    numbers.back > 0 && t("{n} brought back", { n: count(numbers.back) }),
    numbers.deleted > 0 && t("{n} deleted", { n: count(numbers.deleted) }),
  ]
    .filter(Boolean)
    .join(t(", "));
}
