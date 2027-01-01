import type { Values } from "@sowuu/sdk";
import { addressOf, realFile } from "./places.ts";
import { sowuu } from "./program.ts";
import type { Reading } from "./places.ts";

/** Of a script below `skills`, or null if it is not there. */
export async function versionOf(root: string, script: string): Promise<string | null> {
  try {
    const file = realFile(root, `skills/${script}`);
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
