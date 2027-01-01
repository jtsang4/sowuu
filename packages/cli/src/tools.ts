import * as fs from "node:fs";
import { delimiter, dirname, extname, join, resolve } from "node:path";
import { findAgents } from "@sowuu/core/agent-files";

interface Names {
  names: string[];
  /** How many more there are. */
  more: number;
}
export interface Tools {
  programs: Names;
  skills: Names;
  connectors: Names;
}

/** Of each kind. An agent should not have to read more. */
const MOST = 150;
const onWindows = process.platform === "win32";

/**
 * Someone who names a connector after its address can have put a key or an account into it, and an agent would pass
 * it on to its model. So only what looks like a name is shown: a few short words, and no long ones with digits.
 */
function isName(text: string): boolean {
  return (
    text.length <= 40 &&
    /^[\p{L}\p{N}][\p{L}\p{N}_+-]*( [\p{L}\p{N}_+-]+){0,3}(\.(sh|py|rb|pl|[mc]?[jt]s|\d+))?$/u.test(
      text,
    ) &&
    !/(?=[a-z]*\d)[a-z\d]{16}/i.test(text) &&
    !/(\d\D*){7}/.test(text)
  );
}

function shown(all: string[], listed = all, wanted?: string[]): Names {
  if (wanted?.length) {
    const ask = new Set(wanted.map((name) => name.toLowerCase()));
    const names = [...new Set(all)].filter((name) => ask.has(name.toLowerCase()));
    return { names: names.sort((a, b) => a.localeCompare(b)), more: 0 };
  }
  const names = [...new Set(listed)].filter(isName).slice(0, MOST);
  return {
    names: names.sort((a, b) => a.localeCompare(b)),
    more: new Set(all).size - names.length,
  };
}

/** What cannot be read counts as not there. */
function attempt<T>(read: () => T, otherwise: T): T {
  try {
    return read();
  } catch {
    return otherwise;
  }
}
const inDirectory = (dir: string) => attempt(() => fs.readdirSync(dir), []);

/** Each system has these, and they are the same for everybody. */
function isSystem(dir: string): boolean {
  const root = onWindows ? (process.env.SystemRoot ?? "C:\\Windows") : "";
  if (root) return (dir + "\\").toLowerCase().startsWith(root.toLowerCase() + "\\");
  return /^\/(s?bin|usr\/(?!local\/)|System\/|Library\/)/.test(dir + "/");
}

const pathEndings = () => (process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").toLowerCase().split(";");
const pathDirs = () => (process.env.PATH ?? "").split(delimiter).filter(Boolean);
const isExecutable = (file: string): boolean => {
  const stat = attempt(() => fs.statSync(file), undefined);
  return Boolean(stat?.isFile() && (onWindows || stat.mode & 0o111));
};

/** Whether an executable with this name exists on `PATH`. */
export function hasProgram(name: string): boolean {
  const names = onWindows ? pathEndings().map((ext) => `${name}${ext}`) : [name];
  return pathDirs().some((dir) => names.some((file) => isExecutable(join(dir, file))));
}

function programsIn(dir: string): string[] {
  const endings = pathEndings();
  return inDirectory(dir).flatMap((name) => {
    const ending = extname(name);
    if (onWindows && !endings.includes(ending.toLowerCase())) return [];
    if (!isExecutable(join(dir, name))) return [];
    return onWindows ? name.slice(0, -ending.length) : name;
  });
}

/** What somebody chose by hand is in small directories, and what a package manager fills is large. */
function programs(wanted?: string[]): Names {
  const each = [...new Set(pathDirs().map((dir) => resolve(dir)))]
    .filter((dir) => !isSystem(dir))
    .map(programsIn)
    .sort((a, b) => a.length - b.length);
  let room = MOST;
  const small = each.filter((names) => (room -= names.length) >= 0);
  return shown(each.flat(), small.flat(), wanted);
}

/** The names of the servers, and nothing else of the file. */
function connectorsIn(file: string): string[] {
  return attempt(() => {
    if (!fs.statSync(file).isFile()) return [];
    const text = fs.readFileSync(file, "utf8");
    if (!file.endsWith(".toml")) return Object.keys(JSON.parse(text).mcpServers ?? {});
    const sections = text.matchAll(/^\s*\[mcp_servers\.(?:"([^"\n]+)"|'([^'\n]+)'|([\w-]+))/gm);
    return [...sections].map((found) => (found[1] ?? found[2] ?? found[3])!);
  }, []);
}

/** What the agents on this device can use, by name only. It does not say what the person lets them do with it. */
export function findTools(home: string, wanted?: string[]): Tools {
  const dirs = findAgents(home, process.env).map(({ file }) => dirname(file));
  dirs.push(join(home, ".agents"), join(home, ".gemini/antigravity-cli"));
  const skills = dirs.flatMap((dir) =>
    inDirectory(join(dir, "skills")).filter(
      (name) => name !== "sowuu" && fs.existsSync(join(dir, "skills", name, "SKILL.md")),
    ),
  );
  const files = ["settings.json", "mcp.json", "mcp_config.json", "config.toml", ".claude.json"];
  const connectors = dirs.flatMap((dir) => files.map((name) => join(dir, name)));
  connectors.push(join(home, ".claude.json"));
  return {
    programs: programs(wanted),
    skills: shown(skills, skills, wanted),
    connectors: shown(connectors.flatMap(connectorsIn), undefined, wanted),
  };
}

export function describeTools({ programs, skills, connectors }: Tools): string {
  const kinds = { Programs: programs, Skills: skills, Connectors: connectors };
  const lines = Object.entries(kinds).flatMap(([title, { names, more }]) => {
    const all = [...names, ...(more ? [`${more} not shown`] : [])];
    return all.length ? `${title}: ${all.join(", ")}` : [];
  });
  if (!lines.length)
    return "There are no programs, skills or connectors besides those of the system.";
  if (programs.more + skills.more + connectors.more)
    lines.push(
      "Not shown: names that could hold a key or an address, and directories of PATH with many programs, such as",
      "those of a package manager. Look there for a program by its name.",
    );
  return [
    ...lines,
    "",
    "This list permits nothing. If the user asked you to look after their affairs, you may read with these what those",
    "affairs need. If they named a service, you may read that one. Otherwise, as after a plain request to set up Sowuu,",
    "ask first. Sending, spending, changing and deleting always wait for their yes.",
    "`--help` and a skill's SKILL.md tell how each works. Do not open the configuration of agents, which holds keys.",
  ].join("\n");
}
