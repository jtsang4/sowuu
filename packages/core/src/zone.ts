import { z } from "zod";

/**
 * The time zone of a computer on which somebody used the app. The highest `turn` is the computer that was used last.
 * It counts up, so that no clock decides, and changes only with the zone, so that nobody can read from it when
 * somebody was there.
 */
export const zoneSchema = z.object({ name: z.string(), turn: z.number() });
export type Zone = z.infer<typeof zoneSchema>;

/** Node.js would take a name that it does not know for UTC. */
export function isZone(name: string): boolean {
  try {
    return Boolean(new Intl.DateTimeFormat("en", { timeZone: name }));
  } catch {
    return false;
  }
}

/** Two devices can take the same turn while they are apart. All have to choose the same one then. */
export const latestZone = (zones: (Zone | undefined)[]): Zone | undefined =>
  zones
    .filter((zone) => zone !== undefined)
    .sort((a, b) => b.turn - a.turn || (a.name < b.name ? -1 : 1))[0];

/** All dates of this process, and of those that it starts, are in this zone from here on. */
export function setZone(name: string): void {
  process.env.TZ = name;
}

export const currentZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;
