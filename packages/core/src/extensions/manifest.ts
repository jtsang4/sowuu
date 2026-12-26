import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionManifest } from "@sowuu/sdk";
import { z } from "zod";
import { isResourcePath, slug } from "../names.ts";

const entry = z
  .string()
  .refine((path) => !path.split(/[\\/]/).includes("..") && !/^[\\/]/.test(path));

const manifestSchema = z.object({
  title: z.string().min(1),
  description: z.string().optional(),
  api: z.literal(1),
  backend: entry.optional(),
  ui: entry.optional(),
  owns: z.array(
    z.string().refine((path) => isResourcePath(path, 1) && !/^system(\/|$)/.test(path)),
  ),
  permissions: z
    .object({
      network: z.array(z.string()).optional(),
      secrets: z.array(z.string()).optional(),
      files: z.array(z.string()).optional(),
    })
    .optional(),
}) satisfies z.ZodType<ExtensionManifest>;

const packageSchema = z.object({
  name: z.string(),
  version: z.string().default("0.0.0"),
  dependencies: z.record(z.string(), z.string()).default({}),
  sowuu: manifestSchema,
});

export interface ExtensionPackage {
  /** Safe in file names and addresses: `@me/sowuu-lark` becomes `me-sowuu-lark`. */
  id: string;
  name: string;
  version: string;
  manifest: ExtensionManifest;
  dependencies: Record<string, string>;
}

export function readPackage(dir: string): ExtensionPackage {
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  } catch {
    throw new Error("There is no readable package.json at this address");
  }
  if (!(json as { sowuu?: unknown }).sowuu) {
    throw new Error('This package is not a Sowuu extension: package.json has no "sowuu" field');
  }
  if ((json as { sowuu: { api?: unknown } }).sowuu.api !== 1) {
    throw new Error("This extension needs another version of Sowuu");
  }
  const parsed = packageSchema.safeParse(json);
  if (!parsed.success) {
    const [issue] = parsed.error.issues;
    throw new Error(`Invalid package.json at ${issue?.path.join(".")}: ${issue?.message}`);
  }
  const { sowuu: manifest, ...rest } = parsed.data;
  return { id: slug(rest.name), manifest, ...rest };
}
