import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Values } from "@sowuu/sdk";
import { addressOf, realFile, within } from "./places.ts";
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
    if (typeof value !== "string") continue;
    const name = value.replace(/^"(.*)"$/, "$1");
    if (!/^(sowuu:\/\/|[~/.]|[a-z]:|[a-z0-9-]+\/)/i.test(name)) continue;
    const path = name.startsWith("sowuu://")
      ? name.slice("sowuu://".length).replace(/#.*$/, "")
      : within(root, /^[a-z0-9-]+\//.test(name) ? join(root, name) : name);
    if (!path || path.split(/[\\/]/).includes("..")) continue;
    if (existsSync(join(root, path))) realFile(root, path);
    const address = await addressOf("sowuu://" + path, root, reading).catch(() => null);
    const resource = address && (await reading.read(address.split("#")[0] as string));
    if (resource) used[resource.uri] = resource.revision;
  }
  return used;
}
