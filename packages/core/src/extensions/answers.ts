import type {
  ActionResult,
  Changes,
  ProcessorOutput,
  ResourceContent,
  SourceContent,
} from "@sowuu/sdk";
import { z } from "zod";
import { saidSchema } from "../said.ts";

/** What extensions return comes from code that nobody type-checked, so say precisely what is wrong. */

const json = z.union([z.json(), z.undefined()]);
const files = z.record(z.string(), z.union([z.string(), z.instanceof(Uint8Array)])).optional();
const content = {
  title: z.string(),
  meta: z.record(z.string(), json).optional(),
  body: z.string(),
  files,
};

const contentSchema = z.strictObject(content);
const sourceContentSchema = z.strictObject({
  ...content,
  said: saidSchema.optional(),
  keepsFiles: z.boolean().optional(),
});
const changesSchema = z.object({
  items: z.array(z.object({ id: z.string(), version: z.string() })),
  deleted: z.array(z.string()).optional(),
  absorbed: z.array(z.object({ id: z.string(), into: z.string() })).optional(),
  cursor: z.json().optional(),
  more: z.boolean().optional(),
});
const actionSchema = z.strictObject({
  set: z.record(z.string(), json).optional(),
  title: z.string().optional(),
  body: z.string().optional(),
  files,
  delete: z.boolean().optional(),
  message: z.string().optional(),
});
const outputsSchema = z.array(
  z.union([
    z.strictObject({ path: z.string(), deleted: z.literal(true) }),
    z.strictObject({ path: z.string(), deleted: z.literal(false).optional(), ...content }),
  ]),
);

function check<T>(schema: z.ZodType, value: unknown, what: string): T {
  const { error } = schema.safeParse(value);
  if (!error) return value as T;
  const issues = error.issues.slice(0, 3).map(({ path, message, ...issue }) => {
    // Of an output, the form with content is the one that people mean.
    const inner = "errors" in issue ? issue.errors.at(-1)?.[0] : undefined;
    const at = [...path, ...(inner?.path ?? [])].join(".");
    return `${at ? `\`${at}\`: ` : ""}${inner?.message ?? message}`;
  });
  const clean = issues.map((issue) => issue.trim().replace(/\.+$/, ""));
  throw new Error(`${what} returned something wrong. ${clean.join(". ")}`);
}

export const checkContent = (value: unknown, what: string): ResourceContent =>
  check(contentSchema, value, what);
export const checkSourceContent = (value: unknown): SourceContent =>
  check(sourceContentSchema, value, "`fetch` of the source");
export const checkChanges = (value: unknown): Changes =>
  check(changesSchema, value, "`changes` of the source");
export const checkResult = (value: unknown, what: string): ActionResult =>
  check(actionSchema, value, what);
export const checkOutputs = (value: unknown): ProcessorOutput[] =>
  check(outputsSchema, value, "`run` of the processor");
