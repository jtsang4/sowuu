import type { Token } from "marked";

/** What Markdown itself has no token for. `text` is ready to be shown as it is. */
export type Extra =
  | { type: "element"; name: string; tokens: Token[] }
  | { type: "plain"; text: string };

const names = (list: string) => new Set(list.split(" "));
/** Shown as what they are, without any attribute. */
const ELEMENTS = names(
  "p h1 h2 h3 h4 ul ol li dl dt dd blockquote table caption thead tbody tfoot tr th td figure figcaption " +
    "details summary div strong em del ins mark code kbd sub sup small br hr",
);
const SAME: Record<string, string> = {
  b: "strong",
  i: "em",
  cite: "em",
  dfn: "em",
  s: "del",
  strike: "del",
  samp: "code",
  tt: "code",
  var: "code",
  h5: "h4",
  h6: "h4",
  section: "div",
  article: "div",
  header: "div",
  footer: "div",
  main: "div",
  nav: "div",
  aside: "div",
  center: "div",
  address: "div",
};
/** Only what is inside them is shown. */
const TRANSPARENT = names("a pre span font u abbr q time bdi bdo label picture html body wbr");
/** Take room only when they hold something. */
const EMPTY = names("a p div figure");
const VOID = names("br hr img wbr input source link meta col");
const HIDDEN = names("script style head title template iframe object svg noscript");
const KNOWN = new Set([...ELEMENTS, ...Object.keys(SAME), ...TRANSPARENT, ...VOID, ...HIDDEN]);

/**
 * Nothing may look for an end that does not exist from each place where one is missing. That would take
 * minutes for a text that is made for it.
 */
const partsOf = (scriptEnd: string) =>
  new RegExp(
    [
      String.raw`<!--[\s\S]*?(?:-->|$)`,
      String.raw`<!\[CDATA\[[\s\S]*?(?:\]\]>|$)`,
      String.raw`<[!?][^<>]*>`,
      String.raw`<(script|style)\b[^<>]*>[\s\S]*?${scriptEnd}`,
      String.raw`<(\/?)([a-z][a-z0-9]*)((?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>\`]+))?)*)\s*\/?>`,
    ].join("|"),
    "gi",
  );
