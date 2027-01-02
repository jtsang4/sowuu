import type { OverviewChanges } from "@sowuu/core/core";
import { lostText, proseLines } from "@sowuu/core/lines";
import type { ChangeCounts, ResourceChange } from "@sowuu/sdk";
import { count, t } from "@sowuu/ui";
import { live } from "./core.svelte.ts";
import { weekAgo } from "./moments.ts";

/** What somebody saw last: the mark of that answer, or only the time. */
export interface Since {
  mark: string | null;
  time: number;
  /** The latest server change that another device already showed. */
  seq?: number;
  /** False when the remote clock was ahead of this device, so its time is not shown. */
  hasTime?: boolean;
}

/** What has changed since then, as live data. */
export function changesSince(input: () => Since, overview: () => OverviewChanges | null) {
  const key = $derived.by(() => {
    const value = overview();
    return value === null ? null : JSON.stringify(value);
  });
  function ask(since: () => string | null) {
    const mark = $derived(since());
    const seq = $derived(input().seq);
    const request = $derived(
      mark === null || key === null
        ? null
        : {
            since: mark,
            overview: {
              ...(JSON.parse(key) as OverviewChanges),
              ...(seq !== undefined && { lastVisit: true }),
            },
          },
    );
    const answer = live("changes", () => request);
    return {
      get data() {
        return request && answer.answered === request && !answer.failed ? answer.data : undefined;
      },
      get failed() {
        return request !== null && answer.answered === request && answer.failed;
      },
    };
  }
  const day = () =>
    new Date(
      input().seq !== undefined && !input().mark ? weekAgo() : Math.min(input().time, Date.now()),
    ).toLocaleDateString("sv");
  const exact = ask(() => input().mark ?? day());
  const fallback = ask(() => (exact.failed && input().mark ? day() : null));
  return {
    get data() {
      return exact.data ?? fallback.data;
    },
    get byDay() {
      return exact.failed && !!input().mark;
    },
    get failed() {
      return exact.failed && (!input().mark || fallback.failed);
    },
  };
}

/** Programs that act for the person, by the name that they gave. `claude-code` reads better as `Claude Code`. */
const humanize = (actor: string) =>
  actor.replace(/(^|-)([a-z])/g, (_, dash: string, c: string) => (dash && " ") + c.toUpperCase());

/** Who acted, when that is a person or a named program. Transport names like `cli` are left out. */
export function actorName(actor: string | null | undefined): string | null {
  if (!actor || actor === "cli") return null;
  return actor === "desktop" ? t("you") : humanize(actor);
}

/** Who it was, if that is known. */
export function authorOf({ by }: Pick<ResourceChange, "by">): string {
  const names = by.flatMap(({ actor }) => {
    const name = actorName(actor);
    return name ? [name] : [];
  });
  return [...new Set(names)].join(t(", "));
}

/** The devices that changed it, left out when all changes happened here. */
export function devicesOf({ by }: Pick<ResourceChange, "by">, here: string): string[] {
  const names = [...new Set(by.flatMap(({ device }) => (device ? [device] : [])))];
  return names.some((name) => name !== here) ? names : [];
}

/** When somebody wrote it, as far as that is known. */
export const writtenAt = ({ written, time }: ResourceChange): number => written ?? time;

/** A standalone mail or letter greeting line that carries no substance on its own. */
const GREETING =
  /^(?:(?:dear|hi|hey|hello|greetings|good (?:morning|afternoon|evening))\b[^,.:!?\n]{0,60}[,:!]?|(?:你好|您好|嗨|亲爱的|尊敬的|各位)[^,，.。:：!！?？\n]{0,30}[,，:：!！]?)$/i;

/** What is different, in a few words. What was lost is named, so that a small edit doesn't hide it. */
export function gistOf(
  { change, files = [], settled }: ResourceChange & { settled?: boolean },
  onlyNew = false,
): string {
  if (change === "deleted") return t("Deleted");
  const lost = change === "changed" ? lostText(files) : null;
  if (lost?.now) return t("{text} (before: {old})", { text: lost.now, old: lost.text });
  if (lost) {
    return lost.lines > 1
      ? t("Removed {n} lines: {text}", { n: count(lost.lines), text: lost.text })
      : t("Removed: {text}", { text: lost.text });
  }
  const ordered = settled
    ? [...files.filter((f) => f.path !== "index.md"), ...files.filter((f) => f.path === "index.md")]
    : files;
  for (const { path, places = [] } of ordered) {
    const texts = proseLines(
      path,
      places.flatMap(({ added }) => added),
    );
    const text = texts.find((line) => !GREETING.test(line)) ?? texts[0];
    if (text) return text;
  }
  // People know a photo or a PDF by its name. A page has words for that.
  const named = files.find(({ path }) => !/\.(?:md|markdown)$/i.test(path));
  if (named) return named.path.split("/").at(-1)!;
  return change === "new" ? (onlyNew ? "" : t("New")) : change === "back" ? t("Brought back") : "";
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
