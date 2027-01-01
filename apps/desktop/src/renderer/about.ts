import type { About, Thing, Wrote } from "@sowuu/core/about";
import type { Passage } from "@sowuu/core/fit";
import { linkKey } from "@sowuu/core/links";
import { linkPath, URI_PREFIX } from "@sowuu/core/names";
import type { ResourceSummary } from "@sowuu/sdk";

/** What somebody pasted into a search: links and addresses, and the words beside them. */
export function askedIn(text: string): { things: Thing[]; query: string } {
  const things: Thing[] = [];
  const words: string[] = [];
  for (const part of text.split(/\s+/)) {
    const address = part.startsWith(URI_PREFIX) ? linkPath(part) : null;
    if (address) things.push({ address });
    else if (linkKey(part)) things.push({ link: part });
    else words.push(part);
  }
  return { things, query: words.join(" ") };
}

/** Much text, such as a pasted one, shows only how it begins. */
const BEGINNING = 160;
export const beginningOf = (text: string): string =>
  text.length > BEGINNING ? `${text.slice(0, BEGINNING).toWellFormed().trimEnd()}…` : text;

const plain = (text: string) => text.replace(/\s+/g, " ").trim();

/** Whether a title only repeats the words, as that of a conversation repeats its first message. */
export const isTitleOf = (title: string, text: string): boolean =>
  plain(text).startsWith(plain(title).replace(/…$/, ""));

/** What stands for all that somebody wrote in one place: where they named what this is about. */
export const mainOf = ({ passages }: Wrote): string =>
  (passages.find(({ isNaming }) => isNaming) ?? passages[0])?.text ?? "";

export type Found = ResourceSummary & { snippet?: string; by?: "user" | "unknown" };

/** One row for each resource: what was asked for, then where the user wrote about it, then what else names it. */
export function rowsOf({ itself, wrote, others }: About): Found[] {
  const rows = new Map<string, Found>(itself.map((item) => [item.uri, item]));
  const surely = wrote.toSorted((a, b) => Number(!!a.by) - Number(!!b.by));
  for (const place of surely) {
    if (rows.has(place.uri)) continue;
    const { passages, by = "user", ...item } = place;
    const isNew = ({ text }: Passage) => !isTitleOf(item.title, text);
    // The title shows its own message already, so the row has room for what followed.
    const shown = passages.find((p) => p.isNaming && isNew(p)) ?? passages.find(isNew);
    rows.set(place.uri, { ...item, by, snippet: beginningOf(shown?.text ?? "") });
  }
  for (const item of others) if (!rows.has(item.uri)) rows.set(item.uri, item);
  return [...rows.values()];
}
