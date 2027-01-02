import * as fs from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isObject } from "./session.ts";

/** Claude Code deletes transcripts after so many days, unless its settings say something else. */
const DEFAULT = 30;

/**
 * After how many days Claude Code deletes a transcript. Null if its settings have a mistake, because then it deletes
 * nothing. Only this number is taken from them.
 */
export async function claudeKeeps(settings: string[]): Promise<number | null> {
  const all = await Promise.all(settings.map(daysIn));
  return all.includes(null) ? null : Math.max(...all.map(Number));
}

async function daysIn(file: string): Promise<number | null> {
  try {
    const settings: unknown = JSON.parse(await readFile(file, "utf8"));
    if (!isObject(settings)) return null;
    const { cleanupPeriodDays: days = DEFAULT } = settings;
    return typeof days === "number" && days >= 1 ? days : null;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? DEFAULT : null;
  }
}

/**
 * Notes which conversations were missing before their agent would have deleted them. Somebody deleted them, and that stays
 * true when they are old. One that is there again is taken off. It is no part of the cursor, which Sowuu forgets when
 * somebody adds the source again. `dir` is outside of the context directory.
 */
export function noteMissing(
  dir: string,
  agent: string,
  missing: string[],
  isThere: (id: string) => boolean,
): Set<string> {
  const file = join(dir, `${agent}-deleted-by-hand.json`);
  // Without a pause in between, because two sources can have the same file.
  const before = fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as string[]) : [];
  const now = new Set([...before, ...missing].filter((id) => !isThere(id)));
  if (now.size !== before.length || before.some((id) => !now.has(id))) {
    fs.writeFileSync(`${file}.new`, JSON.stringify([...now]), { mode: 0o600 });
    fs.renameSync(`${file}.new`, file);
  }
  return now;
}
