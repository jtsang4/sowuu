import { marked } from "marked";
import type { MarkedToken, Token } from "marked";
import { decode, withoutHtml } from "./html.ts";
import type { Extra } from "./html.ts";

/** Nothing is loaded from there. */
export const isElsewhere = (href: string): boolean => /^[a-z]+:/i.test(href);
/** Where the files of a resource are for the window. */
export const baseOf = (uri: string): string => uri.replace("sowuu://", "sowuu-file://");
export const sourceOf = (base: string, href: string): string =>
  `${base}/${href.replace(/^\.\//, "")}`;

/** The images of the resource itself that its Markdown shows, in their order, each once. */
export function imagesIn(text: string, uri: string): { src: string; alt: string }[] {
  const found = new Map<string, string>();
  const look = (tokens: Token[]): void => {
    for (const token of withoutHtml(tokens) as (MarkedToken | Extra)[]) {
      if (token.type === "image") {
        const src = sourceOf(baseOf(uri), token.href);
        if (!isElsewhere(token.href) && !found.has(src)) found.set(src, decode(token.text));
      } else if (token.type === "list") for (const item of token.items) look(item.tokens);
      else if (token.type === "table")
        for (const cell of [token.header, ...token.rows].flat()) look(cell.tokens);
      else if ("tokens" in token && token.tokens) look(token.tokens);
    }
  };
  look(marked.lexer(text, { gfm: true }));
  return [...found].map(([src, alt]) => ({ src, alt }));
}
