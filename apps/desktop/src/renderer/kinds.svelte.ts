import { t } from "@sowuu/ui";
import { live } from "./core.svelte.ts";

/** `agent-session` reads better as `Agent session`. */
const humanize = (segment: string) =>
  t(segment.charAt(0).toUpperCase() + segment.slice(1).replaceAll("-", " "));

/** Names for kinds of content, from the extensions that define them. */
export function kindNames(): (type: string) => string {
  const types = live("types");
  return (type) => {
    const [kind = "", ...rest] = type.split("/");
    const title = types.data?.find((x) => x.id === kind)?.title;
    return [title ? t(title) : humanize(kind), ...rest].join(" / ");
  };
}

/** Matching pieces of a text, for marking what was searched. */
export function split(text: string, words: string): { text: string; found: boolean }[] {
  if (!words) return [{ text, found: false }];
  const terms = words.split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return text
    .split(new RegExp(`(${terms.join("|")})`, "gi"))
    .map((part, i) => ({ text: part, found: i % 2 === 1 }));
}
