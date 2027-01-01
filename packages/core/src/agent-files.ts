import * as fs from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { sha256 } from "./blobs.ts";
import { randomId } from "./names.ts";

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
  /** Where that leads, if it is a link. */
  real: string;
  limit: number;
}

/** The agents on this device. */
export function findAgents(home: string, moved: Record<string, string> = {}): AgentFile[] {
  return PROGRAMS.flatMap(({ id, title, variable, dir, files, limit = Infinity }) => {
    const place = resolve(home, (variable && moved[variable]) || dir);
    if (!fs.existsSync(place)) return [];
    const all = files.map((name) => join(place, name));
    const file = all.find((path) => fs.existsSync(path)) ?? (all.at(-1) as string);
    return [{ id, title, file, real: realOf(file), limit }];
  });
}

/** Also for a file that is not there yet. */
function realOf(file: string): string {
  if (fs.existsSync(file)) return fs.realpathSync(file);
  const isLink = fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink();
  if (isLink) return resolve(dirname(file), fs.readlinkSync(file));
  return join(fs.realpathSync(dirname(file)), basename(file));
}

/** The directory of the Git repository that a file is in. What is written there can end up in a commit. */
export function repositoryOf(file: string): string | null {
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    if (fs.existsSync(join(dir, ".git"))) return dir;
    if (dirname(dir) === dir) return null;
  }
}

const BEGIN = "<!-- sowuu:begin ";
const END = "<!-- sowuu:end -->";
const SECTION =
  /\n?<!-- sowuu:begin ([0-9a-f]+)[^\n]*-->\r?\n([\s\S]*?)\r?\n<!-- sowuu:end -->\n?/g;
export const DAMAGED =
  "One of the two marks around the part of Sowuu is missing. Delete the rest of it";
export const KEEPS_CHANGING = "Another program keeps changing this file";

const digest = (text: string) =>
  sha256(Buffer.from(text.replaceAll("\r\n", "\n"), "latin1")).slice(0, 12);

/** Without the line before it and the one after it, so that all of it goes when it is taken out. */
function sectionOf(text: string): string {
  // A note about this file must not end the section.
  const safe = Buffer.from(text.replaceAll("<!-- sowuu:", "<!-- sowuu-").trim()).toString("latin1");
  const hint = "Sowuu writes this part. Change the note instead. Take it out: sowuu agents rm";
  return `${BEGIN}${digest(safe)} ${hint} -->\n${safe}\n${END}\n`;
}

/** Text is handled as single bytes here, so that no other encoding in the file can be damaged. */
const readBytes = (file: string): string | null => {
  try {
    return fs.readFileSync(file, "latin1");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
};

/**
 * Writes the section, or takes it out with `null`. `onEdit` gets what somebody changed in it, before that
 * goes. `isOurs` says that Sowuu made the file, so it goes together with the section. Returns where the
 * section ends, in bytes.
 */
export function writeSection(
  file: string,
  text: string | null,
  { isOurs, onEdit }: { isOurs: boolean; onEdit: (text: string) => void },
): number {
  for (let attempt = 0; attempt < 5; attempt++) {
    const before = readBytes(file);
    const old = before ?? "";
    const found = [...old.matchAll(SECTION)];
    const isWhole = found.every(([, , content]) => !content!.includes(BEGIN));
    if (!isWhole || found.length !== old.split(BEGIN).length - 1) throw new Error(DAMAGED);

    const section = text === null ? null : sectionOf(text);
    let next = "";
    let end = 0;
    let at = 0;
    for (const match of found) {
      next += old.slice(at, match.index);
      at = match.index + match[0].length;
      // Of a copied section, one is enough.
      if (section === null || end > 0) continue;
      next += (match[0].startsWith("\n") ? "\n" : "") + section;
      end = next.length;
    }
    next += old.slice(at);
    if (section !== null && end === 0) {
      next += (next === "" ? "" : "\n") + section;
      end = next.length;
    }
    if (next !== old) {
      for (const [, hash, content] of found) {
        if (digest(content!) !== hash) onEdit(Buffer.from(content!, "latin1").toString("utf8"));
      }
      const isGone = section === null && isOurs && next === "";
      if (!replace(file, before, isGone ? null : next)) continue;
    }
    return end;
  }
  throw new Error(KEEPS_CHANGING);
}

/** Returns false when the file is no longer what was read. */
function replace(file: string, before: string | null, next: string | null): boolean {
  const mode = fs.statSync(file, { throwIfNoEntry: false })?.mode ?? 0o600;
  const temp = join(dirname(file), `.${basename(file)}.${randomId(6)}`);
  if (next !== null) fs.writeFileSync(temp, next, { encoding: "latin1", mode: mode & 0o777 });
  if (readBytes(file) !== before) {
    fs.rmSync(temp, { force: true });
    return false;
  }
  if (next === null) fs.rmSync(file);
  else fs.renameSync(temp, file);
  return true;
}
