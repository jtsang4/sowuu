import { readFileSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/**
 * Which project a directory belongs to, so that its conversations are found together. The address of the
 * repository is the same on every device and in every worktree. Without one, it is the path from the home
 * directory, or one place for all that is temporary. `repository` is an address that the agent wrote down itself. The directory can be gone.
 */
export function projectOf(directory: string | null, repository?: string | null): string | null {
  const named = repository && nameOf(repository);
  if (named) return named;
  if (!directory || !isAbsolute(directory)) return directory;
  const found = repositoryOf(directory);
  const remote = found && remoteOf(found.git);
  return (remote && nameOf(remote)) || fromHome(found?.root ?? directory);
}

const TEMPORARY = [
  "/tmp/",
  "/private/tmp/",
  "/var/folders/",
  "/private/var/folders/",
  tmpdir() + sep,
];

function fromHome(directory: string): string {
  // Agents make many of them, each for one conversation. Together they are one place.
  if (TEMPORARY.some((place) => (directory + sep).startsWith(place))) return "/tmp";
  // The same goes for directories that have the day in their name.
  const path = directory.replace(/[\\/]\d{4}-\d\d-\d\d([\\/].*)?$/, "") || directory;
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
function repositoryOf(directory: string): { root: string; git: string } | null {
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
