import { caseFold } from "unicode-case-folding";
import confusables from "unicode-confusables/data/confusables.json" with { type: "json" };
import type { Reason } from "./messages.ts";
import { REASONS } from "./messages.ts";

export const URI_PREFIX = "sowuu://";
export const INDEX = "index.md";
export const LIST = "LIST.md";
export const CONFLICTS = "conflicts";
/** Beside the page of a synced resource: which of its words are those of the user. */
export const SAID = "said.jsonl";
/** In the context directory, next to the spaces. Extensions keep their instructions for agents there. */
export const SKILLS = "skills";

/** Windows also reserves the superscript digits, and ignores what follows a dot. */
const RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[0-9¹²³]) *(\..*)?$/i;
const SEGMENT = /^[a-z0-9][a-z0-9-]{0,99}$/;
// eslint-disable-next-line no-control-regex
const UNSAFE = /[<>:"|?*\\\u0000-\u001f]/;

/** Space names and format 1 addresses remain readable by the first release. */
export const legacy = (path: string) => path.split("/").every((s) => SEGMENT.test(s));

const bytes = new TextEncoder();
const control = /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u;

export const visibleName = (name: string) =>
  name.replace(
    new RegExp(control, "gu"),
    (c) => `U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`,
  );

/** Names as entered, before encoding them for a link. */
export function nameProblem(name: string): Reason | null {
  if (!name || name === "." || name === "..") return REASONS.relative;
  if (name.includes("/")) return REASONS.slash;
  if (control.test(name) || !name.isWellFormed()) return REASONS.control;
  if (Array.from(name).length > 100 || bytes.encode(name).length > 255) return REASONS.segment;
  if (addressKey(name) === CONFLICTS) return REASONS.conflicts;
  if ([INDEX, "list.md"].includes(addressKey(name))) return REASONS.generated;
  if (isIgnored(name)) return REASONS.ignored;
  return fileNameProblem(name);
}

/**
 * A folder for what somebody called "Did she call?" or "Roof 24/7". It keeps their words and leaves out only
 * what some system cannot store. Empty when nothing is left.
 */
export function folderName(title: string): string {
  let name = title
    .normalize()
    .toWellFormed()
    .replace(new RegExp(control, "gu"), " ")
    .replace(/(?<=[\p{L}\p{N}])[<>:"|?*\\/]+(?=[\p{L}\p{N}])/gu, "-")
    .replace(/[<>:"|?*\\/]/g, "")
    .replace(/\s+/g, " ")
    .replace(/^[. ]+/, "");
  const letters = Array.from(name).slice(0, 90);
  while (bytes.encode(letters.join("")).length > 240) letters.pop();
  name = letters.join("").replace(/[. ]+$/, "");
  // What is left can still mean something else, such as "aux" or "conflicts".
  return (name && [name, `_${name}`, `${name}_`].find((n) => !nameProblem(n))) || "";
}

export function addressProblem(path: string): Reason | null {
  if (path.length > 400) return REASONS.long;
  for (const part of path.split("/")) {
    const reason = nameProblem(part);
    if (reason) return reason;
  }
  return null;
}

export const isAddressPath = (path: string) => !addressProblem(path);

export function isResourcePath(path: string): boolean {
  const parts = path.split("/");
  return (
    parts.length >= 3 &&
    isSpaceName(parts[0]!) &&
    !addressProblem(path) &&
    (parts[1] === "system" || addressKey(parts[1]!) !== "system")
  );
}

export function isSpaceName(name: string): boolean {
  return SEGMENT.test(name) && name !== SKILLS && !nameProblem(name);
}

/** Parentheses too, because they would end a link in Markdown that somebody pastes an address into. */
export function encodePath(path: string): string {
  return path
    .split("/")
    .map((part) =>
      encodeURIComponent(part).replace(
        /[!'()*]/g,
        (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase(),
      ),
    )
    .join("/");
}

export function uriOf(path: string): string {
  return URI_PREFIX + encodePath(path.normalize());
}

/** Only links have escapes and fragments. A path such as "May #2" is literal. */
export function linkPath(uri: string): string | null {
  const raw = uri.slice(URI_PREFIX.length).split("#")[0]!.replace(/\/+$/, "");
  if (/%2f/i.test(raw)) return null;
  try {
    const path = decodeURIComponent(raw).normalize();
    return isAddressPath(path) ? path : null;
  } catch {
    return null;
  }
}

export function pathOf(uri: string): string {
  const path = uri.startsWith(URI_PREFIX) ? linkPath(uri) : uri.normalize().replace(/\/+$/, "");
  if (!path || !isAddressPath(path))
    throw new Error(`Not a valid resource address: ${visibleName(uri)}`);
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

/** Existing snapshots and pending writes key files inside a resource by this spelling. */
export function fold(name: string): string {
  return name.normalize().toLowerCase();
}

/** Resource addresses keep case. Check full Unicode folding before putting two of them on disk. */
export function addressKey(name: string): string {
  if (/^[\x20-\x7e]*$/.test(name)) return name.toLowerCase();
  return caseFold(name.normalize()).normalize();
}

/** For warnings only. Visually similar names still have different addresses. */
export function appearance(name: string): string {
  const map: Record<string, string> = confusables;
  return Array.from(name.normalize("NFD"))
    .map((c) => map[c] ?? c)
    .join("")
    .replace(/\p{Default_Ignorable_Code_Point}/gu, "");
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
  const hash = process.getBuiltinModule("node:crypto").hash("sha256", text).slice(0, 10);
  return `${slug(text)}-${hash}`;
}

/**
 * The directory of a device. Nobody typed this path, so older devices can read it wherever the name has
 * something in common with the original addresses. Only others, such as 茶庄, stay as they are.
 */
export function deviceSlug(name: string): string {
  return [slug(name, ""), folderName(name)].find((n) => n && !nameProblem(n)) ?? "device";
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
  return Array.from(crypto.getRandomValues(new Uint8Array(length)), (b) => ALPHABET[b & 31]).join(
    "",
  );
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
