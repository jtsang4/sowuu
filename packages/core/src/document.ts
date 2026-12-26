import type { Json, Values } from "@sowuu/sdk";
import { Document, isMap, parseDocument as parseYaml } from "yaml";

/** `index.md`: optional YAML frontmatter followed by Markdown. */
export interface MarkdownDocument {
  meta: Values;
  body: string;
}

const FRONTMATTER = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)(?:\r?\n)?---[ \t]*(?:\r?\n|$)/;

interface Split {
  yaml: Document;
  body: string;
}

/** Returns null when the frontmatter is not a valid YAML mapping. */
export function split(text: string): Split | null {
  const match = FRONTMATTER.exec(text);
  if (!match) return { yaml: new Document({}), body: text };
  const yaml = parseYaml(match[1] ?? "");
  if (yaml.errors.length > 0) return null;
  if (yaml.contents === null) return { yaml: new Document({}), body: text.slice(match[0].length) };
  if (!isMap(yaml.contents)) return null;
  return { yaml: yaml as unknown as Document, body: text.slice(match[0].length) };
}

export function join({ yaml, body }: Split): string {
  if (isMap(yaml.contents) && yaml.contents.items.length === 0) return body;
  return `---\n${yaml.toString({ lineWidth: 0 }).trimEnd()}\n---\n${body}`;
}

export function metaOf(yaml: Document): Values {
  // JSON round trip: YAML dates and other rich values become plain JSON.
  return JSON.parse(JSON.stringify(yaml.toJS() ?? {})) as Values;
}

export function parse(text: string): MarkdownDocument {
  const parts = split(text);
  return parts ? { meta: metaOf(parts.yaml), body: parts.body } : { meta: {}, body: text };
}

export function format(meta: Values, body: string): string {
  const clean = Object.fromEntries(
    Object.entries(meta).filter(([, value]) => value !== null && value !== undefined),
  );
  return join({ yaml: new Document(clean), body: body.endsWith("\n") ? body : `${body}\n` });
}

/** Applies field changes while keeping the user's comments and key order. `null` removes a field. */
export function update(text: string, set: Values, body?: string): string {
  const parts = split(text);
  if (!parts)
    throw new Error("index.md has invalid frontmatter. Fix it before changing its fields.");
  for (const [key, value] of Object.entries(set)) {
    if (value === null) parts.yaml.delete(key);
    else parts.yaml.set(key, value);
  }
  return join({ yaml: parts.yaml, body: body ?? parts.body });
}

export function titleOf(doc: MarkdownDocument, fallback: string): string {
  if (typeof doc.meta.title === "string" && doc.meta.title.trim()) return doc.meta.title.trim();
  const heading = /^#{1,3}[ \t]+(.+?)[ \t#]*$/m.exec(doc.body.slice(0, 5000));
  return heading?.[1] ?? fallback;
}

/** Every resource address mentioned in the document, without fragments. */
export function linksIn(text: string): string[] {
  const found = text.matchAll(/sowuu:\/\/([a-z0-9][a-z0-9/-]*[a-z0-9])/g);
  return [...new Set(Array.from(found, (m) => m[1] as string))];
}

export function sameJson(a: Json | undefined, b: Json | undefined): boolean {
  return canonical(a) === canonical(b);
}

export function canonical(value: Json | undefined): string {
  if (value === undefined) return "";
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}
