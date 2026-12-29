import * as fs from "node:fs";
import { join } from "node:path";
import { VERSION } from "@sowuu/core";
import { SKILL_FILE } from "@sowuu/core/extensions/skills";
import type { Skills } from "./describe.ts";

const DIRECTORY = join(
  import.meta.dirname,
  import.meta.url.endsWith(".ts") ? "../dist/skills" : "skills",
);

/** One thing that `sowuu skills` prints. */
export interface Topic {
  name: string;
  description: string;
  file: string;
  text: string;
}

/**
 * Instructions for agents. They come with the program, so that the skill in `skills/sowuu`, which people
 * install once, never gets old.
 */
export function readTopics(): Topic[] {
  return fs.readdirSync(DIRECTORY).map((file) => {
    const path = join(DIRECTORY, file);
    const [, description = "", text = ""] =
      /^---\r?\ndescription: (.*)\r?\n---\s+([\s\S]*)$/.exec(fs.readFileSync(path, "utf8")) ?? [];
    return { name: file.replace(/\.md$/, ""), description, file: path, text };
  });
}

/** The skill of an extension. Its files are in the context directory, where agents read them too. */
export function topicOf({ id, description, dir }: Skills[number]): Topic {
  const file = join(dir, SKILL_FILE);
  // It may be missing for a moment, while the directory is away.
  const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  return {
    name: id,
    description,
    file,
    text: text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n\s*/, ""),
  };
}

/** The first and the last line let an agent notice when its tool has cut off the rest. */
export function describeSkill({ name, file, text }: Topic): string {
  return [
    `[sowuu:skills] ${name}, for Sowuu ${VERSION} on ${process.platform}. Also in ${file}`,
    text.trimEnd(),
    `[sowuu:skills] end of ${name}`,
  ].join("\n\n");
}
