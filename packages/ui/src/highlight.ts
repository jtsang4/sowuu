export type TokenKind = "comment" | "string" | "number" | "keyword" | "added" | "removed" | null;
export interface CodeToken {
  text: string;
  kind: TokenKind;
}

const words = (text: string) => new Set(text.split(" "));
const C_LIKE = words(
  "abstract as async await break case catch class const continue default defer delete do else enum export extends false final finally fn for from func function go if impl implements import in instanceof interface let match mod mut namespace new nil null of override package private protected public pub range return self static struct super switch this throw throws trait true try type typeof undefined use using var void where while yield",
);
const SCRIPT = words(
  "and as assert async await begin break case class continue def del do done elif else elsif end esac except export false finally fi for from function global if import in is lambda local module nil None not or pass raise return self set then True False true try unless until while with yield",
);
const SQL = words(
  "add all alter and as asc begin between by case commit constraint create delete desc distinct drop else end exists foreign from full group having in index inner insert into is join key left like limit not null on or order outer primary references right select set table then transaction union unique update using values view when where with",
);

const STRING = String.raw`"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'`;
const NUMBER = String.raw`\b(?:0x[\da-f]+|\d[\d_]*(?:\.\d+)?(?:e[+-]?\d+)?)\b`;
const WORD = String.raw`[A-Za-z_$][\w$]*`;
const grammar = (comment: string, string: string) =>
  new RegExp(`(${comment})|(${string})|(${NUMBER})|(${WORD})`, "gi");
const SLASHES = grammar(
  String.raw`\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)`,
  `${STRING}|${"`(?:[^`\\\\]|\\\\.)*`"}`,
);
const HASH = grammar(String.raw`(?<![\w$&{])#[^\n]*`, STRING);
const DASHES = grammar(String.raw`--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)`, STRING);
const MARKUP = grammar(String.raw`<!--[\s\S]*?(?:-->|$)`, STRING);

const LANGUAGES: [names: string, pattern: RegExp, keywords: Set<string>][] = [
  [
    "js jsx ts tsx javascript typescript json jsonc json5 c h cpp cs java kotlin kt go rust rs swift php dart scala css scss less proto",
    SLASHES,
    C_LIKE,
  ],
  [
    "sh bash zsh shell console fish py python rb ruby yaml yml toml ini dockerfile make makefile nix perl r elixir",
    HASH,
    SCRIPT,
  ],
  ["sql sqlite postgres mysql lua", DASHES, SQL],
  ["html xml svg vue svelte astro", MARKUP, C_LIKE],
];

/** Enough structure to read code more easily, for the common languages, in very little time. */
export function highlight(code: string, language: string): CodeToken[] {
  const name =
    language
      .trim()
      .split(/[\s:{,]/)[0]
      ?.toLowerCase() ?? "";
  if (name === "diff" || name === "patch") {
    return code.split(/(?<=\n)/).map((text) => ({
      text,
      kind: /^\+(?!\+\+)/.test(text) ? "added" : /^-(?!--)/.test(text) ? "removed" : null,
    }));
  }
  const found = LANGUAGES.find(([names]) => name && names.split(" ").includes(name));
  if (!found || code.length > 30_000) return [{ text: code, kind: null }];
  const [, pattern, keywords] = found;
  const tokens: CodeToken[] = [];
  let end = 0;
  let plain = "";
  const push = (text: string, kind: TokenKind) => {
    if (kind === null) {
      plain += text;
      return;
    }
    if (plain) tokens.push({ text: plain, kind: null });
    plain = "";
    tokens.push({ text, kind });
  };
  for (const match of code.matchAll(pattern)) {
    const [text, comment, string, number, word] = match;
    if (match.index > end) push(code.slice(end, match.index), null);
    end = match.index + text.length;
    const isKeyword = word && keywords.has(keywords === SQL ? word.toLowerCase() : word);
    push(
      text,
      comment ? "comment" : string ? "string" : number ? "number" : isKeyword ? "keyword" : null,
    );
  }
  push(code.slice(end), null);
  if (plain) tokens.push({ text: plain, kind: null });
  return tokens;
}
