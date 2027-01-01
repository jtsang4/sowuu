import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Resource, ResourceSummary } from "@sowuu/sdk";
import { ANSWER, inOrder, readAnswer, RESULT } from "./answer.ts";
import type { Said } from "./answer.ts";
import type { Reading } from "./places.ts";

/** Everything that the person said about a question and what came of it, the earliest first. */
export async function saidIn({ dir, files }: Pick<Resource, "dir" | "files">): Promise<Said[]> {
  const names = files.map(({ path }) => path).filter((f) => ANSWER.test(f) || RESULT.test(f));
  const all = names.map(async (file) => readAnswer(file, await readFile(join(dir, file), "utf8")));
  return inOrder(await Promise.all(all));
}

const MOST = 5;

/** What was answered about the same content, the latest first, as the lines of a list. */
export async function answeredAbout(
  about: string[],
  all: ResourceSummary[],
  { read }: Reading,
): Promise<string[]> {
  const bare = (address: string) => address.split("#")[0] as string;
  const wanted = new Set(about.map(bare));
  const candidates = all
    .filter(
      ({ meta }) =>
        Array.isArray(meta.about) &&
        meta.about.some((a) => typeof a === "string" && wanted.has(bare(a))),
    )
    .sort((a, b) => b.updated - a.updated);
  const lines: string[] = [];
  for (const { uri } of candidates) {
    if (lines.length === MOST) break;
    const question = await read(uri);
    const said = question ? (await saidIn(question)).filter(({ file }) => ANSWER.test(file)) : [];
    const last = said.at(-1);
    if (question && last) lines.push(`- ${question.title} → “${last.text}”\n  ${question.dir}`);
  }
  return lines;
}
