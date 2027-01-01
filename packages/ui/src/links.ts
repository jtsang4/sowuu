import { Marked, type Token } from "marked";

export type { FindLink, Place } from "@sowuu/sdk/ui";

/** `[[name]]`, `[[name|shown instead]]`, or `![[name]]` for a picture. */
export interface NameLink {
  type: "name";
  raw: string;
  target: string;
  text: string;
  embed: boolean;
}

export const isImage = (path: string): boolean => /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(path);

/** A known attachment. Keep the file name out of the URL path so the browser cannot resolve it as a relative URL. */
export const imageSource = (uri: string, file: string, hash = "") =>
  `${uri.replace(/^sowuu:/, "sowuu-file:")}?file=${encodeURIComponent(file)}&v=${hash}`;

const withNames = new Marked({
  extensions: [
    {
      name: "name",
      level: "inline",
      start: (text) => /!?\[\[/.exec(text)?.index,
      tokenizer(text) {
        // `[[1]](https://…)` and `[[1]]` with a definition of `[1]` are links of Markdown.
        const match = /^(!?)\[\[(?!\s)([^[\]|\n]+)(?:\|([^[\]\n]*))?\]\](?![([])/.exec(text);
        if (!match) return undefined;
        const [raw, embed, target = "", shown] = match;
        if (this.lexer.tokens.links[target.toLowerCase()]) return undefined;
        return {
          type: "name",
          raw,
          target: target.trim(),
          text: shown?.trim() || target.trim(),
          embed: embed === "!",
        } satisfies NameLink;
      },
    },
  ],
});

export const lexWithNames = (text: string): Token[] => withNames.lexer(text);
