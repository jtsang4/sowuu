import * as fs from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import type { Fields, Json, Resource, ResourceSummary, Values } from "@sowuu/sdk";
import type { ScriptCall, ScriptDefinition } from "@sowuu/sdk/script";
import { INDEX, safeFileName, safeId } from "@sowuu/core";
import type { ScriptMethod } from "@sowuu/core/core";
import { format } from "@sowuu/core/document";
import { validate } from "@sowuu/core/extensions/fields";
import { setting } from "@sowuu/core/extensions/manifest";
import { describeError } from "@sowuu/core/extensions/protocol";
import type { Client } from "@sowuu/core/ipc";
import { z } from "zod";
import { describeFields } from "./describe.ts";

const definitionSchema = z.object({
  description: z.string().trim().min(1),
  // They are written as `--name value`.
  input: z
    .record(z.string().regex(/^(?!help$|no-)[a-z][\w-]*$/i, "Not a valid name"), setting)
    .optional(),
  run: z.custom((value) => typeof value === "function", "Not a function"),
});

export interface LoadedScript {
  /** Of the extension that it belongs to. */
  id: string;
  device: ScriptCall["device"];
  skillDir: string;
  definition: ScriptDefinition;
}

/** Compiles a script and reads what it says about itself. This does not run it. */
export async function loadScript(client: Client, file: string): Promise<LoadedScript> {
  const { id, bundle, ...place } = await client.openScript({ file });
  try {
    const module = (await import(pathToFileURL(bundle).href)) as { default?: unknown };
    const { error } = definitionSchema.safeParse(module.default ?? {});
    if (error) {
      const [issue] = error.issues;
      throw new Error(
        `${file} must export defineScript({ description, input, run }) as its default export. ` +
          `\`${issue?.path.join(".")}\`: ${issue?.message}`,
      );
    }
    return { id, ...place, definition: module.default as ScriptDefinition };
  } finally {
    fs.rmSync(bundle, { force: true });
  }
}

/**
 * Runs a script in this process, so that it has the present directory, the input, and the output. Returns
 * false when it only explained itself.
 */
export async function runScript(
  client: Client,
  file: string,
  args: string[],
  actor: string,
): Promise<boolean> {
  // In the trial space, an error shows the line in the source.
  const inTrial = process.env.SOWUU_DEV === "1";
  if (inTrial) process.setSourceMapsEnabled(true);
  const path = resolve(file);
  if (!fs.existsSync(path)) {
    throw new Error(
      `There is no file ${path}. Paths begin at the present directory. A path in a SKILL.md begins at ` +
        "the directory of that file, so put that in front",
    );
  }
  const { id, device, skillDir, definition } = await loadScript(client, path);
  const { description, input: fields = {} } = definition;
  const help = [
    description,
    "",
    `Usage: sowuu run ${file}${usageOf(fields)}`,
    ...(Object.keys(fields).length > 0 ? ["", ...describeFields(fields, "  --")] : []),
  ].join("\n");
  if (args.some((arg) => arg === "--help" || arg === "-h")) {
    console.log(help);
    return false;
  }
  let input: Values;
  try {
    input = readInput(fields, args);
  } catch (error) {
    throw new Error(`${(error as Error).message}\n\n${help}`, { cause: error });
  }
  // Whoever reads the output may have had enough, such as `head`. The script still finishes its work.
  for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {});
  try {
    await definition.run({ input, device, skillDir, ...servicesFor(client, id, actor) });
  } catch (error) {
    // Only what the author did not mean to throw needs a trace.
    const isMeant =
      error instanceof Error && (error.name === "Unavailable" || error.constructor === Error);
    if (inTrial && !isMeant) console.error(error);
    throw new Error(describeError(error), { cause: error });
  }
  return true;
}

/** The options that have to be given, as they are written on the command line. */
export const usageOf = (fields: Fields): string =>
  Object.entries(fields)
    .filter(([, field]) => field.required && field.default === undefined)
    .map(([name]) => ` --${name} …`)
    .join("");

/** `--name value` for each input. A list is written with commas, or as the same option several times. */
export function readInput(fields: Fields, args: string[]): Values {
  const options = Object.fromEntries(
    Object.entries(fields).map(([name, { type }]) => [
      name,
      { type: type === "boolean" ? ("boolean" as const) : ("string" as const), multiple: true },
    ]),
  );
  const { values } = parseArgs({ args, options, allowNegative: true });
  const given = Object.entries(values as Record<string, Json[]>).map(([name, all]) => [
    name,
    fields[name]?.type === "list" ? (all as string[]).join(",") : (all.at(-1) as Json),
  ]);
  return validate(fields, Object.fromEntries(given) as Values);
}

/** The same answers as the collector gets, and what the command line can do. */
function servicesFor(
  client: Client,
  id: string,
  actor: string,
): Omit<ScriptCall, "input" | "device" | "skillDir"> {
  const ask = async <T>(method: ScriptMethod, params: unknown) =>
    (await client.answerScript({ id, method, params })) as T;
  return {
    safeId,
    safeFileName,
    settings: { get: async (name) => (await ask<Json>("setting", name)) ?? undefined },
    secrets: { get: async (name) => (await ask<string | null>("secret", name)) ?? undefined },
    resources: {
      list: (prefix) => ask<ResourceSummary[]>("list", prefix),
      read: (uri) => ask<Resource | null>("read", uri),
      search: (query, options = {}) => ask<ResourceSummary[]>("search", { query, ...options }),
      async write(uri, { title, meta, body, files = {} }) {
        const others = Object.entries(files).map(([name, content]) => [
          name,
          typeof content === "string"
            ? content
            : { base64: Buffer.from(content).toString("base64") },
        ]);
        const all = {
          ...(Object.fromEntries(others) as Record<string, string | { base64: string }>),
          [INDEX]: format({ title, ...meta }, body),
        };
        return { uri: (await client.write({ uri, files: all, actor })).uri };
      },
    },
    act: (target, action, input) => client.act({ target, action, input, actor }),
  };
}

/** Waits until everything is written, because the end of the process cuts off the rest in a pipe. */
export async function drain(): Promise<void> {
  await Promise.all(
    [process.stdout, process.stderr].map(
      (stream) =>
        new Promise<void>((done) => {
          stream.on("error", () => done());
          stream.write("", () => done());
        }),
    ),
  );
}
