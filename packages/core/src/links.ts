import { encodePath } from "./names.ts";

/** Whether two texts name the same thing, for links into the web and for what is in the context. */

/** What somebody adds to a link to learn where a reader came from. */
const TRACKING = /^(?:utm_\w+|fbclid|gclid|msclkid|mc_[ce]id|igshid|spm)$/i;

const hex = (c: string) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`;

/** Decodes percent-encoding without turning encoded delimiters (`%2F`, `%26`, …) into real ones. */
const decodeKeeping = (text: string, reserved: RegExp) => decoded(text).replace(reserved, hex);

/** The same for all ways to write one link. Null for anything that does not lead into the web. */
export function linkKey(link: string): string | null {
  if (!/^https?:\/\//i.test(link) || !URL.canParse(link)) return null;
  const { host, pathname, search, hash } = new URL(link);
  const fields: string[] = [];
  for (const field of search.slice(1).split("&")) {
    const eq = field.indexOf("=");
    const name = decodeKeeping(eq < 0 ? field : field.slice(0, eq), /[&=#%]/g);
    const value = eq < 0 ? null : decodeKeeping(field.slice(eq + 1), /[&=#%]/g);
    if (!name || TRACKING.test(name) || (name === "from" && value?.startsWith("from_"))) continue;
    fields.push(value === null ? name : `${name}=${value}`);
  }
  const query = fields.length ? `?${fields.join("&")}` : "";
  // Some apps have all their pages behind `#/` or `#!`.
  const page = /^#(?:!|\/)/.test(hash) ? decoded(hash) : "";
  const path = pathname
    .split("/")
    .map((segment) => decodeKeeping(segment, /[/?#%]/g))
    .join("/")
    .replace(/\/+$/, "");
  return host.replace(/^www\./, "") + path + query + page;
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text).normalize();
  } catch {
    return text;
  }
}

/** RFC 3492 Bootstring decode for one punycode label (without `xn--`), usable in both Node and browser. */
function decodePunycode(input: string): string | null {
  const output: number[] = [];
  const delim = input.lastIndexOf("-");
  let i = 0;
  if (delim > 0) {
    for (let j = 0; j < delim; j++) {
      const code = input.charCodeAt(j);
      if (code >= 0x80) return null;
      output.push(code);
    }
    i = delim + 1;
  }
  let n = 128;
  let bias = 72;
  let out = 0;
  while (i < input.length) {
    const oldOut = out;
    for (let w = 1, k = 36; ; k += 36) {
      if (i >= input.length) return null;
      const c = input.charCodeAt(i++);
      const digit =
        c >= 48 && c <= 57
          ? c - 22
          : c >= 65 && c <= 90
            ? c - 65
            : c >= 97 && c <= 122
              ? c - 97
              : 36;
      if (digit >= 36) return null;
      out += digit * w;
      const t = k <= bias ? 1 : k >= bias + 26 ? 26 : k - bias;
      if (digit < t) break;
      w *= 36 - t;
    }
    const len = output.length + 1;
    let delta = oldOut === 0 ? Math.floor(out / 700) : Math.floor((out - oldOut) / 2);
    delta += Math.floor(delta / len);
    let k = 0;
    while (delta > 455) {
      delta = Math.floor(delta / 35);
      k += 36;
    }
    bias = k + Math.floor((36 * delta) / (delta + 38));
    n += Math.floor(out / len);
    out %= len;
    if (n > 0x10ffff) return null;
    output.splice(out++, 0, n);
  }
  return String.fromCodePoint(...output);
}

/** Turns punycode labels in `host[:port]` back into Unicode, so IDN links written as Unicode match too. */
function unicodeHost(host: string): string {
  const colon = host.lastIndexOf(":");
  const hasPort = colon > -1 && !host.includes("]");
  const name = hasPort ? host.slice(0, colon) : host;
  const port = hasPort ? host.slice(colon) : "";
  const labels = name
    .split(".")
    .map((label) => (label.startsWith("xn--") ? (decodePunycode(label.slice(4)) ?? label) : label));
  return labels.join(".") + port;
}

/** Encodes non-ASCII and optionally RFC 3986 sub-delims without double-encoding existing `%XX` escapes. */
const encodePreserving = (text: string, strict: boolean) =>
  text
    .split(/(%[0-9A-Fa-f]{2})/)
    .map((part, i) =>
      i % 2 === 1 ? part : strict ? encodeURI(part).replace(/[!'()*]/g, hex) : encodeURI(part),
    )
    .join("");

/** What a text has to contain if it names the link, as one of these. They find too much. */
export function partsOf(key: string): string[] {
  const path = key.replace(/[?#].*$/s, "");
  const slash = path.indexOf("/");
  const host = slash < 0 ? path : path.slice(0, slash);
  const rest = slash < 0 ? "" : path.slice(slash);
  const hosts = [...new Set([host, unicodeHost(host)])];
  const rests = rest
    ? [...new Set([rest, encodePreserving(rest, false), encodePreserving(rest, true)])]
    : [""];
  return [...new Set(hosts.flatMap((h) => rests.map((r) => h + r)))];
}

const escaped = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");

/** Finds where a text names one of the links or addresses. -1 if it does not. */
export function finderOf(keys: Set<string>, addresses: Set<string>): (text: string) => number {
  const hosts = [
    ...new Set(
      [...keys].flatMap((key) => {
        const host = /^[^/?#]*/.exec(key)![0];
        return [host, unicodeHost(host)];
      }),
    ),
  ];
  const link =
    hosts.length > 0 &&
    new RegExp(
      `(?<![\\w.@-])(https?://)?(?:www\\.)?(?:${hosts.map(escaped).join("|")})[^\\s<>"'\`\\[\\]，。！？；：、（）【】《》「」『』“”‘’]*`,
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
