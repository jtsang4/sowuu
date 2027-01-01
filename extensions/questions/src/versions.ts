import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Values } from "@sowuu/sdk";
import { contentAt, meant, realFile } from "./places.ts";
import { sowuu } from "./program.ts";
import type { Reading } from "./places.ts";

/** Of a script below `skills`, or null if it is not there. */
export async function versionOf(root: string, script: string): Promise<string | null> {
  if (!existsSync(join(root, "skills", script))) return null;
  return sowuu(["run", "--show-version", realFile(root, `skills/${script}`)]);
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
    const places = meant(/^[a-z0-9-]+\//.test(name) ? join(root, name) : name, root);
    for (const { path } of places) {
      if (existsSync(join(root, path))) realFile(root, path);
      const found = await contentAt(path, reading).catch(() => null);
      if (!found) continue;
      used[found.resource.uri] = found.resource.revision;
      break;
    }
  }
  return used;
}
