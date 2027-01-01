import * as fs from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { INDEX, isResourcePath, uriOf } from "@sowuu/core";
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

/**
 * The address of the content that somebody means by its directory, by the `index.md` in it, or by an address
 * from a link. Null if nothing can be there.
 */
export function uriAt(root: string, given: string): string | null {
  const text = unquoted(given);
  const path = text.startsWith(URI_PREFIX)
    ? text.slice(URI_PREFIX.length).replace(/#.*$/, "").replace(/\/+$/, "")
    : within(root, text)?.replace(new RegExp(`/${INDEX}$`), "");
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
  if (!isPath(text)) return text.replace(URI_PREFIX, "").replace(/\/+$/, "");
  const path = within(root, text);
  if (path === null) throw new Error(`${text} is not in the context directory, ${root}`);
  return path;
}

/** The value of a field. One that refers to other content has its address. */
export const valueAt = (root: string, text: string): string =>
  (isPath(unquoted(text)) && uriAt(root, text)) || text;

/** A path as every shell takes it, on Windows too. */
export function shown(path: string): string {
  const plain = unquoted(path).replaceAll(sep, "/");
  return /^[\w@%+=:,./~-]+$/.test(plain) ? plain : `"${plain}"`;
}

/** An argument as a shell has to get it. */
export const quoted = (arg: string): string =>
  /^[\w@%+=:,./~-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`;

/** The directory of the content with an address, as it is printed. */
export const placeOf = (root: string, uri: string): string => shown(join(root, pathOf(uri)));

/** The content at the beginning of each line that `ls` or `search` printed. */
export function urisIn(root: string, output: string): string[] {
  return output.split("\n").flatMap((line) => {
    const text = unquoted(/^(?:"[^"]+"|\S+)/.exec(line)?.[0] ?? "");
    return ((isPath(text) || text.startsWith(URI_PREFIX)) && uriAt(root, text)) || [];
  });
}
