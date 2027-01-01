import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Resource } from "@sowuu/sdk";

const PREFIX = "sowuu://";

export interface Reading {
  read: (uri: string) => Promise<Resource | null>;
}

/** The context directory. The skill is a copy in `skills` there. */
export function rootOf(skillDir: string): string {
  const skills = dirname(skillDir);
  if (basename(skills) !== "skills")
    throw new Error("Start the script from `skills` in the context directory");
  return dirname(skills);
}

/** A file in the context must still be at its recorded path when we read it. */
export function realFile(root: string, path: string): string {
  const actual = realpathSync.native(join(root, path));
  if (relative(realpathSync.native(root), actual).replaceAll(sep, "/") !== path) {
    throw new Error(`A link leads elsewhere: ${path}`);
  }
  return actual;
}

function real(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(real(parent), basename(path));
  }
}

/** The part of a path below a directory, with `/`, or null if it is not in there. */
export function within(root: string, path: string): string | null {
  const full = resolve(path.replace(/^~(?=[\\/]|$)/, homedir()));
  for (const [from, to] of [
    [root, full],
    [real(root), real(full)],
  ] as const) {
    const rest = relative(from, to);
    if (rest && !isAbsolute(rest) && rest.split(sep)[0] !== "..") return rest.replaceAll(sep, "/");
  }
  return null;
}

/**
 * The address of the content that somebody means, by its directory, by one of its files, or by an address. One
 * file stays behind a `#`, because some people keep everything in one place.
 */
export async function addressOf(given: string, root: string, { read }: Reading): Promise<string> {
  const [place = "", named] = given.trim().split("#", 2);
  const path = place.startsWith(PREFIX) ? place.slice(PREFIX.length) : within(root, place);
  const parts = path?.split("/").filter(Boolean) ?? [];
  for (let n = parts.length; n >= 3; n--) {
    const head = parts.slice(0, n).join("/");
    // An address has only these, and a file can have more.
    if (!/^[a-z0-9/-]+$/.test(head)) continue;
    const resource = await read(PREFIX + head);
    if (!resource) continue;
    const file = named ?? parts.slice(n).join("/");
    if (!file || file === "index.md") return resource.uri;
    if (!resource.files.some((f) => f.path === file)) {
      throw new Error(`There is no file ${file} in ${resource.dir}`);
    }
    return `${resource.uri}#${file}`;
  }
  throw new Error(
    `There is no content at ${given}. Give the path of its directory, as \`sowuu ls\` prints it`,
  );
}
