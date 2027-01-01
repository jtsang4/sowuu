import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, isAbsolute, join, resolve } from "node:path";
import { within } from "./places.ts";
import { sowuu } from "./program.ts";
import type { Means } from "./question.ts";

const ENDINGS = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];

/**
 * Everybody has what comes with macOS or Windows, and some of it sounds like a means, such as `mail` and `write`. It
 * counts only with its full path. On Linux, the same directories hold what the person installed.
 */
const OF_SYSTEM: RegExp | undefined = {
  darwin: /^\/(usr\/)?s?bin$/,
  win32: /^[a-z]:\\windows(\\|$)/i,
}[process.platform as string];

/** Other devices write into the context directory, so nothing in there is a program of this computer. */
function isProgram(file: string, root: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    // Windows starts no scripts for other shells, such as those that come with Git.
    if (process.platform === "win32" && !/\.(exe|cmd|bat|com)$/i.test(file)) return false;
    return isAbsolute(file) && statSync(file).isFile() && within(root, file) === null;
  } catch {
    return false;
  }
}

function findProgram(name: string, root: string): string | undefined {
  const path = name.replace(/^~(?=[\\/])/, homedir());
  const dirs = (process.env.PATH ?? "")
    .split(delimiter)
    .filter((dir) => dir && !OF_SYSTEM?.test(resolve(dir)));
  const files = /[\\/]/.test(path) ? [path] : dirs.map((dir) => join(dir, path));
  return files
    .flatMap((file) => ENDINGS.map((ending) => file + ending))
    .find((file) => isProgram(file, root));
}

/** The skills and connections of the agents here. Sowuu knows their names and never reads how they log in. */
async function ofAgents(): Promise<string[]> {
  const { skills, connectors } = JSON.parse(await sowuu(["--json", "agents", "tools"])) as {
    skills: { name: string }[];
    connectors: string[];
  };
  return [...skills.map(({ name }) => name), ...connectors];
}

const isNamed = (name: string) => (other: string) => other.toLowerCase() === name.toLowerCase();

/** What somebody names as the program for a step, or null if it is not on this device. */
export async function findMeans(given: string, root: string): Promise<Means | null> {
  const words = given.replaceAll(/[`"']/g, "").trim().split(/\s+/);
  // Some add what it does, such as `mail send`, and a path can have spaces.
  const names = words.map((_, i) => words.slice(0, words.length - i).join(" ")).filter(Boolean);
  for (const name of names) {
    const path = findProgram(name, root);
    if (path) return { name: basename(name), path };
  }
  const tools = await ofAgents().catch(() => []);
  const name = names.flatMap((n) => tools.filter(isNamed(n)))[0];
  return name ? { name } : null;
}

/** Where it is now, or null if nobody finds it. */
export async function stillHere({ name, path }: Means, root: string): Promise<Means | null> {
  if (!path) return (await ofAgents().catch(() => [])).some(isNamed(name)) ? { name } : null;
  // Some version managers give each session a directory of its own.
  const now = isProgram(path, root) ? path : findProgram(name, root);
  return now ? { name, path: now } : null;
}
