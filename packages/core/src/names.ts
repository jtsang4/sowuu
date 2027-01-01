import { createHash, randomBytes } from "node:crypto";
import type { Reason } from "./messages.ts";
import { REASONS } from "./messages.ts";

export const URI_PREFIX = "sowuu://";
export const INDEX = "index.md";
export const LIST = "LIST.md";
export const CONFLICTS = "conflicts";
/** In the context directory, next to the spaces. Extensions keep their instructions for agents there. */
export const SKILLS = "skills";

/** Windows also reserves the superscript digits, and ignores what follows a dot. */
const RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[0-9¹²³]) *(\..*)?$/i;
const SEGMENT = /^[a-z0-9][a-z0-9-]{0,99}$/;
// eslint-disable-next-line no-control-regex
const UNSAFE = /[<>:"|?*\\\u0000-\u001f]/;

/** A path, or a part of one, that has only lowercase letters, digits and hyphens. */
export function isAddressPath(path: string): boolean {
  return (
    path.length <= 400 &&
    path.split("/").every((s) => SEGMENT.test(s) && !RESERVED.test(s) && s !== CONFLICTS)
  );
}

/** The complete path of a resource: `<space>/<type>/<id>`. */
export function isResourcePath(path: string): boolean {
  const segments = path.split("/");
  return segments.length >= 3 && segments[0] !== SKILLS && isAddressPath(path);
}

/** The first segment of every path, and so the name of a directory. */
export function isSpaceName(name: string): boolean {
  return !name.includes("/") && name !== SKILLS && isAddressPath(name);
}

export function uriOf(path: string): string {
  return URI_PREFIX + path;
}

/** Accepts `sowuu://space/type/id`, with or without prefix, fragment or trailing slash. */
export function pathOf(uri: string): string {
  const path = uri
    .replace(/^sowuu:\/\//, "")
    .replace(/#.*$/, "")
    .replace(/\/+$/, "");
  if (!isAddressPath(path)) throw new Error(`Not a valid resource address: ${uri}`);
  return path;
}

/** Sowuu's own settings, such as which extensions run. Only Sowuu itself may write there. */
export function isSystemPath(path: string): boolean {
  return path.split("/")[1] === "system";
}

/** Requests to stop automatic work and confirmations from the devices that stopped. */
export function isPause(path: string): boolean {
  return path.startsWith("personal/system/pause/") || path.startsWith("personal/system/paused/");
}

export function typeOf(path: string): string {
  return path.split("/").slice(1, -1).join("/");
}

export function isWithin(path: string, prefix: string): boolean {
  return prefix === "" || path === prefix || path.startsWith(`${prefix}/`);
}

/** Returns why a file name cannot be stored on every supported system, or null when it can. */
export function fileNameProblem(path: string): Reason | null {
  if (path.length > 240) return REASONS.long;
  if (path !== path.normalize("NFC")) return REASONS.form;
  for (const segment of path.split("/")) {
    if (segment === "" || segment === "." || segment === "..") return REASONS.relative;
    if (UNSAFE.test(segment)) return REASONS.character;
    if (/[. ]$/.test(segment)) return REASONS.end;
    if (RESERVED.test(segment)) return REASONS.windows;
  }
  return null;
}

/** The same, for a file that would not count as content once it is on the disk. */
export function contentNameProblem(path: string): Reason | null {
  const segments = path.split("/");
  if (segments.some(isIgnored)) return REASONS.ignored;
  if (fold(segments[0] as string) === CONFLICTS) return REASONS.conflicts;
  return fileNameProblem(path);
}

/** Names with the same result are the same file on macOS or Windows. */
export function fold(name: string): string {
  return name.normalize("NFC").toLowerCase();
}

/** Decides which files can exist side by side on every supported system. */
export class NameSet {
  readonly #names = new Map<string, { name: string; isFile: boolean }>();

  /** Adds a file, or returns why it cannot exist next to those added before. */
  add(path: string): Reason | null {
    const segments = path.split("/");
    const keys = segments.map((_, i) => fold(segments.slice(0, i + 1).join("/")));
    for (const [i, key] of keys.entries()) {
      const known = this.#names.get(key);
      if (!known) break;
      if (known.name !== segments[i]) return REASONS.twin;
      if (known.isFile || i === segments.length - 1) return REASONS.directory;
    }
    for (const [i, key] of keys.entries()) {
      this.#names.set(key, { name: segments[i] as string, isFile: i === segments.length - 1 });
    }
    return null;
  }
}

/** How each file and directory of a set is spelled, by its folded path. */
export type Spelling = Map<string, string>;

export function spellingOf(paths: Iterable<string>): Spelling {
  const spelling: Spelling = new Map();
  for (const path of paths) spell(path, (key, name) => (spelling.set(key, name), name));
  return spelling;
}

/** Changes the case of names in a path. `choose` gets the folded path of each one. */
export function spell(path: string, choose: (key: string, name: string) => string): string {
  const segments = path.split("/");
  return segments
    .map((name, i) => choose(fold(segments.slice(0, i + 1).join("/")), name))
    .join("/");
}

/** Turns an upstream file name into one every supported system accepts. */
export function safeFileName(name: string): string {
  let cleaned = name
    .normalize("NFC")
    .replace(new RegExp(UNSAFE, "g"), "_")
    .replace(/\//g, "_")
    .slice(0, 120)
    .replace(/[. ]+$/, "");
  if (cleaned === "" || RESERVED.test(cleaned) || isIgnored(cleaned)) cleaned = `_${cleaned}`;
  // Some endings mark temporary files, whatever comes before them.
  return isIgnored(cleaned) ? `${cleaned}_` : cleaned;
}

/** An ID for any text. The same text always gives the same one, and similar texts differ. */
export function safeId(text: string): string {
  if (SEGMENT.test(text) && !RESERVED.test(text) && text !== CONFLICTS) return text;
  const hash = createHash("sha256").update(text).digest("hex").slice(0, 10);
  return `${slug(text)}-${hash}`;
}

export function slug(text: string, fallback = "x"): string {
  const s = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return s === "" ? fallback : s;
}

const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";

/** Random lowercase ID. Offline devices create IDs independently, so they cannot be sequential. */
export function randomId(length: number): string {
  return Array.from(randomBytes(length), (b) => ALPHABET[b & 31]).join("");
}

/** Files Sowuu never treats as content: editor leftovers, system litter and hidden files. */
export function isIgnored(name: string): boolean {
  return (
    name.startsWith(".") ||
    name.endsWith("~") ||
    /\.(tmp|swp|swx|crdownload|part)$/i.test(name) ||
    /^(Thumbs\.db|desktop\.ini)$/i.test(name)
  );
}
