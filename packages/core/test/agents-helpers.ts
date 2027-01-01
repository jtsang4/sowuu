import * as fs from "node:fs";
import { dirname, join } from "node:path";
import type { Core } from "../src/core.ts";
import { startCore, write } from "./helpers.ts";

export const NOTE = "sowuu://personal/note/me";
export const FILE = "personal/note/me/index.md";
export const TEXT = "# Me\n\nI keep bees.\n\n## How I want things\n\nShort answers.\n";

/** A device with the directories of some agents. */
export async function device(dir: string, name = "laptop", agents = [".claude", ".codex"]) {
  const home = join(dir, `${name}-user`);
  for (const agent of agents) fs.mkdirSync(join(home, agent), { recursive: true });
  // Extensions have nothing to do with it, and starting them takes time.
  const core = await startCore(dir, name, { builtinDir: join(dir, "none") });
  return { core, home, claude: at(home, ".claude/CLAUDE.md"), codex: at(home, ".codex/AGENTS.md") };
}
export const at = (home: string, file: string) => ({
  path: join(home, file),
  write(text: string | Buffer) {
    fs.mkdirSync(dirname(join(home, file)), { recursive: true });
    fs.writeFileSync(join(home, file), text);
  },
  read: () => (fs.existsSync(join(home, file)) ? fs.readFileSync(join(home, file), "utf8") : null),
});
/** An edit of the file, as agents and people make it. */
export async function edit(core: Core, text: string) {
  write(core.store, FILE, text);
  await core.scan();
  core.store.flush();
}
export async function withNote(dir: string, name?: string, agents?: string[]) {
  const here = await device(dir, name, agents);
  await edit(here.core, TEXT);
  return here;
}
export const change = (core: Core) => core.agents().note?.change ?? null;
