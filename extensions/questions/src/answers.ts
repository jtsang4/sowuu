import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Resource } from "@sowuu/sdk";
import { ANSWER, readAnswer } from "./answer.ts";
import type { Answer } from "./answer.ts";

/** Everything that the person said about a question, the earliest first. */
export async function answersOf({
  dir,
  files,
}: Pick<Resource, "dir" | "files">): Promise<Answer[]> {
  const names = files.map(({ path }) => path).filter((path) => ANSWER.test(path));
  return Promise.all(
    names.sort().map(async (file) => readAnswer(file, await readFile(join(dir, file), "utf8"))),
  );
}
