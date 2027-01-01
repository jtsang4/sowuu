import { linkPath } from "./names.ts";
import type { Json, Values } from "@sowuu/sdk";
import { Document, isMap, isScalar, Lexer, parseDocument as parseYaml, visit } from "yaml";

/** `index.md`: optional YAML frontmatter followed by Markdown. */
export interface MarkdownDocument {
  meta: Values;
  body: string;
}

/** It ends at the first line that is just `---`, which can be the second line of the file. */
const FRONTMATTER = /^\uFEFF?---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)??---[ \t]*(?:\r?\n|$)/;

/** Frontmatter as it is written: `1.10` and `007` stay what they are, because nothing is a number. */
const AS_WRITTEN = { schema: "failsafe" } as const;

interface Split {
  yaml: Document;
  body: string;
}

function frontmatter(text: string): { source: string; body: string } | null {
  const match = FRONTMATTER.exec(text);
  return match && { source: match[1] ?? "", body: text.slice(match[0].length) };
}

/** For changing fields. Returns null when the frontmatter is not a valid YAML mapping. */
export function split(text: string): Split | null {
  const parts = frontmatter(text);
  if (!parts) return { yaml: new Document({}, AS_WRITTEN), body: text };
  const yaml = parseYaml(parts.source, AS_WRITTEN) as unknown as Document;
  if (yaml.errors.length > 0) return null;
  yaml.contents ??= new Document({}, AS_WRITTEN).contents;
  return isMap(yaml.contents) ? { yaml, body: parts.body } : null;
}

export function join({ yaml, body }: Split): string {
  const isEmpty = isMap(yaml.contents) && yaml.contents.items.length === 0;
  if (isEmpty && !yaml.comment && !yaml.commentBefore) return body;
  return `---\n${yaml.toString({ lineWidth: 0 }).trimEnd()}\n---\n${body}`;
}

export function parse(text: string): MarkdownDocument {
  const parts = frontmatter(text);
  if (!parts) return { meta: {}, body: text };
  const yaml = parseYaml(parts.source);
  if (yaml.errors.length > 0) return { meta: {}, body: text };
  if (yaml.contents === null) return { meta: {}, body: parts.body };
  if (!isMap(yaml.contents)) return { meta: {}, body: text };
  try {
    // Leading zeros are significant in phone numbers and references, even without quotes.
    visit(yaml, {
      Scalar(_, node) {
        if (typeof node.value === "number" && node.source && /^0\d+$/.test(node.source))
          node.value = node.source;
      },
    });
    // JSON round trip: YAML dates and other rich values become plain JSON.
    return { meta: JSON.parse(JSON.stringify(yaml.toJS() ?? {})) as Values, body: parts.body };
  } catch {
    // References that lead nowhere, or that would grow without end.
    return { meta: {}, body: text };
  }
}

export function format(meta: Values, body: string): string {
  const clean = Object.fromEntries(
    Object.entries(meta).filter(([, value]) => value !== null && value !== undefined),
  );
  return join({ yaml: new Document(clean), body: body.endsWith("\n") ? body : `${body}\n` });
}

/**
 * Applies field changes while keeping the user's comments and key order. `null` removes a field, and
 * `undefined` leaves it alone, because JSON loses that on the way from another process.
 */
export function update(text: string, set: Values, body?: string): string {
  const parts = split(text);
  if (!parts)
    throw new Error("index.md has invalid frontmatter. Fix it before changing its fields.");
  for (const [key, value] of Object.entries(set)) {
    if (value === undefined) continue;
    if (value === null) parts.yaml.delete(key);
    // Written and read again, so that the text "123" gets the quotes it needs.
    else setField(parts.yaml, key, parseYaml(new Document(value).toString(), AS_WRITTEN).contents);
  }
  return join({ yaml: parts.yaml, body: body ?? parts.body });
}

/** Replaces the value of a field and keeps the comment behind it. */
export function setField(yaml: Document, key: string, value: unknown): void {
  const before = yaml.get(key, true);
  if (isScalar(before) && isScalar(value)) value.comment ??= before.comment;
  yaml.set(key, value);
}

/** The comments in the frontmatter, each with its `#`. */
export function commentsIn(text: string): string[] {
  const { source = "" } = frontmatter(text) ?? {};
  return [...new Lexer().lex(source)].filter((token) => token.startsWith("#"));
}

export function titleOf(doc: MarkdownDocument, fallback: string): string {
  // One line, because lists have one for each resource.
  const title = typeof doc.meta.title === "string" && doc.meta.title.replace(/\s+/g, " ").trim();
  if (title) return title;
  const heading = /^#{1,3}[ \t]+(.+?)[ \t#]*$/m.exec(doc.body.slice(0, 5000));
  return heading?.[1] ?? fallback;
}

/** What `uriOf` writes, and letters of any script that somebody wrote without encoding them. */
const LINK =
  /sowuu:\/\/((?:[\w%/.~-]|[^\x00-\x7f\s\p{Ps}\p{Pe}\p{Pi}\p{Pf}、。，．；：？！…—])+)/gu;

/** Every resource address mentioned in the document, without fragments. */
export function linksIn(text: string): string[] {
  const found = new Set<string>();
  for (const [uri, rest = ""] of text.matchAll(LINK)) {
    const path = linkPath(uri.replace(/\.+$/, ""));
    if (path) found.add(path);
    // In "see sowuu://personal/note/plan的内容" or "_sowuu://personal/note/plan_" the address can end earlier.
    const [, plain] =
      /^([a-z0-9][a-z0-9/-]*[a-z0-9])(?:[^\x00-\x7f].*|[-_~.]+)$/su.exec(rest) ?? [];
    if (plain) found.add(plain);
  }
  return [...found];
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
