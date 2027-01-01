import { Marked, type Token } from "marked";

/** Somewhere a link can lead. */
export interface Place {
  href: string;
  /** What tells it apart from others with the same name. */
  label: string;
}

/**
 * Finds what a link means that is no web address. Several places: each of them has this name. None: it leads
 * nowhere, and the text says so. `undefined`: it is about something else, and looks as if nobody had asked.
 */
export type FindLink = (target: string, by: "path" | "name") => Place[] | undefined;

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
