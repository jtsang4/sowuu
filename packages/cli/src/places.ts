import * as fs from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { INDEX, isAddressPath, isResourcePath, isSpaceName, uriOf } from "@sowuu/core";
import { pathOf, URI_PREFIX } from "@sowuu/core/names";

/**
 * On the command line, content is named by its directory, as everything else there. Its address is for links
 * between content, because the context directory can be somewhere else on another device. Only this process
 * knows the present directory, so it turns one into the other.
 */

/** A program that takes a path from the output passes on the quotes around it, too. */
const unquoted = (text: string) => text.replace(/^"(.*)"$/, "$1");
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
  return below(root, path) ?? below(real(root), real(path));
}

const directory = (path: string) => path.replace(/\/+$/, "").replace(/\/index\.md$/, "");

function directories(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

/** A real path from here wins. Otherwise a short address can begin at the context or at a space. */
function locate(root: string, text: string, prefix = false): string | null {
  if (text.startsWith(URI_PREFIX))
    return directory(text.slice(URI_PREFIX.length).replace(/#.*$/, ""));
  if (isPath(text) || fs.existsSync(text)) {
    const path = within(root, text);
    return path === null ? null : directory(path);
  }

  const path = directory(text.replaceAll(sep, "/").replace(/#.*$/, ""));
  if (!path.includes("/") || !isAddressPath(path)) {
    if (prefix) return path;
    const here = within(root, text);
    return here === null ? null : directory(here);
  }
  const spaces = directories(root).filter(isSpaceName);
  const matches = [path, ...spaces.map((space) => `${space}/${path}`)].filter(
    (candidate) => isResourcePath(candidate) && fs.existsSync(join(root, candidate, INDEX)),
  );
  if (matches.length > 1) {
    throw new Error(
      `${text} is ambiguous. Give the full address: ${matches.map(uriOf).join(" or ")}`,
    );
  }
  if (matches[0]) return matches[0];

  // History and recovery work even when the directory is gone.
  const first = path.slice(0, path.indexOf("/"));
  if (first === "personal" || spaces.includes(first)) return path;
  const here = directory(within(root, text) ?? "");
  return isResourcePath(here) && fs.existsSync(join(root, dirname(here)))
    ? here
    : `personal/${path}`;
}

/** Null if the argument cannot name a resource. */
export function uriAt(root: string, given: string): string | null {
  const path = locate(root, unquoted(given));
  return path && isResourcePath(path) ? uriOf(path) : null;
}

/** The same for anything in there, also a file of a resource. In an address, its name is encoded. */
export function pathIn(root: string, given: string): string | null {
  const text = unquoted(given);
  if (!text.startsWith(URI_PREFIX)) return within(root, text);
  const path = text.slice(URI_PREFIX.length).replace(/#.*$/, "").replace(/\/+$/, "");
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** The same for a part of the context: a type such as `todo`, a directory, or the beginning of an address. */
export function prefixAt(root: string, given: string): string {
  const text = unquoted(given);
  const path = locate(root, text, true);
  if (path === null) throw new Error(`${text} is not in the context directory, ${root}`);
  return path;
}

/** A filter can also contain ordinary text such as a repository name, `acme/shop`. */
export function valueAt(root: string, text: string): string {
  const uri = uriAt(root, text);
  return uri && (isPath(unquoted(text)) || fs.existsSync(join(root, pathOf(uri), INDEX)))
    ? uri
    : text;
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

/** Suggest a neighbour without ever acting on a guess. */
export function nearby(root: string, uri: string): string {
  const path = pathOf(uri);
  const parent = dirname(path).replaceAll(sep, "/");
  const id = basename(path);
  if (isResourcePath(path)) {
    const closest = directories(join(root, parent))
      .filter(
        (name) => isAddressPath(name) && name !== id && Math.abs(name.length - id.length) <= 2,
      )
      .map((name) => ({ name, edits: distance(name, id) }))
      .filter(({ edits }) => edits <= 2)
      .sort((a, b) => a.edits - b.edits)
      .find(({ name }) => fs.existsSync(join(root, parent, name, INDEX)));
    if (closest) return `Did you mean ${uriOf(`${parent}/${closest.name}`)}?`;
  }
  if (parent === "." || dirname(parent) === "personal") {
    const same = directories(join(root, "personal"))
      .filter(
        (type) => isAddressPath(type) && fs.existsSync(join(root, "personal", type, id, INDEX)),
      )
      .map((type) => uriOf(`personal/${type}/${id}`));
    if (same.length) return `Did you mean ${same.join(" or ")}?`;
  }
  return parent === "." ? "See `sowuu ls`" : `See \`sowuu ls ${parent}\``;
}

/** A path as every shell takes it, on Windows too. */
export function shown(path: string): string {
  const plain = unquoted(path).replaceAll(sep, "/");
  return /^[\w@%+=:,./~-]+$/.test(plain) ? plain : `"${plain}"`;
}

/** An argument as a shell has to get it. */
export const quoted = (arg: string): string =>
  /^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`;

/** The directory of the content with an address, as it is printed. */
export const placeOf = (root: string, uri: string): string => shown(join(root, pathOf(uri)));

/** The content at the beginning of each line that `ls` or `search` printed. */
export function urisIn(root: string, output: string): string[] {
  return output.split("\n").flatMap((line) => {
    const text = unquoted(/^(?:"[^"]+"|\S+)/.exec(line)?.[0] ?? "");
    return ((isPath(text) || text.startsWith(URI_PREFIX)) && uriAt(root, text)) || [];
  });
}
