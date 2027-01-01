import { splitMatches } from "@sowuu/core/search";
import type { ResourceSummary } from "@sowuu/sdk";
import { t } from "@sowuu/ui";
import { live } from "./core.svelte.ts";
import { humanizeKind } from "./wording.ts";

/** Names that also appear when the extension is off. */
const PLAIN: Record<string, string> = { note: "Notes", "agent-session": "Conversations" };

/** Names for kinds of content, from the extensions that define them, also when those are off. */
export function kindNames(): (type: string) => string {
  const types = live("knownTypes");
  return (type) => {
    const [kind = "", ...rest] = type.split("/");
    const known = types.data?.find((x) => x.id === kind);
    const name =
      known?.plural ?? known?.title ?? (Object.hasOwn(PLAIN, kind) ? PLAIN[kind] : undefined);
    return [name ? t(name) : humanizeKind(kind), ...rest].join(" / ");
  };
}

/** Names for what the field `device` says, which stays the same when the user changes the name. */
export function deviceNames(): { nameOf: (slug: string) => string; matters: () => boolean } {
  const status = live("status");
  const devices = $derived(status.data?.devices ?? []);
  return {
    // A device that is gone has no other name any more.
    nameOf: (slug) => devices.find((d) => d.slug === slug)?.name ?? slug,
    matters: () => devices.length > 1,
  };
}

/**
 * What tells items with the same title apart: who has a task, or where a session took place. `nameOf`
 * is there if the user has several devices.
 */
export const detailOf = ({ meta }: ResourceSummary, nameOf?: (slug: string) => string): string =>
  [
    ...[meta.assignee, meta.directory && (meta.project ?? meta.directory)]
      .filter((value) => typeof value === "string")
      .map((value) => value.split(/[\\/]/).at(-1)),
    ...(nameOf && typeof meta.device === "string" ? [nameOf(meta.device)] : []),
  ].join(" · ");

/**
 * An excerpt that begins shortly before the first word searched, for a line that is cut at its end. Chinese characters
 * take the space of two letters.
 */
export function near(text: string, words: string): string {
  const parts = split(text, words);
  if (parts[0]?.found || !parts[1]?.found) return text;
  const before = parts[0]!;
  const letters = Array.from(new Intl.Segmenter().segment(before.text), ({ segment }) => segment);
  let room = 24;
  const from = letters.findLastIndex((letter) => (room -= letter > "\u2e7f" ? 2 : 1) < 0) + 1;
  return from > 0
    ? "…" + letters.slice(from).join("").trimStart() + text.slice(before.text.length)
    : text;
}

/** Matching pieces of a text, for marking what was searched. */
export const split = splitMatches;
