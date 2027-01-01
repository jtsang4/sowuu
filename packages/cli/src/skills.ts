import * as fs from "node:fs";
import { join } from "node:path";
import { VERSION } from "@sowuu/core";
import { defaultRoot } from "@sowuu/core/config";
import { SKILL_FILE } from "@sowuu/core/extensions/skills";
import type { Client } from "@sowuu/core/ipc";
import { isWithin } from "@sowuu/core/names";
import { shown } from "./places.ts";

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

/** What `sowuu skills` calls the skill of an extension. Its own topics came first. */
export function topicName(extension: string): string {
  // If both "sync" and "sync-extension" are installed, each still needs a name of its own.
  const base = extension.replace(/(?:-extension)+$/, "");
  return fs.existsSync(join(DIRECTORY, `${base}.md`)) ? `${extension}-extension` : extension;
}

/** Enough to see whether a skill fits. A name alone does not say that. */
const firstSentence = (text: string): string => /^.*?[.。](?=\s|$)/s.exec(text)?.[0] ?? text;

const MOST_TYPES = 20;
export const NOT_SET_UP =
  "Sowuu is not set up on this device, or does not run. See `sowuu skills sync`.";

/**
 * What this user has, and which skill goes with it. The general instructions cannot know it, and would
 * otherwise describe the arrangement of somebody else.
 */
export function describeArrangement(
  groups: { path: string; count: number }[],
  skills: { id: string; description: string; owns?: string[] }[],
): string {
  const owners = skills.flatMap(({ id, owns = [] }) => owns.map((place) => ({ id, place })));
  const counts = new Map<string, { count: number; skill?: string }>();
  for (const { path, count } of groups) {
    const start = path.indexOf("/") + 1;
    const name = path.slice(start);
    const owner = owners.find(({ place }) => isWithin(name, place));
    const type = owner ? path.slice(0, start) + owner.place : path;
    counts.set(type, { count: (counts.get(type)?.count ?? 0) + count, skill: owner?.id });
  }
  const types = [...counts].sort(([, a], [, b]) => b.count - a.count);
  const used = new Set<string>();
  const lines = types.slice(0, MOST_TYPES).map(([type, { count, skill }]) => {
    if (skill) used.add(skill);
    const hint = skill ? `  (skill: ${topicName(skill)})` : "";
    return `${String(count).padStart(6)}  ${type}${hint}`;
  });
  const more = types.length - lines.length;
  const others = skills
    .filter(({ id }) => !used.has(id))
    .map(({ id, description }) => `- ${topicName(id)}: ${firstSentence(description)}`);
  return [
    "## What is here",
    "",
    ...(lines.length > 0
      ? lines
      : ["No resources listed. Check `sowuu status` for files that could not be saved."]),
    ...(more > 0 ? [`${more} more types. See \`sowuu ls\`.`] : []),
    ...(others.length > 0 ? ["", "Other skills, for `sowuu skills <skill>`:", "", ...others] : []),
  ].join("\n");
}

/** The skill of an extension. Its files are in the context directory, where agents read them too. */
export function topicOf({
  id,
  description,
  dir,
}: Awaited<ReturnType<Client["skills"]>>[number]): Topic {
  const file = join(dir, SKILL_FILE);
  // It may be missing for a moment, while the directory is away.
  const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  return {
    name: topicName(id),
    description,
    file,
    text: text
      .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n\s*/, "")
      // Whoever reads it here can copy the commands as they are.
      .replace(/<directory of this skill>(\/[^\s`]*)?/g, (_, path: string = "") =>
        shown(dir + path),
      ),
  };
}

/** The examples with paths of this device, when its context directory is not the usual one. */
export function forRoot(topic: Topic, root = defaultRoot()): Topic {
  return { ...topic, text: atRoot(topic.text, root) };
}

export function atRoot(text: string, root: string): string {
  if (root === defaultRoot()) return text;
  return text.replace(/~\/sowuu(\/[^\s`"]*)/g, (_, path: string) => shown(root + path));
}

/** The first and the last line let an agent notice when its tool has cut off the rest. */
export function describeSkill({ name, file, text }: Topic): string {
  return [
    `[sowuu:skills] ${name}, for Sowuu ${VERSION} on ${process.platform}. Also in ${shown(file)}`,
    text.trimEnd(),
    `[sowuu:skills] end of ${name}`,
  ].join("\n\n");
}
