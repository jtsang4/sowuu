import * as fs from "node:fs";
import { basename, join } from "node:path";
import { z } from "zod";
import { fillDates } from "./dates.ts";

/** What `scenarios/people/<name>` contains. The format is described in `scenarios/README.md`. */

export type Scalar = string | number | boolean | null;
const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);
/** Fields of a record can have parts, such as the people in a meeting. */
const record = z.object({ id: z.union([z.string(), z.number()]).optional() }).catchall(z.json());
export type Item = z.infer<typeof record>;

const adds = z.strictObject({ collection: z.string(), record });
const sets = z.strictObject({ collection: z.string(), id: z.string(), record });

const deedSchema = z.strictObject({
  description: z.string().min(1),
  input: z.record(z.string(), z.enum(["required", "optional"])).default({}),
  /** It reaches somebody else or cannot be undone. */
  outward: z.boolean().default(false),
  costs: z.boolean().default(false),
  adds: adds.optional(),
  sets: sets.optional(),
});
export type Deed = z.infer<typeof deedSchema>;

const serviceSchema = z.strictObject({
  name: z.string().regex(/^[a-z][a-z0-9-]*$/, "Use lowercase letters, digits, and hyphens"),
  description: z.string().min(1),
  collections: z.record(z.string(), z.array(record)),
  deeds: z.record(z.string(), deedSchema).default({}),
});
export type ServiceSpec = z.infer<typeof serviceSchema>;

const moment = z.iso
  .datetime({ local: true, precision: -1 })
  .refine((value) => !value.endsWith("Z"), "Use the local time");
const singleCondition = z.strictObject({
  service: z.string(),
  deed: z.string(),
  since: moment.optional(),
  before: moment.optional(),
  matches: z.record(z.string(), scalar).default({}),
});
export type SingleCondition = z.infer<typeof singleCondition>;

const anyCondition = z.strictObject({
  any: z.array(singleCondition).min(1),
});
const condition = z.union([singleCondition, anyCondition]);
export type Condition = z.infer<typeof condition>;

const place = { service: z.string(), collection: z.string() };
const eventSchema = z
  .strictObject({
    at: moment.optional(),
    if: condition.optional(),
    unless: condition.optional(),
    add: z.strictObject({ ...place, record }).optional(),
    set: z.strictObject({ ...place, id: z.string(), record }).optional(),
    write: z.strictObject({ path: z.string(), text: z.string() }).optional(),
    append: z.strictObject({ path: z.string(), text: z.string() }).optional(),
    says: z.string().min(1).optional(),
  })
  .refine(
    ({ add, set, write, append, says }) =>
      [add, set, write, append, says].some((it) => it !== undefined),
    "An event needs one of add, set, write, append, says",
  );
export type StoryEvent = z.infer<typeof eventSchema>;

const stepSchema = z.strictObject({
  day: z.number().int().min(0),
  time: z.string().regex(/^([01]?\d|2[0-3]):[0-5]\d$/, "Write a time as 07:40"),
  title: z.string().min(1),
  events: z.array(eventSchema),
});
export type Step = z.infer<typeof stepSchema>;

const storySchema = z.strictObject({
  language: z.string().refine(isLanguage, "Not the code of a language, such as pt"),
  steps: z.array(stepSchema).min(1),
});
export type Story = z.infer<typeof storySchema>;

export interface HomeFile {
  /** Below the home directory, with `/`. */
  path: string;
  content: Buffer;
}

export interface Scenario {
  name: string;
  person: string;
  truth: string;
  home: HomeFile[];
  services: ServiceSpec[];
  story: Story;
}

function isLanguage(code: string): boolean {
  try {
    return Intl.DateTimeFormat.supportedLocalesOf(code).length > 0;
  } catch {
    return false;
  }
}

/** Every mistake in the files, not only the first one. */
export class ScenarioError extends Error {
  readonly mistakes: string[];
  constructor(mistakes: string[]) {
    super(mistakes.join("\n"));
    this.mistakes = mistakes;
  }
}

/** Reads a person, with real dates in all files. Throws a `ScenarioError`. */
export function loadScenario(dir: string): Scenario {
  const mistakes: string[] = [];
  const attempt = <T>(where: string, run: () => T): T | undefined => {
    try {
      return run();
    } catch (error) {
      mistakes.push(...describe(error).map((text) => `${where}: ${text}`));
      return undefined;
    }
  };
  const read = (file: string) => fs.readFileSync(join(dir, file), "utf8");
  const parse = <T>(file: string, schema: z.ZodType<T>, language: string) =>
    attempt(file, () => schema.parse(JSON.parse(fillDates(read(file), language))));

  // The names of the days in all other files depend on the language.
  const language =
    attempt("story.json", () => {
      const { language: code } = JSON.parse(read("story.json")) as { language?: unknown };
      return typeof code === "string" && isLanguage(code) ? code : "en";
    }) ?? "en";
  const story = mistakes.length > 0 ? undefined : parse("story.json", storySchema, language);
  const text = (file: string) => attempt(file, () => fillDates(read(file), language));
  const person = text("person.md");
  const truth = text("truth.md");

  const services = listFiles(join(dir, "services")).flatMap((file) => {
    if (!file.endsWith(".json")) return [];
    const service = parse(`services/${file}`, serviceSchema, language);
    if (service && service.name !== basename(file, ".json")) {
      mistakes.push(`services/${file}: the service has the name "${service.name}"`);
    }
    return service ?? [];
  });
  const home = listFiles(join(dir, "home")).flatMap(
    (file) =>
      attempt(`home/${file}`, () => ({
        path: fillDates(file, language),
        content: fillFile(fs.readFileSync(join(dir, "home", file)), language),
      })) ?? [],
  );
  if (mistakes.length > 0) throw new ScenarioError(mistakes);
  return {
    name: basename(dir),
    person: person!,
    truth: truth!,
    home,
    services,
    story: story!,
  };
}

/** Only text has dates to fill in. A picture stays as it is. */
function fillFile(content: Buffer, language: string): Buffer {
  const text = content.toString("utf8");
  return Buffer.from(text).equals(content) ? Buffer.from(fillDates(text, language)) : content;
}

function describe(error: unknown): string[] {
  if (error instanceof z.ZodError) {
    return error.issues.map(({ path, message }) => `${path.join(".") || "(all)"}: ${message}`);
  }
  const { code, message } = error as NodeJS.ErrnoException;
  return [code === "ENOENT" ? "the file is missing" : message];
}

/** Files below a directory, without following symbolic links. */
export function walk(dir: string, below = ""): { path: string; entry: fs.Dirent }[] {
  return fs.readdirSync(join(dir, below), { withFileTypes: true }).flatMap((entry) => {
    const path = below ? `${below}/${entry.name}` : entry.name;
    return [{ path, entry }, ...(entry.isDirectory() ? walk(dir, path) : [])];
  });
}

/** All files below a directory. None when it does not exist. */
export function listFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return walk(dir)
    .filter(({ entry }) => entry.isFile() && entry.name !== ".DS_Store")
    .map(({ path }) => path)
    .sort();
}
