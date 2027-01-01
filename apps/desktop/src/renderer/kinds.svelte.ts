import type { ResourceSummary } from "@sowuu/sdk";
import { t } from "@sowuu/ui";
import { live } from "./core.svelte.ts";

/** Names that also appear when the extension is off. */
const PLAIN: Record<string, string> = { note: "Notes", "agent-session": "Conversations" };

/** Names for kinds of content, from the extensions that define them or their last known names. */
export function kindNames(): (type: string) => string {
  const types = live("types");
  const knownTypes = live("knownTypes");
  return (type) => {
    const [kind = "", ...rest] = type.split("/");
    const known =
      types.data?.find((x) => x.id === kind) ?? knownTypes.data?.find((x) => x.id === kind);
    const name =
      known?.plural ?? known?.title ?? (Object.hasOwn(PLAIN, kind) ? PLAIN[kind] : undefined);
    return [name ? t(name) : kind, ...rest].join(" / ");
  };
}

/** Singular name for a resource's type, matching the most specific live or last known type. */
export function typeTitle(): (type: string) => string {
  const types = live("types");
  const knownTypes = live("knownTypes");
  return (type) => {
    const match = (list?: { id: string; title: string }[]) =>
      list
        ?.filter((x) => type === x.id || type.startsWith(`${x.id}/`))
        .sort((a, b) => b.id.length - a.id.length)[0];
    const known = match(types.data) ?? match(knownTypes.data);
    if (known) return t(known.title);
    const [kind = ""] = type.split("/");
    return Object.hasOwn(PLAIN, kind) ? t(PLAIN[kind]!) : kind;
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
  const [before, found] = split(text, words);
  if (!found) return text;
  const letters = Array.from(new Intl.Segmenter().segment(before!.text), ({ segment }) => segment);
  let room = 24;
  const from = letters.findLastIndex((letter) => (room -= letter > "\u2e7f" ? 2 : 1) < 0) + 1;
  return from > 0
    ? "…" + letters.slice(from).join("").trimStart() + text.slice(before!.text.length)
    : text;
}

/** Matching pieces of a text, for marking what was searched. */
export function split(text: string, words: string): { text: string; found: boolean }[] {
  if (!words) return [{ text, found: false }];
  const terms = words.split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return text
    .split(new RegExp(`(${terms.join("|")})`, "gi"))
    .map((part, i) => ({ text: part, found: i % 2 === 1 }));
}
