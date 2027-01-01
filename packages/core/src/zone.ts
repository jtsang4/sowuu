import { z } from "zod";

/**
 * The time zone of a computer on which somebody used the app. The highest `turn` is the computer that was used last.
 * It counts up, so that no clock decides, and changes only with the zone or the language, so that nobody can read from
 * it when somebody was there.
 */
export const zoneSchema = z.object({
  name: z.string(),
  turn: z.int().positive(),
  /** Of the app there, for what Sowuu itself says to the person. */
  language: z.string().optional(),
});
export type Zone = z.infer<typeof zoneSchema>;

/** Intl accepts offsets and spelling variants that TZ reads differently. Only pass on a resolved name. */
export function zoneName(name: string): string | undefined {
  if (typeof name !== "string" || !/^[A-Za-z]/.test(name)) return;
  try {
    return new Intl.DateTimeFormat("en", { timeZone: name }).resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

/** Two devices can take the same turn while they are apart. All have to choose the same one then. */
export const newestFirst = (zones: (Zone | undefined)[]): Zone[] =>
  zones
    .filter((zone) => zone !== undefined)
    .sort((a, b) => b.turn - a.turn || order(a.name, b.name) || order(a.language, b.language));

const order = (a = "", b = ""): number => (a < b ? -1 : a > b ? 1 : 0);

/** All dates of this process, and of those that it starts, are in this zone from here on. */
export function setZone(name: string): void {
  process.env.TZ = name;
}

/** A POSIX setting such as UTC0 need not have a name in Intl. */
export const currentZone = (): string =>
  process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
