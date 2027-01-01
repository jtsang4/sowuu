import type { ResourceSummary } from "@sowuu/sdk";
import { t } from "@sowuu/ui";
import { live } from "./core.svelte.ts";

/** A readable name for a folder without a type. */
const humanize = (segment: string) =>
  t(segment.charAt(0).toUpperCase() + segment.slice(1).replaceAll("-", " "));

/** Names that also appear when the extension is off. */
const PLAIN: Record<string, string> = { note: "Notes", "agent-session": "Conversations" };

/** Names for kinds of content, from the extensions that define them. */
export function kindNames(): (type: string) => string {
  const types = live("types");
  return (type) => {
    const [kind = "", ...rest] = type.split("/");
    const known = types.data?.find((x) => x.id === kind);
    const name = known?.plural ?? known?.title ?? PLAIN[kind];
    return [name ? t(name) : humanize(kind), ...rest].join(" / ");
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

/** Matching pieces of a text, for marking what was searched. */
export function split(text: string, words: string): { text: string; found: boolean }[] {
  if (!words) return [{ text, found: false }];
  const terms = words.split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return text
    .split(new RegExp(`(${terms.join("|")})`, "gi"))
    .map((part, i) => ({ text: part, found: i % 2 === 1 }));
}
