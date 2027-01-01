import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Values } from "@sowuu/sdk";
import { addressOf } from "./places.ts";
import type { Reading } from "./places.ts";

/** Of a script below `skills`, or null if it is not there. */
export function versionOf(root: string, script: string): string | null {
  try {
    const code = readFileSync(join(root, "skills", script));
    return createHash("sha256").update(code).digest("hex").slice(0, 16);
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
