import { encodePath } from "./names.ts";

/** Whether two texts name the same thing, for links into the web and for what is in the context. */

/** What somebody adds to a link to learn where a reader came from. */
const TRACKING = /^(?:utm_\w+|fbclid|gclid|msclkid|mc_[ce]id|igshid|spm)$/i;

/** The same for all ways to write one link. Null for anything that does not lead into the web. */
export function linkKey(link: string): string | null {
  if (!/^https?:\/\//i.test(link) || !URL.canParse(link)) return null;
  const { host, pathname, search, hash } = new URL(link);
  const fields = search
    .slice(1)
    .split("&")
    .filter((field) => {
      const [name = "", value = ""] = field.split("=");
      return name && !TRACKING.test(name) && !(name === "from" && value.startsWith("from_"));
    });
  const query = fields.length ? `?${fields.map(decoded).join("&")}` : "";
  // Some apps have all their pages behind `#/`.
  const page = /^#!?\//.test(hash) ? decoded(hash) : "";
  return host.replace(/^www\./, "") + decoded(pathname).replace(/\/+$/, "") + query + page;
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text).normalize();
  } catch {
    return text;
  }
}

/** What a text has to contain if it names the link, as one of these. They find too much. */
export function partsOf(key: string): string[] {
  const path = key.replace(/[?#].*$/s, "");
  const slash = path.indexOf("/");
  if (slash < 0) return [path];
  return [...new Set([path, path.slice(0, slash) + encodeURI(path.slice(slash))])];
}

const escaped = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");

/** Finds where a text names one of the links or addresses. -1 if it does not. */
export function finderOf(keys: Set<string>, addresses: Set<string>): (text: string) => number {
  const hosts = [...new Set([...keys].map((key) => /^[^/?#]*/.exec(key)![0]))];
  const link =
    hosts.length > 0 &&
    new RegExp(
      `(?<![\\w.@-])(https?://)?(?:www\\.)?(?:${hosts.map(escaped).join("|")})[^\\s<>"'\`\\[\\]]*`,
      "gi",
    );
  // The end of an address is where its name ends. Chinese text goes on without a space.
  const paths = [...addresses].flatMap((path) => [path, encodePath(path)]);
  const address =
    paths.length > 0 &&
    new RegExp(`(?<![\\w-])(?:${[...new Set(paths)].map(escaped).join("|")})(?![\\w-])`);
  return (text) => {
    const at = address ? address.exec(text)?.index : undefined;
    if (at !== undefined) return at;
    if (!link) return -1;
    for (const found of text.matchAll(link)) {
      const whole = found[1] ? found[0] : `https://${found[0]}`;
      if (possible(whole).some((one) => keys.has(linkKey(one) ?? ""))) return found.index;
    }
    return -1;
  };
}

/** A link in a sentence. What follows at once can belong to it or not, such as `)` and `.` or Chinese text. */
function possible(link: string): string[] {
  const all = [link];
  for (const text of [link, /^[\x21-\x7e]*/.exec(link)![0]]) {
    let rest = text;
    all.push(rest);
    for (let i = 0; i < 8 && /[^\p{L}\p{N}/=&%]$/u.test(rest); i++) {
      rest = rest.replace(/.$/su, "");
      all.push(rest);
    }
  }
  return all;
}
