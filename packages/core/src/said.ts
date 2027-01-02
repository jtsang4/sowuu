import type { Said } from "@sowuu/sdk";
import { z } from "zod";

/** Which words of a synced resource the user wrote, as its source says. Each is a passage of the page. */

export const saidSchema = z.array(
  z.strictObject({
    text: z.string().refine((text) => text.trim() !== "", "It is empty"),
    at: z.iso.datetime({ offset: true }).optional(),
    by: z.literal("unknown").optional(),
  }),
);
const ISO_DATETIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/;

/** One line for each passage. */
export function writeSaid(said: Said[], body: string): string {
  let from = 0;
  return said
    .map(({ text, at, by }) => {
      // They are in the order of the page, so most are found at once.
      const found = body.indexOf(text, from);
      const place = found < 0 ? body.indexOf(text) : found;
      if (place < 0) {
        const short = text.length > 80 ? `${text.slice(0, 80)}…` : text;
        throw new Error(`\`said\` has words that are not in \`body\`: ${short}`);
      }
      from = place + text.length;
      return `${JSON.stringify({ ...(at && { at }), ...(by && { by }), text })}\n`;
    })
    .join("");
}

/** A newer version can have written lines that this one does not know. */
export function readSaid(file: string): Said[] {
  const out: Said[] = [];
  for (const line of file.split("\n")) {
    if (!line) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
    const { text, at, by } = parsed as Record<string, unknown>;
    if (typeof text !== "string" || text.trim() === "") continue;
    if (at !== undefined && (typeof at !== "string" || !ISO_DATETIME.test(at))) continue;
    if (by !== undefined && by !== "unknown") continue;
    out.push({ text, ...(at !== undefined && { at }), ...(by === "unknown" && { by }) });
  }
  return out;
}
