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
const lineSchema = saidSchema.element.strip();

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
  return file.split("\n").flatMap((line) => {
    try {
      const { data } = lineSchema.safeParse(JSON.parse(line));
      return data ? [data as Said] : [];
    } catch {
      return [];
    }
  });
}
