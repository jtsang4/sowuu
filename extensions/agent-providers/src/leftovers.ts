import { lstatSync, readdirSync, renameSync } from "node:fs";
import type { Dirent } from "node:fs";
import { join, relative, sep } from "node:path";

/**
 * Hidden files and these hold settings and instructions for agents, or start something. Whoever works there next follows
 * them, perhaps with full rights. An agent protects its own at most, and not those of another.
 */
export const INSTRUCTIONS = [
  "CLAUDE.md",
  "CLAUDE.local.md",
  "AGENTS.md",
  "AGENTS.override.md",
  "GEMINI.md",
];
const HIDDEN =
  ".claude .codex .agents .gemini .antigravity .pi .cursor .cursorrules .windsurf .windsurfrules .clinerules .roo .kiro .opencode .github .git .mcp.json .vscode .idea .envrc .husky";
const OBEYED = new Set([...INSTRUCTIONS, ...HIDDEN.split(" ")].map((name) => name.toLowerCase()));

/** Calls `visit` for what agents obey. `top` is where the outermost such directory is. Links are not followed. */
function walk(dir: string, visit: (path: string, top: string) => string, top?: string): void {
  let entries: Dirent[] = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    // It is gone, or nobody may read it.
  }
  for (const entry of entries) {
    const obeyedAt = top ?? (OBEYED.has(entry.name.toLowerCase()) ? dir : undefined);
    if (!obeyedAt && !entry.isDirectory()) continue;
    const path = join(dir, entry.name);
    const now = obeyedAt ? visit(path, obeyedAt) : path;
    if (!entry.isDirectory()) continue;
    // Git itself changes its files all the time. Only the hooks start something.
    if (now !== path) walk(now, visit);
    else walk(entry.name === ".git" ? join(path, "hooks") : path, visit, obeyedAt);
  }
}

/** What changes when somebody writes a file. Undefined if there is none. */
function stateOf(path: string): string | undefined {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  return stat && (stat.isDirectory() ? "directory" : `${stat.ino} ${stat.ctimeMs}`);
}

/**
 * The sandbox of an agent may not keep it from creating such files where it may write. What this returns gives those that
 * are new or different by then a name that nobody obeys, beside where they were, and returns their new paths.
 */
export function watchLeftovers(dir: string): () => string[] {
  const before = new Map<string, string | undefined>();
  walk(dir, (path) => {
    before.set(path, stateOf(path));
    return path;
  });
  return () => {
    const aside: string[] = [];
    walk(dir, (path, top) => {
      const state = stateOf(path);
      if (!state || before.get(path) === state) return path;
      const name = `set-aside-${relative(top, path).replace(/^\./, "").replaceAll(sep, "-")}`;
      let free = join(top, name);
      for (let i = 2; stateOf(free); i++) free = join(top, `${i}-${name}`);
      renameSync(path, free);
      aside.push(free);
      return free;
    });
    return aside;
  };
}
