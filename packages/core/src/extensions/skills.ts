import * as fs from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import type { ExtensionManifest } from "@sowuu/sdk";
import { sha256 } from "../blobs.ts";
import { parse } from "../document.ts";
import { isIgnored, isWithin, randomId, SKILLS } from "../names.ts";
import { removeEmptyDirs } from "../store.ts";
import type { Store } from "../store.ts";

/** Instructions for agents that an extension brings, as https://agentskills.io describes them. */
export interface Skill {
  description: string;
  /** Where it is in the package. */
  dir: string;
  /** Paths of the resources that it is about, without the space. */
  owns: string[];
}

export const SKILL_FILE = "SKILL.md";

/** The skill of the extension in a directory. Says what is wrong with one that agents could not use. */
export function readSkill(id: string, packageDir: string, manifest: ExtensionManifest) {
  if (manifest.skill === undefined) return undefined;
  const dir = join(packageDir, manifest.skill);
  const file = join(dir, SKILL_FILE);
  if (!fs.existsSync(file)) throw new Error(`The skill has no ${SKILL_FILE} in ${manifest.skill}`);
  const { name, description } = parse(fs.readFileSync(file, "utf8")).meta;
  // It is the name of the directory too, and agents expect both to be the same.
  if (name !== id) throw new Error(`${SKILL_FILE} needs \`name: ${id}\` in its frontmatter`);
  if (typeof description !== "string" || !description.trim()) {
    throw new Error(`${SKILL_FILE} needs a \`description\` that says when to use it`);
  }
  return { description: description.trim(), dir, owns: manifest.owns } satisfies Skill;
}

/** Files of a skill by relative path, with `/` on every system. */
export function filesOfSkill(dir: string): string[] {
  const all: string[] = [];
  const look = (prefix: string) => {
    for (const entry of fs.readdirSync(join(dir, prefix), { withFileTypes: true })) {
      if (isIgnored(entry.name) || entry.name === "node_modules") continue;
      if (entry.isDirectory()) look(`${prefix}${entry.name}/`);
      else if (entry.isFile()) all.push(prefix + entry.name);
    }
  };
  look("");
  return all.sort();
}

/** The path of a file below a directory, or undefined if it is not there. Both have to exist. */
export function pathBelow(dir: string, file: string): string | undefined {
  if (!fs.existsSync(dir)) return undefined;
  const path = relative(fs.realpathSync.native(dir), fs.realpathSync.native(file));
  if (path === "" || isAbsolute(path) || path.split(sep)[0] === "..") return undefined;
  return path.replaceAll(sep, "/");
}

/**
 * Copies of the skills in the context directory, where agents find them. Each device writes its own from
 * the extensions that it has, so they do not sync. An edit is moved aside, and the copy comes back.
 */
export class SkillFiles {
  readonly #store: Store;
  /** Null for an extension that is on but not ready. Its copy stays as it is. */
  #wanted: Map<string, Skill | null> | undefined;

  constructor(store: Store) {
    this.#store = store;
  }

  dirOf(id: string): string {
    return join(this.#store.root, SKILLS, id);
  }

  /** The skill for the resources in `<space>/<type>`. */
  for(path: string): string | undefined {
    const bare = path.split("/").slice(1).join("/");
    return Object.entries(this.#store.skills()).find(([, { owns }]) =>
      owns.some((place) => isWithin(bare, place)),
    )?.[0];
  }

  /** Makes the copies match the extensions. */
  update(wanted: Map<string, Skill | null>): void {
    this.#wanted = wanted;
    this.restore();
  }

  /** Puts back whatever is missing or different. */
  restore(): void {
    if (!this.#wanted || !this.#store.db.sql.isOpen || !this.#store.rootIsPresent()) return;
    const about = () =>
      JSON.stringify(Object.entries(this.#store.skills()).map(([id, { owns }]) => [id, owns]));
    const before = about();
    for (const id of new Set([...Object.keys(this.#store.skills()), ...this.#wanted.keys()])) {
      const skill = this.#wanted.get(id);
      if (skill === null) continue;
      try {
        this.write(id, skill);
      } catch (error) {
        // The next look at the directory tries again.
        console.error(`Could not write the skill of "${id}"`, error);
      }
    }
    if (about() !== before) this.#store.refreshLists();
  }

  /** Writes one copy, or removes it. Returns the files that somebody had changed. */
  write(id: string, skill: Skill | undefined): string[] {
    const { [id]: known, ...others } = this.#store.skills();
    if (this.#store.isLinked(`${SKILLS}/${id}`)) throw new Error("Its directory is a link");
    const dir = this.dirOf(id);
    const contents = new Map(
      skill
        ? filesOfSkill(skill.dir).map((file) => [file, fs.readFileSync(join(skill.dir, file))])
        : [],
    );
    const files = Object.fromEntries([...contents].map(([file, data]) => [file, sha256(data)]));
    const missing = new Set(contents.keys());
    const stale: string[] = [];
    const aside = new Map<string, string>();
    for (const file of new Set([...contents.keys(), ...Object.keys(known?.files ?? {})])) {
      const inTheWay = blocking(dir, file);
      if (inTheWay) {
        aside.set(inTheWay, join(dir, inTheWay));
        continue;
      }
      const path = join(dir, file);
      if (!fs.existsSync(path)) continue;
      const hash = sha256(fs.readFileSync(path));
      if (hash === files[file]) missing.delete(file);
      else if (hash === known?.files[file]) stale.push(file);
      else aside.set(file, path);
    }
    this.#store.setSkillEditsAside(id, aside);
    for (const file of stale) if (!contents.has(file)) fs.rmSync(join(dir, file));
    for (const file of missing) {
      const path = join(dir, file);
      fs.mkdirSync(dirname(path), { recursive: true });
      // Nobody reads half a file.
      const temp = join(dirname(path), `.sowuu-${randomId(8)}.tmp`);
      fs.writeFileSync(temp, contents.get(file) as Uint8Array);
      fs.renameSync(temp, path);
    }
    if (stale.length > 0 || !skill) removeEmptyDirs(dirname(dir));
    const written = skill && { owns: skill.owns, files };
    if (JSON.stringify(written) !== JSON.stringify(known)) {
      this.#store.setSkills(written ? { ...others, [id]: written } : others);
    }
    return [...aside.keys()];
  }
}

/** The first part of the path of a file that is something else: a link, or a file above it. */
function blocking(dir: string, file: string): string | undefined {
  const segments = file.split("/");
  for (const [i] of segments.entries()) {
    const path = segments.slice(0, i + 1).join("/");
    const stat = fs.lstatSync(join(dir, path), { throwIfNoEntry: false });
    if (!stat) return undefined;
    if (!(i < segments.length - 1 ? stat.isDirectory() : stat.isFile())) return path;
  }
  return undefined;
}
