import type { Client } from "@sowuu/core/ipc";

/** A resource with everything the core knows about it. */
export type FullResource = NonNullable<Awaited<ReturnType<Client["read"]>>>;

export const isImage = (path: string) => /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(path);

/** The title stands above the text, so the heading it came from is not shown again. */
export function textBelowTitle({ title, body }: { title: string; body: string }): string {
  const [line, heading] = /^\s*#[ \t]+(.+?)[ \t#]*(?:\n|$)/.exec(body) ?? [];
  return line && heading === title ? body.slice(line.length) : body;
}
