import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionManifest } from "@sowuu/sdk";
import { z } from "zod";
import { addressKey, isAddressPath, slug } from "../names.ts";
import { check } from "./fields.ts";

const entry = z
  .string()
  .refine((path) => !path.split(/[\\/]/).includes("..") && !/^[\\/]/.test(path));

/** One input, as the manifest and scripts describe it. */
export const setting = z
  .object({
    type: z.enum(["string", "text", "number", "boolean", "enum", "list", "resource"]),
    label: z.string().optional(),
    description: z.string().optional(),
    required: z.boolean().optional(),
    default: z.json().optional(),
    options: z.array(z.string()).optional(),
    of: z.string().refine(isAddressPath, "Not a type").optional(),
    perDevice: z.boolean().optional(),
  })
  .transform((field, ctx) => {
    if (field.type === "enum" && !field.options?.length) {
      ctx.addIssue({ code: "custom", message: "An enum needs `options`" });
      return z.NEVER;
    }
    if (field.default === undefined) return field;
    try {
      // "false" has to become false, as it does when somebody enters it.
      return { ...field, default: check("default", field, field.default) };
    } catch (error) {
      ctx.addIssue({ code: "custom", message: (error as Error).message });
      return z.NEVER;
    }
  });

const manifestSchema = z.object({
  title: z.string().min(1),
  description: z.string().optional(),
  api: z.literal(1),
  collector: entry.optional(),
  types: entry.optional(),
  ui: entry.optional(),
  skill: entry.optional(),
  owns: z.array(
    z.string().refine((path) => isAddressPath(path) && !/^system(\/|$)/.test(addressKey(path))),
  ),
  translations: z.record(z.string(), entry).optional(),
  permissions: z
    .object({
      network: z.array(z.string()).optional(),
      secrets: z.array(z.string()).optional(),
      files: z.array(z.string()).optional(),
    })
    .optional(),
  // They are written as `name=value` on the command line.
  settings: z.record(z.string().regex(/^[a-z][\w-]*$/i, "Not a valid name"), setting).optional(),
}) satisfies z.ZodType<ExtensionManifest>;

const platforms = z.union([z.string().transform((one) => [one]), z.array(z.string())]).default([]);

const packageSchema = z.object({
  name: z.string(),
  version: z.string().default("0.0.0"),
  dependencies: z.record(z.string(), z.string()).default({}),
  os: platforms,
  cpu: platforms,
  sowuu: manifestSchema,
});

export interface ExtensionPackage {
  /** Safe in file names and addresses: `@me/sowuu-lark` becomes `me-sowuu-lark`. */
  id: string;
  name: string;
  version: string;
  manifest: ExtensionManifest;
  dependencies: Record<string, string>;
  /** As npm defines them, for example `["darwin"]` or `["!win32"]`. */
  os: string[];
  cpu: string[];
}

/** Why its collector cannot run on this system, or null when it can. Everything else always can. */
export function platformProblem({ os, cpu }: Pick<ExtensionPackage, "os" | "cpu">): string | null {
  const fits = (rules: string[], value: string) =>
    !rules.includes(`!${value}`) &&
    (rules.every((rule) => rule.startsWith("!")) || rules.includes(value) || rules.includes("any"));
  if (fits(os, process.platform) && fits(cpu, process.arch)) return null;
  const names: Record<string, string> = { darwin: "macOS", win32: "Windows", linux: "Linux" };
  const name = (value: string) => names[value] ?? value;
  const list = (rules: string[]) =>
    rules.map((v) => (v.startsWith("!") ? `not ${name(v.slice(1))}` : name(v))).join(", ");
  return `It is only for ${[list(os), list(cpu)].filter(Boolean).join(" with ")}`;
}

/** Texts per language. A broken file costs only the translation. */
export function readTranslations(dir: string, { translations = {} }: ExtensionManifest) {
  const result: Record<string, Record<string, string>> = {};
  for (const [language, file] of Object.entries(translations)) {
    try {
      const json: unknown = JSON.parse(readFileSync(join(dir, file), "utf8"));
      result[language] = z.record(z.string(), z.string()).parse(json);
    } catch (error) {
      console.error(`Cannot read ${file} of the extension in ${dir}`, error);
    }
  }
  return result;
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
  const { api, backend } = (json as { sowuu: { api?: unknown; backend?: unknown } }).sowuu;
  if (typeof api === "number" && api > 1) {
    throw new Error("This extension needs a newer version of Sowuu. Update Sowuu on this device");
  }
  if (api !== 1) {
    throw new Error("This extension needs another version of Sowuu");
  }
  if (backend !== undefined) {
    throw new Error(
      "This extension was written for Sowuu 0.3. Its author has to split `backend` into `collector` and `types`",
    );
  }
  const parsed = packageSchema.safeParse(json);
  if (!parsed.success) {
    const [issue] = parsed.error.issues;
    throw new Error(`Invalid package.json at ${issue?.path.join(".")}: ${issue?.message}`);
  }
  const { sowuu: manifest, ...rest } = parsed.data;
  return { id: slug(rest.name), manifest, ...rest };
}
