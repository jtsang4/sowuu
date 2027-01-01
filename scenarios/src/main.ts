import * as fs from "node:fs";
import { basename, join, resolve } from "node:path";
import { lint } from "./lint.ts";

const PEOPLE = join(import.meta.dirname, "../people");

const HELP = `
  node scenarios/src/main.ts check [person…]     finds mistakes in the files of a person, or of all
`;

/** A person by name, or by the path of a directory, such as one in another worktree. */
export const personDir = (given: string): string =>
  given.includes("/") ? resolve(given) : join(PEOPLE, given);

function check(given: string[]): void {
  const people = given.length > 0 ? given : fs.readdirSync(PEOPLE).sort();
  for (const person of people) {
    const dir = personDir(person);
    if (!fs.existsSync(dir)) throw new Error(`There is no ${dir}`);
    const { mistakes, doubts } = lint(dir);
    console.log(`${basename(dir)}: ${mistakes.length} mistakes, ${doubts.length} doubts`);
    for (const text of mistakes) console.log(`  MISTAKE  ${text}`);
    for (const text of doubts) console.log(`  doubt    ${text}`);
    if (mistakes.length > 0) process.exitCode = 1;
  }
}

const [command, ...args] = process.argv.slice(2);
try {
  if (command === "check") check(args);
  else {
    console.log(HELP);
    process.exitCode = command ? 2 : 0;
  }
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