/** A block without the end of a script is a script up to its own end, as in a browser. */
const PART_OF_BLOCK = partsOf(String.raw`(?:<\/\1\s*>|$)`);
/** Between words, a single tag is something that the author mentions. */
const PART = partsOf(String.raw`<\/\1\s*>`);
const ATTRIBUTE = /([^\s"'<>/=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;

interface Open {
  name: string;
  raw: string;
  attributes: Record<string, string>;
  tokens: Token[];
  /** Such tags are often not closed, and nobody meant them as text. */
  block: boolean;
}

/**
 * Replaces the HTML between `tokens` with tokens, so that nothing ever has to go through `innerHTML`.
 * Tags that HTML does not know, such as the `<name>` in instructions, stay text.
 */
export function withoutHtml(tokens: Token[]): Token[] {
  if (!tokens.some((token) => token.type === "html")) return tokens;
  const root: Token[] = [];
  const open: Open[] = [];
  const add = (...added: (Token | Extra)[]) =>
    void (open.at(-1)?.tokens ?? root).push(...(added as Token[]));
  const plain = (text: string) => ({ type: "plain", text }) as const;
  const text = (raw: string) => {
    if (raw) add(plain(decode(raw)));
  };
  const close = (isClosed: boolean) => {
    const last = open.pop() as Open;
    if (isClosed || last.block) add(...build(last));
    else add(plain(last.raw), ...last.tokens);
  };

  for (const token of tokens) {
    if (token.type !== "html") {
      add(token);
      continue;
    }
    const raw = token.raw.replace(/\n+$/, "");
    let end = 0;
    for (const match of raw.matchAll(token.block ? PART_OF_BLOCK : PART)) {
      text(raw.slice(end, match.index));
      end = match.index + match[0].length;
      const name = match[3]?.toLowerCase();
      if (!name) continue;
      if (!KNOWN.has(name)) add(plain(match[0]));
      else if (match[2]) {
        const at = open.findLastIndex((element) => element.name === name);
        while (at >= 0 && open.length > at) close(open.length === at + 1);
      } else {
        const attributes = attributesOf(match[4] ?? "");
        const element = {
          name,
          raw: match[0],
          attributes,
          tokens: [],
          block: token.block === true,
        };
        if (VOID.has(name)) add(...build(element));
        else open.push(element);
      }
    }
    text(raw.slice(end));
  }
  while (open.length > 0) close(false);
  return root;
}

function build({ name, attributes, tokens }: Open): (Token | Extra)[] {
  if (HIDDEN.has(name)) return [];
  if (name === "img") {
    const { src, alt = "" } = attributes;
    // Without a description it is decoration, or it counts readers.
    if (!src || (!alt && /^([a-z]+:|\/\/)/i.test(src))) return [];
    return [{ type: "image", raw: "", href: src, title: null, text: alt, tokens: [] }];
  }
  // Nothing is left of a banner whose picture cannot be shown.
  if (EMPTY.has(SAME[name] ?? name) && tokens.every((token) => isEmpty(token))) return [];
  if (name === "a" && attributes.href) {
    return [{ type: "link", raw: "", href: attributes.href, title: null, text: "", tokens }];
  }
  if (name === "pre") {
    return [{ type: "code", raw: "", text: textOf(tokens).replace(/^\n|\n$/g, "") }];
  }
  const element = SAME[name] ?? name;
  return ELEMENTS.has(element) ? [{ type: "element", name: element, tokens }] : tokens;
}

const isEmpty = (token: Token | Extra) =>
  token.type === "space" ||
  (token.type === "plain" && !(token as Extra & { text: string }).text.trim());

function textOf(tokens: Token[]): string {
  return tokens
    .map((token) => ("tokens" in token && token.tokens ? textOf(token.tokens) : textIn(token)))
    .join("");
}
const textIn = (token: Token) => ("text" in token ? (token.text as string) : token.raw);

function attributesOf(text: string): Record<string, string> {
  return Object.fromEntries(
    [...text.matchAll(ATTRIBUTE)].map(([, name = "", ...values]) => [
      name.toLowerCase(),
      decode(values.find((value) => value !== undefined) ?? "").trim(),
    ]),
  );
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  shy: "\u00ad",
  ensp: "\u2002",
  emsp: "\u2003",
  thinsp: "\u2009",
  zwnj: "\u200c",
  zwj: "\u200d",
  copy: "©",
  reg: "®",
  trade: "™",
  deg: "°",
  plusmn: "±",
  micro: "µ",
  para: "¶",
  sect: "§",
  middot: "·",
  bull: "•",
  hellip: "…",
  ndash: "–",
  mdash: "—",
  times: "×",
  divide: "÷",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  laquo: "«",
  raquo: "»",
  sbquo: "‚",
  larr: "←",
  uarr: "↑",
  rarr: "→",
  darr: "↓",
  harr: "↔",
  check: "✓",
  hearts: "♥",
  frac12: "½",
  frac14: "¼",
  frac34: "¾",
  sup2: "²",
  sup3: "³",
  infin: "∞",
  ne: "≠",
  le: "≤",
  ge: "≥",
  minus: "−",
  cent: "¢",
  pound: "£",
  yen: "¥",
  euro: "€",
  iexcl: "¡",
  iquest: "¿",
  szlig: "ß",
  auml: "ä",
  ouml: "ö",
  uuml: "ü",
  eacute: "é",
};

/** Character references as text. Those it does not know stay as they are. */
export function decode(text: string): string {
  return text.replace(
    /&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z][a-z\d]*));/gi,
    (all, ten, hex, name) => {
      if (name) return ENTITIES[name as string] ?? all;
      const code = ten ? Number(ten) : Number.parseInt(hex as string, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "\ufffd";
    },
  );
}

/** Definitions of links in the part of a text that is not shown yet. */
export function linkDefinitions(text: string): string {
  return (text.match(/^ {0,3}\[[^\]\n]+\]:[ \t]*\S+.*$/gm) ?? []).join("\n");
}
