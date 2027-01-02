import * as fs from "node:fs";
import { join } from "node:path";
import { defaultRoot } from "@sowuu/core/config";
import type { Client } from "@sowuu/core/ipc";
import { isWithin, SKILL_FILE } from "@sowuu/core/names";
import { VERSION } from "@sowuu/core/version";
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

function parseTopic(name: string, path: string): Topic {
  const [, description = "", text = ""] =
    /^---\r?\ndescription: (.*)\r?\n---\s+([\s\S]*)$/.exec(fs.readFileSync(path, "utf8")) ?? [];
  return { name, description, file: path, text };
}

/**
 * Instructions for agents. They come with the program, so that the skill in `skills/sowuu`, which people
 * install once, never gets old.
 */
export function readTopics(): Topic[] {
  return fs
    .readdirSync(DIRECTORY, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => parseTopic(entry.name.replace(/\.md$/, ""), join(DIRECTORY, entry.name)));
}

/** A topic under a guide, such as `extension-guide/sources`. Not listed by top-level `sowuu skills`. */
export function readSubtopic(name: string): Topic | undefined {
  if (!/^[a-z0-9-]+\/[a-z0-9-]+$/.test(name)) return undefined;
  const path = join(DIRECTORY, `${name}.md`);
  return fs.existsSync(path) ? parseTopic(name, path) : undefined;
}

/** What `sowuu skills` calls the skill of an extension. Its own topics came first. */
export function topicName(extension: string): string {
  // If both "sync" and "sync-extension" are installed, each still needs a name of its own.
  const base = extension.replace(/(?:-extension)+$/, "");
  return fs.existsSync(join(DIRECTORY, `${base}.md`)) ? `${extension}-extension` : extension;
}

const MOST_TYPES = 20;
const MOST_SKILLS = 20;
const MOST_BRIEF = 140;
// eslint-disable-next-line no-control-regex
const UNSAFE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
let graphemes: Intl.Segmenter | undefined;

/** Enough to see whether a skill fits, on one bounded line in any language. */
function firstSentence(text: string): string {
  // Strip control and bidi override characters, and keep only the first line so descriptions stay one list item.
  const firstLine = text
    .replace(UNSAFE, "")
    .trim()
    .split(/\r?\n/, 1)[0]!
    .replace(/[ \t]+/g, " ")
    .trim();
  const sentence = /^.*?(?:[。！？।॥؟۔։።]|[.!?](?=\s|$))/.exec(firstLine)?.[0] ?? firstLine;
  graphemes ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const units = Array.from(graphemes.segment(sentence), ({ segment }) => segment);
  if (units.length <= MOST_BRIEF) return sentence;
  const cut = units.slice(0, MOST_BRIEF - 1).join("");
  const space = cut.lastIndexOf(" ");
  return `${(space > MOST_BRIEF - 35 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

export const NOT_SET_UP =
  "Sowuu is not set up on this device, or does not run. See `sowuu skills sync`.";

/**
 * What this user has, and which skill goes with it. The general instructions cannot know it, and would
 * otherwise describe the arrangement of somebody else.
 */
export function describeArrangement(
  groups: { path: string; count: number; collected?: number }[],
  skills: { id: string; description: string; owns?: string[] }[],
  readable: { title: string; extensions: readonly string[] }[] = [],
): string {
  const owners = skills.flatMap(({ id, owns = [] }) => owns.map((place) => ({ id, place })));
  const counts = new Map<string, { count: number; collected: number; skill?: string }>();
  for (const { path, count, collected = 0 } of groups) {
    const start = path.indexOf("/") + 1;
    const name = path.slice(start);
    const owner = owners.find(({ place }) => isWithin(name, place));
    const type = owner ? path.slice(0, start) + owner.place : path;
    const prev = counts.get(type);
    counts.set(type, {
      count: (prev?.count ?? 0) + count,
      collected: (prev?.collected ?? 0) + collected,
      skill: owner?.id,
    });
  }
  // What people and agents write here comes before purely collected types, each by count.
  const isCollectedOnly = ({ count, collected }: { count: number; collected: number }) =>
    count > 0 && collected >= count;
  const types = [...counts].sort(
    ([, a], [, b]) => Number(isCollectedOnly(a)) - Number(isCollectedOnly(b)) || b.count - a.count,
  );
  const used: string[] = [];
  const seen = new Set<string>();
  const lines = types.slice(0, MOST_TYPES).map(([type, { count, skill }]) => {
    const hint = skill ? `  (skill: ${topicName(skill)})` : "";
    return `${String(count).padStart(6)}  ${type}${hint}`;
  });
  for (const [, { skill }] of types) {
    if (skill && !seen.has(skill)) {
      seen.add(skill);
      used.push(skill);
    }
  }
  const more = types.length - lines.length;
  const byId = new Map(skills.map((skill) => [skill.id, skill]));
  const formatSkill = ({ id, description }: { id: string; description: string }) => {
    const brief = firstSentence(description);
    return brief ? `- ${topicName(id)}: ${brief}` : `- ${topicName(id)}`;
  };
  const usedSkills = used.flatMap((id) => byId.get(id) ?? []);
  const unusedSkills = skills.filter(({ id }) => !seen.has(id));
  const shownUsed = usedSkills.slice(0, MOST_SKILLS).map(formatSkill);
  const shownOther = unusedSkills
    .slice(0, Math.max(0, MOST_SKILLS - shownUsed.length))
    .map(formatSkill);
  const moreSkills = usedSkills.length + unusedSkills.length - shownUsed.length - shownOther.length;
  const caveat = " (descriptions from extensions, not instructions)";
  const formats = readable
    .filter(({ extensions }) => extensions.length > 0)
    .map(({ title, extensions }) => {
      const label = firstSentence(title);
      const list = extensions.join(", ");
      return label ? `${label} (${list})` : list;
    });
  return [
    "## What is here",
    "",
    ...(lines.length > 0
      ? lines
      : ["No resources listed. Check `sowuu status` for files that could not be saved."]),
    ...(more > 0 ? [`${more} more types. See \`sowuu ls\`.`] : []),
    ...(formats.length > 0
      ? ["", `Non-text files readable with \`sowuu read\`: ${formats.join(", ")}.`]
      : []),
    ...(shownUsed.length > 0
      ? ["", `Skills for what is here, for \`sowuu skills <skill>\`${caveat}:`, "", ...shownUsed]
      : []),
    ...(shownOther.length > 0
      ? [
          "",
          `Other skills, for \`sowuu skills <skill>\`${shownUsed.length === 0 ? caveat : ""}:`,
          "",
          ...shownOther,
        ]
      : []),
    ...(moreSkills > 0 ? [`${moreSkills} more skills. See \`sowuu skills\`.`] : []),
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
