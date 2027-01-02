import { marked, type MarkedToken, type Token, type Tokens } from "marked";
import type { MarkdownSource } from "@sowuu/sdk/ui";
import { decode, type Extra, withoutHtml } from "./html.ts";
import { imageSource, isImage, lexWithNames, type NameLink } from "./links.ts";

export const tokensOf = (text: string, { links }: MarkdownSource) =>
  links ? lexWithNames(text) : marked.lexer(text, { gfm: true });

type Picture = Tokens.Image | (NameLink & { embed: true });

export function isPicture(token: MarkedToken | Extra | NameLink): token is Picture {
  return token.type === "image" || (token.type === "name" && token.embed && isImage(token.target));
}

/** Only a single image in the same authored resource can be shown in the text or on a card. */
export function pictureOf(token: Picture, source?: MarkdownSource) {
  const name = token.type === "name";
  const href = decode(name ? token.target : token.href);
  const alt = decode(token.text) || href;
  const places = source?.links?.(href, name ? "name" : "path");
  const one = places?.length === 1 ? places[0] : undefined;
  const src =
    source?.authored && one && one.href.startsWith(`${source.uri}/`) && isImage(one.label)
      ? imageSource(source.uri, one.label, source.revision)
      : undefined;
  return { src, alt, places };
}

/** The pictures the caller of Markdown shows separately, in their order, each once. */
export function imagesIn(text: string, source: MarkdownSource): { src: string; alt: string }[] {
  const found = new Map<string, string>();
  const look = (tokens: Token[]): void => {
    for (const token of withoutHtml(tokens) as (MarkedToken | Extra | NameLink)[]) {
      if (isPicture(token)) {
        const { src, alt } = pictureOf(token, source);
        if (src && !found.has(src)) found.set(src, alt);
      } else if (token.type === "list") for (const item of token.items) look(item.tokens);
      else if (token.type === "table")
        for (const cell of [token.header, ...token.rows].flat()) look(cell.tokens);
      else if ("tokens" in token && token.tokens) look(token.tokens);
    }
  };
  if (source.authored) look(tokensOf(text, source));
  return [...found].map(([src, alt]) => ({ src, alt }));
}
