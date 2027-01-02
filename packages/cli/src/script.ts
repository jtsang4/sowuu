import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { text } from "node:stream/consumers";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";
import type { Field, Fields, Json, Values } from "@sowuu/sdk";
import type { InputOf, Outcome, ScriptCall, ScriptDefinition } from "@sowuu/sdk/script";
import type { ScriptApi } from "@sowuu/core/core";
import { format } from "@sowuu/core/document";
import { checkContent } from "@sowuu/core/extensions/answers";
import { optionsOf } from "@sowuu/core/extensions/check";
import { validate } from "@sowuu/core/extensions/fields";
import { setting } from "@sowuu/core/extensions/manifest";
import { perform } from "@sowuu/core/extensions/perform";
import { describeError } from "@sowuu/core/extensions/protocol";
import { BACKGROUND } from "@sowuu/core/extensions/process";
import type { Client } from "@sowuu/core/ipc";
import { INDEX, isWithin, pathOf, safeFileName, safeId, typeOf } from "@sowuu/core/names";
import { encodeFiles } from "@sowuu/core/wire";
import { z } from "zod";
import { exposeCommand } from "./launch.ts";
import { nearby, pathAt, placeOf, shown, uriAt } from "./places.ts";

const definitionSchema = z.object({
  description: z.string().trim().min(1),
  background: z.boolean().optional(),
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

/** A process that only reads gets the code in the address itself. */
const isFile = (bundle: string) => !bundle.startsWith("data:");
const versionOf = (bundle: string) => {
  const code = isFile(bundle)
    ? fs.readFileSync(bundle)
    : Buffer.from(bundle.slice(bundle.indexOf(",") + 1), "base64");
  return createHash("sha256").update(code).digest("hex");
};

/** Compile without importing the module. Even top-level statements must wait for the caller. */
export async function scriptVersion(client: Client, file: string): Promise<string> {
  const { bundle } = await client.openScript({ file: pathAt(file) });
  try {
    return versionOf(bundle);
  } finally {
    if (isFile(bundle)) fs.rmSync(bundle, { force: true });
  }
}

/** Compiles a script and reads what it says about itself. */
export async function loadScript(
  client: Client,
  file: string,
  expected?: string,
): Promise<LoadedScript> {
  const { id, bundle, ...place } = await client.openScript({ file });
  try {
    if (expected !== undefined && expected !== versionOf(bundle)) {
      throw new Error("The script has changed. Nothing was run");
    }
    const module = (await import(isFile(bundle) ? pathToFileURL(bundle).href : bundle)) as {
      default?: unknown;
    };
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
    if (isFile(bundle)) fs.rmSync(bundle, { force: true });
  }
}

/**
 * Runs a script in this process, so that it has the present directory, the input, and the output. Returns
 * null when it only explained itself.
 */
export async function runScript(
  client: Client,
  root: string,
  file: string,
  args: string[],
  actor: string,
  {
    ifVersion,
    inputJson,
    readOnly,
  }: { ifVersion?: string; inputJson?: boolean; readOnly?: boolean } = {},
): Promise<{ outcome: unknown; reminds: boolean } | null> {
  // In the trial space, an error shows the line in the source.
  const inTrial = process.env.SOWUU_DEV === "1";
  if (inTrial) process.setSourceMapsEnabled(true);
  const path = pathAt(file);
  // After the setup, the skills are only there once the extensions have started. This waits for them.
  if (!fs.existsSync(path)) await client.skills();
  if (!fs.existsSync(path)) {
    throw new Error(
      `There is no file ${path}. Paths begin at the present directory. A path in a SKILL.md begins at ` +
        "the directory of that file, so put that in front",
    );
  }
  exposeCommand();
  const { id, device, skillDir, definition } = await loadScript(client, path, ifVersion);
  const { description, input: fields = {} } = definition;
  const command = `sowuu run ${shown(file)}`;
  const input = inputJson
    ? await jsonOptions(fields, args, root)
    : readOptions({ command, description, fields }, args, root);
  if (!input) return null;
  const services = servicesFor(client, id, actor);
  await checkExists(fields, input, root, services.resources);
  // Whoever reads the output may have had enough, such as `head`. The script still finishes its work.
  for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {});
  const inherited = inBackground();
  // A limited agent's parent has already registered the background work with Sowuu.
  const background = definition.background || (inherited && !readOnly);
  if (background) await client.working({ pid: process.pid, running: true });
  try {
    if (background && !inherited) process.env[BACKGROUND] = "1";
    const outcome = await definition.run({
      input: input as InputOf<Fields>,
      device,
      skillDir,
      ...services,
    });
    const saved = outcome as Partial<Outcome> | null | undefined;
    const reminds =
      typeof saved?.dir === "string" && typeof saved?.uri === "string"
        ? Boolean(
            await client
              .answerScript({ id, method: "reminds", params: { uri: saved.uri } })
              .catch(() => false),
          )
        : false;
    return { outcome: outcome ?? null, reminds };
  } catch (error) {
    // Only what the author did not mean to throw needs a trace.
    const isMeant =
      error instanceof Error && (error.name === "Unavailable" || error.constructor === Error);
    if (inTrial && !isMeant) console.error(error);
    throw new Error(describeError(error), { cause: error });
  } finally {
    if (background && !inherited) delete process.env[BACKGROUND];
    if (background) await client.working({ pid: process.pid, running: false });
  }
}

const kindOf = ({ type, options }: Field) =>
  options ? options.join("|") : type === "resource" ? "path" : type;
const textOf = (value: Json) => (typeof value === "string" ? value : JSON.stringify(value));

/** Whether an extension started this command, and not the user or an agent that they talk to. */
export const inBackground = (): boolean => process.env[BACKGROUND] !== undefined;

/** One line for each option, in columns. */
function describeOptions(fields: Fields): string[] {
  const rows = Object.entries(fields).map(([name, field]) => {
    const notes = [
      field.required && field.default === undefined && "(required)",
      field.default !== undefined && `(default: ${textOf(field.default)})`,
    ];
    const about = [field.description ?? field.label, ...notes].filter(Boolean).join(" ");
    return [`--${name}`, kindOf(field), about] as const;
  });
  const [first, second] = ([0, 1] as const).map((i) =>
    Math.max(...rows.map((row) => row[i].length)),
  );
  return rows.map(([name, kind, about]) =>
    `  ${name.padEnd(first!)}  ${kind.padEnd(second!)}  ${about}`.trimEnd(),
  );
}

/** The input in the options of a command. With `--help`, it prints what there is and returns null. */
export function readOptions(
  { command, description, fields }: { command: string; description: string; fields: Fields },
  args: string[],
  root: string,
): Values | null {
  const help = [
    description,
    "",
    `Usage: ${command}${optionsOf(fields)}`,
    ...(Object.keys(fields).length > 0 ? ["", ...describeOptions(fields)] : []),
  ].join("\n");
  if (args.some((arg) => arg === "--help" || arg === "-h")) {
    console.log(help);
    return null;
  }
  try {
    return readInput(fields, args, root);
  } catch (error) {
    throw new Error(`${(error as Error).message}\n\n${help}`, { cause: error });
  }
}

/** Arrays stay arrays, including commas inside an entry. Only resource paths change into addresses. */
async function jsonOptions(fields: Fields, args: string[], root: string): Promise<Values> {
  if (args.length) throw new Error("With --input-json put all script options in the JSON object");
  const given = z.record(z.string(), z.json()).parse(JSON.parse(await text(process.stdin)));
  for (const [name, value] of Object.entries(given)) {
    if (fields[name]?.type === "resource" && typeof value === "string") {
      given[name] = uriAt(root, value) ?? value;
    }
  }
  const valid = validate(fields, given);
  for (const [name, value] of Object.entries(given)) {
    if (!isDeepStrictEqual(valid[name], value))
      throw new Error(`Use the declared JSON type for "${name}"`);
  }
  return valid;
}

/** `--name value` for each input. A list is written with commas, or as the same option several times. */
function readInput(fields: Fields, args: string[], root: string): Values {
  const options = Object.fromEntries(
    Object.entries(fields).map(([name, { type }]) => [
      name,
      { type: type === "boolean" ? ("boolean" as const) : ("string" as const), multiple: true },
    ]),
  );
  const { values } = parseArgs({ args, options, allowNegative: true });
  const given = Object.entries(values as Record<string, Json[]>).map(([name, all]) => {
    const field = fields[name] as Field;
    if (field.type === "list") return [name, (all as string[]).join(",")];
    const last = all.at(-1) as Json;
    if (field.type !== "resource" || last === "") return [name, last];
    return [name, addressFor(`--${name}`, field, last as string, root)];
  });
  return validate(fields, Object.fromEntries(given) as Values);
}

/** The address for a field that refers to content, which people name by its path. */
export function addressFor(name: string, field: Field, path: string, root: string): string {
  const uri = uriAt(root, path);
  const type = uri ? typeOf(pathOf(uri)) : "";
  if (!uri || !isWithin(type, field.of ?? "")) throw noContent(name, field, path);
  return uri;
}

export const noContent = (name: string, { of }: Field, path: string, hint?: string) =>
  new Error(
    `${name}: There is no ${of ?? "content"} at ${path}. ` +
      (hint ?? `Give the path of its directory, as \`sowuu ls${of ? ` ${of}` : ""}\` prints it`),
  );

/** Whoever names content means something that exists. */
async function checkExists(
  fields: Fields,
  input: Values,
  root: string,
  { read }: Pick<ScriptCall["resources"], "read">,
): Promise<void> {
  for (const [name, field] of Object.entries(fields)) {
    const uri = input[name];
    if (field.type !== "resource" || typeof uri !== "string" || (await read(uri))) continue;
    throw noContent(`--${name}`, field, placeOf(root, uri), nearby(root, uri));
  }
}

/**
 * The path comes first, because the next command needs it. By now the work is done, so a script that returns
 * something else must not look as if it had failed, or somebody does the work twice.
 */
export const describeOutcome = (outcome: unknown, isOnlyHere: boolean, reminds = false): string => {
  const { dir, message, tentative } = Object(outcome) as Partial<Outcome>;
  if (typeof dir !== "string") {
    const text = message ?? outcome;
    return typeof text === "string" ? text : JSON.stringify(text, null, 2);
  }
  return [
    shown(dir),
    message,
    reminds && "A reminder comes 4 hours before, unless they have already seen it on the Overview.",
    tentative && "Offline: another device may have been first.",
    isOnlyHere && "Only on this device: it receives changes and sends none.",
  ]
    .filter(Boolean)
    .join("\n");
};

/** The same answers as the collector gets, and changes of what belongs to the extension. */
function servicesFor(
  client: Client,
  id: string,
  actor: string,
): Pick<ScriptCall, "safeId" | "safeFileName" | "settings" | "secrets" | "localDir" | "resources"> {
  const ask = async <M extends keyof ScriptApi>(
    method: M,
    params: Parameters<ScriptApi[M]>[0],
  ): Promise<Awaited<ReturnType<ScriptApi[M]>>> =>
    (await client.answerScript({ id, method, params })) as Awaited<ReturnType<ScriptApi[M]>>;
  return {
    safeId,
    safeFileName,
    localDir: () => ask("localDir", undefined),
    settings: { get: async (name) => (await ask("setting", name)) ?? undefined },
    secrets: { get: async (name) => (await ask("secret", name)) ?? undefined },
    resources: {
      list: (prefix) => ask("list", prefix),
      read: (uri) => ask("read", uri),
      search: (query, options = {}) => ask("search", { query, ...options }),
      changes: (request = {}) => ask("changesSince", request),
      async create(type, creation, input = {}) {
        const valid = validate(creation.input ?? {}, input as Values);
        const answer = await creation.run({ input: valid, actor });
        const { files = {}, ...content } = checkContent(answer, "What creates it");
        return ask("create", { type, content: { ...content, files: encodeFiles(files) }, actor });
      },
      update: (uri, action, input = {}) =>
        perform(
          action,
          { uri, input: input as Values, actor },
          {
            latest: (request) => ask("latest", request),
            change: ({ result: { files = {}, ...result }, ...request }) =>
              ask("change", { ...request, result: { ...result, files: encodeFiles(files) } }),
          },
        ),
      async write(uri, { title, meta, body, files = {} }) {
        const all = { ...encodeFiles(files), [INDEX]: format({ title, ...meta }, body) };
        const { dir } = await ask("write", { uri, files: all, actor });
        return { uri, dir };
      },
    },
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
