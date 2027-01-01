import { readFileSync, realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/**
 * A name for a directory of this device that means the same on all of them, so that what belongs to it is found
 * together. The address of a repository is the same everywhere, also in every worktree. Without one, it is the path from
 * the home directory, or one place for all that is temporary. `repository`: its address, if it is known already. The
 * directory can be gone.
 */
export function sharedNameOf(directory: string, repository?: string | null): string {
  const named = repository && nameOf(repository);
  if (named) return named;
  if (!isAbsolute(directory)) return directory;
  const found = repositoryOf(directory);
  const remote = found && remoteOf(found.git);
  return (remote && nameOf(remote)) || fromHome(found?.root ?? directory);
}

/** All that a field can have for this directory: its name, if that is for nothing else, and its path. */
export function namesOfFolder(directory: string): string[] {
  const own = repositoryOf(directory) ? sharedNameOf(directory) : TOGETHER;
  const places = [directory, real(directory)];
  const names = [own, ...places, ...places.map(shortPath)];
  return [...new Set(names)].filter((name) => name !== TOGETHER);
}

function real(directory: string): string {
  try {
    return realpathSync.native(directory);
  } catch {
    return directory;
  }
}

/** Agents make many temporary directories, each for one conversation. Together they are one place. */
const TOGETHER = "/tmp";
const TEMPORARY = [
  "/tmp/",
  "/private/tmp/",
  "/var/folders/",
  "/private/var/folders/",
  tmpdir().replace(/[\\/]+$/, "") + sep,
];

function fromHome(directory: string): string {
  if (TEMPORARY.some((place) => (directory + sep).startsWith(place))) return TOGETHER;
  // The same goes for directories that have the day in their name.
  return shortPath(directory.replace(/[\\/]\d{4}-\d\d-\d\d([\\/].*)?$/, "") || directory);
}

function shortPath(path: string): string {
  const rest = relative(homedir(), path);
  if (rest === "") return "~";
  return rest.startsWith("..") || isAbsolute(rest) ? path : `~/${rest.split(sep).join("/")}`;
}

/** `owner/name`, without the server, and without a password that can be in there. */
function nameOf(address: string): string | null {
  const path = address
    .trim()
    .replace(/^([a-z][a-z\d+.-]*:\/\/)[^/]*@/i, "$1")
    .replace(/^[a-z][a-z\d+.-]*:\/\/[^/]*\//i, "")
    .replace(/^[^/:]+:(?!\/\/)/, "");
  // Then it is not clear where a password ends, or there is no name.
  if (path.includes("@") || path.includes("://")) return null;
  const parts = path
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/, "")
    .split("/")
    .filter(Boolean);
  return parts.length < 2 ? null : parts.slice(-2).join("/");
}

/** The main directory of the repository, also for a worktree, and where Git keeps its own files. */
export function repositoryOf(directory: string): { root: string; git: string } | null {
  for (let at = directory; ; at = dirname(at)) {
    const git = join(at, ".git");
    try {
      if (statSync(git).isDirectory()) return { root: at, git };
      const [, target = ""] = /^gitdir: (.+)/.exec(readFileSync(git, "utf8")) ?? [];
      const [, main] = /^(.+)[\\/]worktrees[\\/][^\\/]+$/.exec(resolve(at, target.trim())) ?? [];
      // Otherwise it is a repository inside another one, which can have this name too.
      if (!main || basename(main) === "modules")
        return { root: at, git: resolve(at, target.trim()) };
      return { root: basename(main) === ".git" ? dirname(main) : main, git: main };
    } catch {
      // There is none here, or the directory is gone.
    }
    if (dirname(at) === at) return null;
  }
}

function remoteOf(git: string): string | null {
  try {
    const config = readFileSync(join(git, "config"), "utf8");
    return /^\[remote "origin"\][^[]*?^\s*url\s*=\s*(.+)$/m.exec(config)?.[1] ?? null;
  } catch {
    return null;
  }
}
