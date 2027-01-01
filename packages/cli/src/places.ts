import * as fs from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { shortPath } from "@sowuu/sdk";
import {
  INDEX,
  isResourcePath,
  isWithin,
  linkPath,
  pathOf,
  URI_PREFIX,
  uriOf,
  visibleName,
} from "@sowuu/core/names";

/**
 * On the command line, content is named by its directory, as everything else there. Its address is for links
 * between content, because the context directory can be somewhere else on another device. Only this process
 * knows the present directory, so it turns one into the other.
 */

/** A program that takes a path from the output passes on the quotes around it, too. */
const unquoted = (text: string) =>
  text.startsWith("'") && text.endsWith("'")
    ? text.slice(1, -1).replaceAll("'\\''", "'")
    : text.replace(/^"(.*)"$/, "$1");
const isPath = (text: string) => isAbsolute(text) || /^(~|\.\.?)([\\/]|$)/.test(text);

/** Where a path leads, also when its end does not exist, as with deleted content. */
function real(path: string): string {
  try {
    return fs.realpathSync.native(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(real(parent), basename(path));
  }
}

/** The absolute path that somebody means. Not every shell replaces `~`, and none does so inside quotes. */
export const pathAt = (text: string): string =>
  resolve(unquoted(text).replace(/^~(?=[\\/]|$)/, homedir()));

/** The part below the context directory, or null if the path is not in there. */
function within(root: string, text: string): string | null {
  const path = pathAt(text);
  const below = (from: string, to: string) => {
    const rest = relative(from, to);
    return isAbsolute(rest) || rest.split(sep)[0] === ".." ? null : rest.replaceAll(sep, "/");
  };
  return (below(root, path) ?? below(real(root), real(path)))?.normalize() ?? null;
}

const SPACE = "personal";
const withoutIndex = (path: string) => path.replace(/\/index\.md$/i, "");
/** What a link names, without the place in its text and the slash at its end. */
const bare = (link: string) => withoutIndex(link.replace(/#.*$/, "").replace(/\/+$/, ""));
/** An address can leave out the space. */
const inSpace = (path: string) => (isWithin(path, SPACE) ? path : `${SPACE}/${path}`);

/**
 * A short address such as `todo/k3f9x2` or `家人/妈妈`, with the space. As in a path, nothing in it is encoded. Null for
 * a path, which begins at the present directory.
 */
function shortAt(root: string, text: string): string | null {
  if (fs.existsSync(text)) return null;
  const address = shortPath(text);
  if (!address) return null;
  // In a directory of the context, a path stays relative also when nothing is there. Otherwise `rm note/plan`,
  // given twice, would delete one page and then another.
  if (
    isWithin(within(root, text) ?? "", SPACE) &&
    !text.replaceAll(sep, "/").startsWith(`${SPACE}/`)
  )
    return null;
  return address;
}

/**
 * The address of the content that somebody means by its directory, by the `index.md` in it, or by an address,
 * also a short one. Null if nothing can be there.
 */
export function uriAt(root: string, given: string): string | null {
  const text = unquoted(given);
  const path = text.startsWith(URI_PREFIX)
    ? linkPath(bare(text))
    : withoutIndex(shortAt(root, text) ?? within(root, text) ?? "");
  return path && isResourcePath(path) ? uriOf(path) : null;
}

/** The same for anything in there, also a file of a resource. In a link, its name is encoded. */
export function pathIn(root: string, given: string): string | null {
  const text = unquoted(given);
  if (!text.startsWith(URI_PREFIX)) return shortAt(root, text) ?? within(root, text);
  const path = text.slice(URI_PREFIX.length).replace(/#.*$/, "").replace(/\/+$/, "");
  try {
    return decodeURIComponent(path).normalize();
  } catch {
    return path;
  }
}

/** The same for a part of the context: a type such as `todo`, a directory, or the beginning of an address. */
export function prefixAt(root: string, given: string): string {
  const text = unquoted(given);
  if (text.startsWith(URI_PREFIX)) return pathOf(bare(text));
  if (!isPath(text)) {
    // A type means the same everywhere, also next to a directory with its name.
    const path = withoutIndex(text.replaceAll(sep, "/").normalize().replace(/\/+$/, ""));
    return path.includes("/") ? inSpace(path) : path;
  }
  const path = within(root, text);
  if (path === null) throw new Error(`${text} is not in the context directory, ${root}`);
  return withoutIndex(path);
}

/** The address of content if a text can only mean that. It can also be ordinary, such as a repository name, `acme/shop`. */
export function contentAt(root: string, text: string): string | null {
  const uri = uriAt(root, text);
  const isMeant = isPath(unquoted(text)) || text.startsWith(URI_PREFIX);
  return uri && (isMeant || fs.existsSync(join(root, pathOf(uri), INDEX))) ? uri : null;
}

export const valueAt = (root: string, text: string): string => contentAt(root, text) ?? text;

/** A folder or a file of this device that is there. Only explicit paths count, so `docs/design.md` stays a word. */
export function folderAt(text: string): string | null {
  return isPath(unquoted(text)) && fs.existsSync(pathAt(text)) ? pathAt(text) : null;
}

function directories(dir: string): string[] {
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map(({ name }) => name.normalize());
  } catch {
    return [];
  }
}

/** The number of edits between two names. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (const letter of a) {
    const next = [row[0]! + 1];
    for (let i = 0; i < b.length; i++) {
      next.push(Math.min(next[i]! + 1, row[i + 1]! + 1, row[i]! + Number(letter !== b[i])));
    }
    row = next;
  }
  return row[b.length]!;
}

/** What to say when nothing is there: content with the same ID or a similar one. Nothing acts on this guess. */
export function nearby(root: string, address: string): string {
  const path = pathOf(address);
  const [parent, id] = [dirname(path), basename(path)];
  const isSimilar = (name: string) => distance(name, id) <= Math.min(2, id.length / 2);
  const found = [
    ...directories(join(root, SPACE)).map((type) => `${SPACE}/${type}/${id}`),
    ...directories(join(root, parent))
      .filter(isSimilar)
      .map((name) => `${parent}/${name}`),
  ].filter((other) => isResourcePath(other) && fs.existsSync(join(root, other, INDEX)));
  if (found.length > 0) return `Did you mean ${found.slice(0, 3).map(uriOf).join(" or ")}?`;
  return isWithin(parent, SPACE) ? `See \`sowuu ls ${shown(parent)}\`` : "See `sowuu ls`";
}

/** A path as every shell takes it, on Windows too. */
export function shown(path: string): string {
  const plain = visibleName(unquoted(path)).replaceAll(sep, "/");
  if (/[$`!]/.test(plain)) return "'" + plain.replaceAll("'", "'\\''") + "'";
  return /^[\w@%+=:,./~-]+$/.test(plain) ? plain : `"${plain}"`;
}

/** An argument as a shell has to get it. */
export const quoted = (arg: string): string =>
  /^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`;

/** A word or a condition in a command that is printed to be copied, as every shell takes it where that is possible. */
export function argument(text: string): string {
  if (/^[\w@%+:,./][\w@%+=:,./~-]*$/.test(text)) return text;
  if (!/["$`!\\]/.test(text)) return `"${text}"`;
  // PowerShell doubles a quote inside quotes.
  return process.platform === "win32" ? `'${text.replaceAll("'", "''")}'` : quoted(text);
}

/** The directory of the content with an address, as it is printed. */
export const placeOf = (root: string, uri: string): string => shown(join(root, pathOf(uri)));

/** The content at the beginning of each line that `ls` or `search` printed. */
export function urisIn(root: string, output: string): string[] {
  return output.split("\n").flatMap((line) => {
    const text = unquoted(/^(?:"[^"]+"|'(?:[^']|'\\'')*'|\S+)/.exec(line)?.[0] ?? "");
    return ((isPath(text) || text.startsWith(URI_PREFIX)) && uriAt(root, text)) || [];
  });
}
