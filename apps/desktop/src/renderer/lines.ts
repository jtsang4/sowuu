import type { Hunk } from "@sowuu/core/lines";

export interface Line {
  text: string;
  /** `gap`: lines without a change are left out here. */
  mark?: "new" | "removed" | "gap";
}

const MARKS: Record<string, Line["mark"]> = { "+": "new", "-": "removed" };
const ofHunk = ({ lines }: Hunk): Line[] =>
  lines
    .filter((line) => !line.startsWith("\\"))
    .map((line) => ({ text: line.slice(1), mark: MARKS[line.charAt(0)] }));

/** Only what changed, with some lines around it. */
export const changedLines = (hunks: Hunk[]): Line[] =>
  hunks.flatMap((hunk, i) => [
    ...(i > 0 || hunk.newStart > 1 ? [{ text: "⋯", mark: "gap" } as const] : []),
    ...ofHunk(hunk),
  ]);

/** The whole text of a version, with what it removed between its lines. */
export function wholeText(text: string, hunks: Hunk[] = []): Line[] {
  const all = text === "" ? [] : text.replace(/\n$/, "").split("\n");
  const lines: Line[] = [];
  let at = 0;
  for (const hunk of hunks) {
    for (const text of all.slice(at, hunk.newStart - 1)) lines.push({ text });
    for (const line of ofHunk(hunk)) lines.push(line);
    at = hunk.newStart - 1 + hunk.newLines;
  }
  for (const line of all.slice(at)) lines.push({ text: line });
  return lines;
}
