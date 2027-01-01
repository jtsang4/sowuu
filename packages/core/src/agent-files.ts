import * as fs from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

/**
 * The instruction file that an agent reads at the start of each session, and the one part of it that Sowuu
 * writes. Everything around that part stays as it is, byte for byte.
 */
interface Program {
  id: string;
  title: string;
  /** Moves `dir` somewhere else when it is set. */
  variable?: string;
  /** Below the home directory. The agent is here if this exists. */
  dir: string;
  /** In `dir`. It reads the first one that exists. The last one is made if there is none. */
  files: string[];
  /** It reads only so many bytes of it. */
  limit?: number;
}

/** Only agents whose file is documented, or was seen in what they send. */
const PROGRAMS: Program[] = [
  {
    id: "claude-code",
    title: "Claude Code",
    variable: "CLAUDE_CONFIG_DIR",
    dir: ".claude",
    files: ["CLAUDE.md"],
  },
  {
    id: "codex",
    title: "Codex",
    variable: "CODEX_HOME",
    dir: ".codex",
    files: ["AGENTS.override.md", "AGENTS.md"],
    limit: 32 * 1024,
  },
  { id: "droid", title: "Factory Droid", dir: ".factory", files: ["AGENTS.md"] },
  { id: "antigravity", title: "Antigravity", dir: ".gemini", files: ["AGENTS.md"] },
  { id: "grok", title: "Grok", variable: "GROK_HOME", dir: ".grok", files: ["AGENTS.md"] },
  {
    id: "kimi",
    title: "Kimi Code",
    variable: "KIMI_CODE_HOME",
    dir: ".kimi-code",
    files: ["AGENTS.md"],
  },
];

/** What moves the directory of an agent. Only a shell of the user knows it, and not the background process. */
export const AGENT_VARIABLES = PROGRAMS.flatMap(({ variable }) => variable ?? []);

export interface AgentFile {
  id: string;
  title: string;
  /** Where the agent looks. */
  file: string;
  /** The path to write, with links in the directory resolved too. */
  real: string;
  /** Whether the instruction file itself points elsewhere. */
  linked: boolean;
  limit: number;
}

/** The agents on this device. */
export function findAgents(home: string, moved: NodeJS.ProcessEnv = {}): AgentFile[] {
  return PROGRAMS.flatMap(({ id, title, variable, dir, files, limit = Infinity }) => {
    const place = resolve(home, (variable && moved[variable]) || dir);
    if (!fs.existsSync(place)) return [];
    const all = files.map((name) => join(place, name));
    let file = all.at(-1)!;
    try {
      file = all.find((path) => fs.lstatSync(path, { throwIfNoEntry: false })) ?? file;
      const linked = fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
      const real = fs.existsSync(file)
        ? fs.realpathSync(file)
        : join(fs.realpathSync(place), basename(file));
      return [{ id, title, file, real, linked, limit }];
    } catch {
      // Report this file on its own even when its directory is inaccessible.
      return [{ id, title, file, real: file, linked: false, limit }];
    }
  });
}

/** The directory of the Git repository that a file is in. What is written there can end up in a commit. */
export function repositoryOf(file: string): string | null {
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    if (fs.existsSync(join(dir, ".git"))) return dir;
    if (dirname(dir) === dir) return null;
  }
}

const SECTION =
  /^<!-- sowuu:begin (\w+) (new|empty|append) ([a-f0-9]+) .*? -->(\r?\n)([\s\S]*?)\r?\n<!-- sowuu:end \1 -->(?:\r?\n|$)/m;
const DAMAGED =
  "The marks in this file are damaged or duplicated. Check the file before trying again";
const UNSAFE = "This file is read-only, linked more than once or not a regular file";
const CHANGING = "Another program keeps changing this file";
const digest = (bytes: string) =>
  process
    .getBuiltinModule("node:crypto")
    .hash("sha256", Buffer.from(bytes.replaceAll("\r\n", "\n"), "latin1"))
    .slice(0, 12);

type Save = (edit: Buffer) => void;

