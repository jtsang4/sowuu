import { realpathSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { sowuu } from "./program.ts";
import type { Values } from "@sowuu/sdk";
import { addressOf } from "./places.ts";
import type { Reading } from "./places.ts";

/** Of a script below `skills`, or null if it is not there. */
export async function versionOf(root: string, script: string): Promise<string | null> {
  try {
    const file = join(root, "skills", script);
    const actual = relative(realpathSync.native(root), realpathSync.native(file)).replaceAll(
      sep,
      "/",
    );
    if (actual !== `skills/${script}`) return null;
    return await sowuu(["run", "--show-version", file]);
  } catch {
    return null;
  }
}

/** The revisions of the content that values name, because it can change after somebody has seen it. */
export async function usedBy(
  values: Values,
  root: string,
  reading: Reading,
): Promise<Record<string, string>> {
  const used: Record<string, string> = {};
  for (const value of Object.values(values).flat()) {
    if (typeof value !== "string" || !/^(sowuu:\/\/|[~/.]|[A-Z]:)\S+$/.test(value)) continue;
    const address = await addressOf(value, root, reading).catch(() => null);
    const resource = address && (await reading.read(address.split("#")[0] as string));
    if (resource) used[resource.uri] = resource.revision;
  }
  return used;
}
