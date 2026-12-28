import * as fs from "node:fs";
import { join } from "node:path";
import { VERSION } from "@sowuu/core";

const DIRECTORY = join(
  import.meta.dirname,
  import.meta.url.endsWith(".ts") ? "../dist/skills" : "skills",
);

export interface Skill {
  name: string;
  description: string;
  file: string;
  text: string;
}

/**
 * Instructions for agents. They come with the program, so that the skill in `skills/sowuu`, which people
 * install once, never gets old.
 */
export function readSkills(): Skill[] {
  return fs.readdirSync(DIRECTORY).map((file) => {
    const path = join(DIRECTORY, file);
    const [, description = "", text = ""] =
      /^---\r?\ndescription: (.*)\r?\n---\s+([\s\S]*)$/.exec(fs.readFileSync(path, "utf8")) ?? [];
    return { name: file.replace(/\.md$/, ""), description, file: path, text };
  });
}

/** The first and the last line let an agent notice when its tool has cut off the rest. */
export function describeSkill({ name, file, text }: Skill): string {
  return [
    `[sowuu:skills] ${name}, for Sowuu ${VERSION} on ${process.platform}. Also in ${file}`,
    text.trimEnd(),
    `[sowuu:skills] end of ${name}`,
  ].join("\n\n");
}