/** Handle the surrounding bytes without decoding them, even when they are not UTF-8. */
function read(file: string) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() || stat.nlink !== 1) throw new Error(UNSAFE);
  return { bytes: fs.readFileSync(file, "latin1"), mode: stat.mode & 0o777 };
}

/** The same private ID identifies both marks and the original during an interrupted replacement. */
export function writeSection(file: string, text: string | null, id: string, save: Save): number {
  const backup = join(dirname(file), `.sowuu-${id}`);
  const temp = backup + ".new";
  const staged = fs.lstatSync(temp, { throwIfNoEntry: false });
  if (staged) {
    if (!staged.isFile()) throw new Error(UNSAFE);
    if (staged.nlink === 1) save(fs.readFileSync(temp));
    fs.unlinkSync(temp);
  }
  const interrupted = read(backup);
  if (interrupted) {
    if (!fs.lstatSync(file, { throwIfNoEntry: false })) fs.linkSync(backup, file);
    else save(Buffer.from(interrupted.bytes, "latin1"));
    fs.unlinkSync(backup);
  }
  for (let attempt = 0; attempt < 5; attempt++) {
    const before = read(file);
    const old = before?.bytes ?? "";
    const match = SECTION.exec(old);
    const kind = match?.[2] ?? (!before ? "new" : old ? "append" : "empty");
    const markId = digest(id + kind);
    if (
      old.includes("<!-- sowuu:") &&
      (match?.[1] !== markId || old.split("<!-- sowuu:").length !== 3)
    )
      throw new Error(DAMAGED);
    const eol = match?.[4] ?? (old.includes("\r\n") ? "\r\n" : "\n");
    const start = match?.index ?? old.length;
    const prefix = old.slice(0, start);
    const suffix = old.slice(start + (match?.[0].length ?? 0));
    const body = Buffer.from(text?.trim() ?? "")
      .toString("latin1")
      .replace(/\r?\n/g, eol);
    const mark = (value: string) =>
      `<!-- sowuu:begin ${markId} ${kind} ${digest(value)} Edit the page in Sowuu. Remove with sowuu agents rm -->`;
    const section = [mark(body), body, `<!-- sowuu:end ${markId} -->`, ""].join(eol);
    const end =
      text === null
        ? match && kind === "append" && prefix.endsWith(eol)
          ? prefix.slice(0, -eol.length)
          : prefix
        : prefix + (!match && prefix ? eol : "") + section;
    const next = end + suffix;
    if (next === old) return end.length;
    if (match && !match[0].startsWith(mark(match[5]!) + eol)) save(Buffer.from(match[0], "latin1"));
    if (replace(file, backup, before, kind === "new" && !next ? null : next, save))
      return end.length;
  }
  throw new Error(CHANGING);
}

/** Claim the actual file before checking its bytes. Never replace a concurrent save by name. */
function replace(
  file: string,
  backup: string,
  before: ReturnType<typeof read>,
  next: string | null,
  save: Save,
) {
  if (before) {
    if (!(before.mode & 0o222)) throw new Error(UNSAFE);
    fs.accessSync(file, fs.constants.W_OK);
  }
  const temp = backup + ".new";
  if (next !== null) {
    fs.writeFileSync(temp, next, { encoding: "latin1", mode: 0o600, flag: "wx", flush: true });
    if (before) fs.chmodSync(temp, before.mode);
  }
  try {
    if (before) fs.renameSync(file, backup);
    let taken;
    let changed = false;
    try {
      taken = before && read(backup);
      changed = taken?.bytes !== before?.bytes || taken?.mode !== before?.mode;
      if (changed) fs.linkSync(backup, file);
      else if (next !== null) fs.linkSync(temp, file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        if (before && !fs.lstatSync(file, { throwIfNoEntry: false })) fs.renameSync(backup, file);
        throw error;
      }
      if (taken && (changed || read(backup)?.bytes !== taken.bytes)) save(fs.readFileSync(backup));
      if (taken) fs.unlinkSync(backup);
      return false;
    }
    if (taken) {
      if (!changed && read(backup)?.bytes !== taken.bytes) save(fs.readFileSync(backup));
      fs.unlinkSync(backup);
    }
    return !changed;
  } finally {
    if (next !== null) fs.rmSync(temp, { force: true });
  }
}
