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

interface ToolList {
  names: string[];
  more: number;
}
const isToolList = (v: unknown): v is ToolList =>
  typeof v === "object" &&
  v !== null &&
  Array.isArray((v as ToolList).names) &&
  (v as ToolList).names.every((n) => typeof n === "string") &&
  typeof (v as ToolList).more === "number";

/** The skills and connections of the agents here. Sowuu knows their names and never reads how they log in. */
async function ofAgents(wanted?: string[]): Promise<{ names: string[]; more: number }> {
  let parsed: unknown;
  try {
    const args = wanted?.length
      ? ["--json", "agents", "tools", "--", ...wanted]
      : ["--json", "agents", "tools"];
    parsed = JSON.parse(await sowuu(args));
  } catch (error) {
    throw new Error(`Could not check the tools of agents here: ${(error as Error).message}`, {
      cause: error,
    });
  }
  const { skills, connectors } = (parsed ?? {}) as Record<string, unknown>;
  if (!isToolList(skills) || !isToolList(connectors)) {
    throw new Error("Could not check the tools of agents here: unexpected answer");
  }
  return { names: [...skills.names, ...connectors.names], more: skills.more + connectors.more };
}

const isNamed = (name: string) => (other: string) => other.toLowerCase() === name.toLowerCase();

async function findAgentTool(names: string[]): Promise<string | undefined> {
  const match = (tools: string[]) => names.flatMap((n) => tools.filter(isNamed(n)))[0];
  const list = await ofAgents();
  const found = match(list.names);
  if (found || list.more === 0) return found;
  return match((await ofAgents(names)).names);
}

/** What somebody names as the program for a step, or null if it is not on this device. */
export async function findMeans(given: string, root: string): Promise<Means | null> {
  const words = given.replaceAll(/[`"']/g, "").trim().split(/\s+/);
  // Some add what it does, such as `mail send`, and a path can have spaces.
  const names = words.map((_, i) => words.slice(0, words.length - i).join(" ")).filter(Boolean);
  for (const name of names) {
    const path = findProgram(name, root);
    if (path) return { name: basename(name), path };
  }
  const name = await findAgentTool(names);
  return name ? { name } : null;
}

/** Where it is now, or null if nobody finds it. */
export async function stillHere({ name, path }: Means, root: string): Promise<Means | null> {
  if (!path) return (await findAgentTool([name])) ? { name } : null;
  // Some version managers give each session a directory of its own.
  const now = isProgram(path, root) ? path : findProgram(name, root);
  return now ? { name, path: now } : null;
}
