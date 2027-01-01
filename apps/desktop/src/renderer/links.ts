import type { FindLink, Place } from "@sowuu/ui";

/** Names with the same result are the same file on macOS or Windows. */
const fold = (name: string) => name.normalize("NFC").toLowerCase();

/** The address of a file in a resource. Its name can have any character, so it is encoded. */
export const addressOf = (uri: string, file: string): string =>
  file === "" || file === "index.md" ? uri : `${uri}/${file.split("/").map(encode).join("/")}`;
// Parentheses would end a link in Markdown that somebody pastes the address into.
const encode = (name: string) =>
  encodeURIComponent(name).replace(/[()]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);

export function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

type Files = readonly { path: string }[];
interface Names {
  paths: Map<string, string>;
  dirs: Map<string, string>;
  /** Files by the last part of their path, without `.md`. */
  ends: Map<string, string[]>;
}
/** Many texts of one resource ask, such as its notes. */
const known = new WeakMap<Files, Names>();
function namesOf(files: Files): Names {
  let names = known.get(files);
  if (names) return names;
  names = { paths: new Map(), dirs: new Map(), ends: new Map() };
  for (const { path } of files) {
    const folded = fold(path);
    names.paths.set(folded, path);
    for (let at = path.lastIndexOf("/"); at > 0; at = path.lastIndexOf("/", at - 1)) {
      const dir = path.slice(0, at);
      if (names.dirs.has(fold(dir))) break;
      names.dirs.set(fold(dir), dir);
    }
    const end = withoutMd(folded.slice(folded.lastIndexOf("/") + 1));
    const same = names.ends.get(end);
    if (same) same.push(path);
    else names.ends.set(end, [path]);
  }
  known.set(files, names);
  return names;
}
const withoutMd = (path: string) => path.replace(/\.md$/, "");

/** Goes along a relative path. The part that leads out of the resource comes as `up`, a number of levels. */
function follow(from: string[], path: string): { up: number; to: string } {
  const to = [...from];
  let up = 0;
  for (const segment of path.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment !== "..") to.push(segment);
    else if (to.length > 0) to.pop();
    else up++;
  }
  return { up, to: to.join("/") };
}

/** What links in the file `at` of a resource mean, as editors of Markdown directories understand them. */
export function linksIn(uri: string, files: Files, at = "index.md"): FindLink {
  const dir = at.split("/").slice(0, -1);
  const place = (path: string): Place => ({ href: addressOf(uri, path), label: path });
  const exactly = (path: string): string | undefined => {
    const { paths, dirs } = namesOf(files);
    const folded = fold(path);
    const endings = ["", ".md", "/index.md"];
    return endings.map((ending) => paths.get(folded + ending)).find(Boolean) ?? dirs.get(folded);
  };

  const byPath = (path: string): Place[] => {
    const { up, to } = follow(path.startsWith("/") ? [] : dir, path);
    if (up > 0) {
      const around = uri.slice("sowuu://".length).split("/").slice(0, -up);
      const other = [...around, ...to.split("/")].filter(Boolean);
      const [resource, file] = [other.slice(0, 3), other.slice(3).join("/")];
      // Whether something is there shows when it is opened.
      const canBe = resource.length === 3 && resource.every((s) => /^[a-z0-9][a-z0-9-]*$/.test(s));
      return canBe ? [{ href: addressOf(`sowuu://${resource.join("/")}`, file), label: to }] : [];
    }
    // Some editors write paths from the top, but never with dots.
    const fromTop = path.startsWith(".") ? undefined : exactly(follow([], path).to);
    const found = to === "" ? "" : (exactly(to) ?? fromTop);
    return found === undefined ? [] : [place(found)];
  };

  /** The nearest one wins: in the same directory, then from the top, then anywhere. */
  const byName = (name: string): Place[] => {
    const near = [follow(dir, name), follow([], name)].map(({ up, to }) => up === 0 && exactly(to));
    const first = near.find(Boolean);
    if (first) return [place(first)];
    const wanted = withoutMd(fold(follow([], name).to));
    return (namesOf(files).ends.get(wanted.slice(wanted.lastIndexOf("/") + 1)) ?? [])
      .filter((path) => `/${withoutMd(fold(path))}`.endsWith(`/${wanted}`))
      .map(place);
  };

  return (target, by) => {
    if (target === "" || target.startsWith("#")) return undefined;
    if (by === "path" && /^([a-z][a-z\d+.-]*:|\/\/)/i.test(target)) return undefined;
    const find = by === "path" ? byPath : byName;
    // A name can have a `#` itself, but mostly a heading follows.
    const whole = by === "path" ? decoded(target) : target;
    const found = find(whole);
    const isHere = found.some(({ href }) => href === uri || href.startsWith(`${uri}/`));
    if (isHere || !target.includes("#")) return found;
    const file = target.slice(0, target.indexOf("#"));
    return find(by === "path" ? decoded(file) : file);
  };
}
