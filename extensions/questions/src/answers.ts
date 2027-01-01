import { readFile } from "node:fs/promises";
import type { Resource, ResourceSummary } from "@sowuu/sdk";
import { ANSWER, inOrder, readAnswer, RESULT } from "./answer.ts";
import type { Said } from "./answer.ts";
import { realFile } from "./places.ts";
import { partOf } from "./question.ts";
import type { Reading } from "./places.ts";

/** A link can replace a file on disk while the stored version still lists it. */
export async function questionFile({ dir, uri }: Resource, file: string): Promise<string> {
  const path = decodeURIComponent(uri.slice("sowuu://".length));
  return readFile(realFile(dir.slice(0, -path.length), path + "/" + file), "utf8");
}

/** Everything that the person said about a question and what came of it, the earliest first. */
export async function saidIn(question: Resource): Promise<Said[]> {
  const { files } = question;
  const names = files.map(({ path }) => path).filter((f) => ANSWER.test(f) || RESULT.test(f));
  const all = names.map(async (file) => readAnswer(file, await questionFile(question, file)));
  return inOrder(await Promise.all(all));
}

const MOST = 5;

/** What was answered about the same content, the latest first, as the lines of a list. */
export async function answeredAbout(
  about: string[],
  all: ResourceSummary[],
  { read }: Reading,
): Promise<string[]> {
  const bare = (address: string) => partOf(address).place;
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
