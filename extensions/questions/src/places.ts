import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { shortPath } from "@sowuu/sdk";
import type { Resource } from "@sowuu/sdk";
import { partOf } from "./question.ts";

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

/** The same from any content in it. */
export const rootAbove = ({ dir, uri }: Pick<Resource, "dir" | "uri">): string =>
  dir.slice(0, -decodeURIComponent(uri.slice(PREFIX.length)).length);

/** A file in the context must still be at its recorded path when we read it. */
export function realFile(root: string, path: string): string {
  const actual = realpathSync.native(join(root, path));
  const found = relative(realpathSync.native(root), actual).replaceAll(sep, "/");
  if (found.normalize() !== path.normalize()) {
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
 * What somebody can mean by a path or an address, the likeliest first: where it is in the context directory, and what
 * stands behind a `#`. Only an address is encoded. In a path, a `#` can also belong to a name, such as "Roof #2".
 */
export function meant(given: string, root: string): { path: string; part?: string }[] {
  const text = given.trim();
  if (text.startsWith(PREFIX)) {
    const { place, part } = partOf(text);
    const names = place.slice(PREFIX.length).split("/").filter(Boolean).map(decoded);
    return names.some((name) => name === ".." || /[\\/]/.test(name))
      ? []
      : [{ path: names.join("/"), ...(part !== undefined && { part }) }];
  }
  const all = [
    { path: text },
    ...[...text.matchAll(/#/g)].reverse().map(({ index }) => ({
      path: text.slice(0, index),
      part: text.slice(index + 1),
    })),
  ];
  return all.flatMap(({ path, ...rest }) => {
    const direct = within(root, path)?.normalize();
    const short = existsSync(path) ? null : shortPath(path);
    const inPersonal = direct === "personal" || direct?.startsWith("personal/");
    const below =
      inPersonal && !path.replaceAll(sep, "/").startsWith("personal/") ? direct : (short ?? direct);
    return below ? [{ path: below, ...rest }] : [];
  });
}

function decoded(name: string): string {
  try {
    return decodeURIComponent(name).normalize();
  } catch {
    return name;
  }
}

/** The content at a path, or that has the file there. */
export async function contentAt(
  path: string,
  { read }: Reading,
): Promise<{ resource: Resource; file: string } | null> {
  const parts = path.split("/");
  for (let n = parts.length; n >= 3; n--) {
    const address = PREFIX + parts.slice(0, n).map(encodeURIComponent).join("/");
    const resource = await read(address).catch((error: unknown) => {
      // A file can have a name that no content can have.
      if (n === 3) throw error;
      return null;
    });
    if (resource) return { resource, file: parts.slice(n).join("/") };
  }
  return null;
}

/**
 * The address of the content that somebody means, by its directory, by one of its files, or by an address. One
 * file stays behind a `#`, because some people keep everything in one place.
 */
export async function addressOf(given: string, root: string, reading: Reading): Promise<string> {
  for (const { path, part } of meant(given, root)) {
    const found = await contentAt(path, reading);
    if (!found) continue;
    const { resource } = found;
    const file = part ?? found.file;
    if (!file || file === "index.md") return resource.uri;
    const names = [file.normalize(), decoded(file)];
    const known = resource.files.find((f) => names.includes(f.path));
    if (!known) throw new Error(`There is no file ${file} in ${resource.dir}`);
    return `${resource.uri}#${known.path}`;
  }
  throw new Error(
    `There is no content at ${given}. Give the path of its directory, as \`sowuu ls\` prints it`,
  );
}
