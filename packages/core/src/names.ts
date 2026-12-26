import { createHash, randomBytes } from "node:crypto";

export const URI_PREFIX = "sowuu://";
export const INDEX = "index.md";
export const LIST = "LIST.md";
export const CONFLICTS = "conflicts";

const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
const SEGMENT = /^[a-z0-9][a-z0-9-]{0,99}$/;
// eslint-disable-next-line no-control-regex
const UNSAFE = /[<>:"|?*\\\u0000-\u001f]/;

/** Path of a resource or of a group of resources: lowercase letters, digits and hyphens. */
export function isResourcePath(path: string, minSegments = 3): boolean {
  const segments = path.split("/");
  return (
    segments.length >= minSegments &&
    path.length <= 400 &&
    segments.every((s) => SEGMENT.test(s) && !RESERVED.test(s) && s !== CONFLICTS)
  );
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
  if (!isResourcePath(path, 1)) throw new Error(`Not a valid resource address: ${uri}`);
  return path;
}

/** Sowuu's own settings, such as which extensions run. Only Sowuu itself may write there. */
export function isSystemPath(path: string): boolean {
  return path.split("/")[1] === "system";
}

export function typeOf(path: string): string {
  return path.split("/").slice(1, -1).join("/");
}

export function isWithin(path: string, prefix: string): boolean {
  return prefix === "" || path === prefix || path.startsWith(`${prefix}/`);
}

/** Returns why a file name cannot be stored on every supported system, or null when it can. */
export function fileNameProblem(path: string): string | null {
  if (path.length > 240) return "the path is too long";
  if (path !== path.normalize("NFC")) return "the name is not in Unicode NFC form";
  for (const segment of path.split("/")) {
    if (segment === "" || segment === "." || segment === "..") return "the path is not relative";
    if (UNSAFE.test(segment)) return 'the name contains one of < > : " | ? * \\';
    if (/[. ]$/.test(segment)) return "the name ends with a dot or a space";
    if (RESERVED.test(segment)) return "the name is reserved on Windows";
  }
  return null;
}

/** Turns an upstream file name into one every supported system accepts. */
export function safeFileName(name: string): string {
  const cleaned = name
    .normalize("NFC")
    .replace(new RegExp(UNSAFE, "g"), "_")
    .replace(/\//g, "_")
    .replace(/[. ]+$/, "")
    .slice(0, 120);
  return cleaned === "" || RESERVED.test(cleaned) ? `_${cleaned}` : cleaned;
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
