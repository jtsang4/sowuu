/** Turns a web page into Markdown: what a reader sees, without the frame around it and without hidden text. */
import { parseDocument } from "htmlparser2";

type Node = ReturnType<typeof parseDocument>["children"][number];
type Element = Extract<Node, { attribs: unknown }>;

/** Nobody reads them as text. */
const SILENT =
  /^(?:script|style|noscript|template|svg|iframe|canvas|button|select|input|textarea|head|nav|footer)$/;
const FRAME = /^(?:navigation|contentinfo|search|dialog|alertdialog)$/;
const HIDDEN = /display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?![.\d])/i;
const EXTRA =
  /(?:^|\s)(?:cookie[-_]?(?:banner|notice|consent|popup|bar|wall|modal)|consent[-_]?(?:banner|notice|popup|bar|wall|modal)|sr-only|visually-hidden|screen-reader-text)/i;
const BLOCK =
  /^(?:p|div|section|article|main|header|aside|figure|figcaption|address|details|summary|form|fieldset|dl|dt|dd|center|body|html)$/;

const isElement = (node: Node): node is Element => "attribs" in node;

const isHidden = ({ attribs: a }: Element): boolean =>
  "hidden" in a || a["aria-hidden"] === "true" || HIDDEN.test(a.style ?? "");

const isSkipped = (node: Element): boolean =>
  SILENT.test(node.name) ||
  isHidden(node) ||
  FRAME.test(node.attribs.role ?? "") ||
  EXTRA.test(node.attribs.class ?? "") ||
  EXTRA.test(node.attribs.id ?? "");

function all(nodes: Node[], wanted: (node: Element) => boolean, found: Element[] = []): Element[] {
  for (const node of nodes) {
    if (!isElement(node)) continue;
    if (wanted(node)) found.push(node);
    all(node.children, wanted, found);
  }
  return found;
}

const plain = (nodes: Node[]): string =>
  nodes
    .map((n) =>
      n.type === "text" ? n.data : isElement(n) && !isSkipped(n) ? plain(n.children) : "",
    )
    .join("");

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();
const indented = (text: string, by: string): string => text.replace(/\n(?=.)/g, `\n${by}`);

function table(node: Element, base: string): string {
  const rows = all(node.children, (n) => n.name === "tr")
    .map((tr) =>
      tr.children
        .filter((c): c is Element => isElement(c) && /^t[hd]$/.test(c.name))
        .map((cell) => oneLine(markdown(cell.children, base)).replace(/\|/g, "\\|")),
    )
    .filter((row) => row.length > 0);
  const width = Math.max(0, ...rows.map((row) => row.length));
  const lines = rows.map(
    (row) => `| ${Array.from({ length: width }, (_, i) => row[i] ?? "").join(" | ")} |`,
  );
  lines.splice(1, 0, `|${" --- |".repeat(width)}`);
  return rows.length > 0 ? `\n\n${lines.join("\n")}\n\n` : "";
}

function list(node: Element, base: string): string {
  const items = node.children.filter((c): c is Element => isElement(c) && c.name === "li");
  const lines = items.map((li, i) => {
    const mark = node.name === "ol" ? `${i + 1}. ` : "- ";
    const text = markdown(li.children, base)
      .trim()
      .replace(/\n{2,}/g, "\n");
    return text && mark + indented(text, " ".repeat(mark.length));
  });
  return `\n\n${lines.filter(Boolean).join("\n")}\n\n`;
}

function link(node: Element, base: string): string {
  const text = oneLine(markdown(node.children, base));
  const href = node.attribs.href ?? "";
  if (!text || /^(?:#|javascript:)/i.test(href) || !URL.canParse(href, base)) return text;
  const { protocol, origin, pathname, search } = new URL(href, base);
  // What follows the question mark can be new in each answer, or belong to one reader.
  const to = origin + pathname + (search.length < 40 ? search : "");
  return /^https?:$/.test(protocol) && !text.includes("](") ? `[${text}](${to})` : text;
}

function markdown(nodes: Node[], base: string): string {
  let out = "";
  for (const node of nodes) {
    if (node.type === "text") out += node.data.replace(/\s+/g, " ");
    if (!isElement(node) || isSkipped(node)) continue;
    const { name, children } = node;
    const inner = () => markdown(children, base);
    if (/^h[1-6]$/.test(name)) {
      const text = oneLine(inner());
      if (text) out += `\n\n${"#".repeat(Number(name[1]))} ${text}\n\n`;
    } else if (name === "br") out += "\n";
    else if (name === "hr") out += "\n\n---\n\n";
    else if (name === "pre")
      out += `\n\n\`\`\`\n${plain(children).replace(/^\n+|\s+$/g, "")}\n\`\`\`\n\n`;
    else if (name === "code") out += `\`${oneLine(plain(children))}\``;
    else if (name === "ul" || name === "ol") out += list(node, base);
    else if (name === "table") out += table(node, base);
    else if (name === "blockquote") out += `\n\n> ${inner().trim().replace(/\n/g, "\n> ")}\n\n`;
    else if (name === "a") out += link(node, base);
    else if (name === "img") out += node.attribs.alt ? ` ${oneLine(node.attribs.alt)} ` : "";
    else if (BLOCK.test(name)) out += `\n\n${inner().trim()}\n\n`;
    else out += inner();
  }
  return out;
}

export interface Page {
  title: string;
  text: string;
  /** It asks for a password. */
  asksForPassword: boolean;
}

function hasVisiblePassword(nodes: Node[]): boolean {
  for (const node of nodes) {
    if (!isElement(node)) continue;
    if (
      isHidden(node) ||
      FRAME.test(node.attribs.role ?? "") ||
      EXTRA.test(node.attribs.class ?? "") ||
      EXTRA.test(node.attribs.id ?? "")
    )
      continue;
    if (node.name === "input") {
      if (node.attribs.type === "password") return true;
      continue;
    }
    if (SILENT.test(node.name)) continue;
    if (hasVisiblePassword(node.children)) return true;
  }
  return false;
}

export function readPage(html: string, address: string): Page {
  const { children } = parseDocument(html);
  const named = (name: string) => all(children, (n) => n.name === name);
  const articles = named("article");
  const root =
    all(children, (n) => n.name === "main" || n.attribs.role === "main")[0] ??
    (articles.length === 1 ? articles[0] : undefined) ??
    named("body")[0];
  const text = markdown(root?.children ?? children, address)
    .replace(/[ \t]+$/gm, "")
    .replace(/^ (?! )/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return {
    title: oneLine(plain(named("title")[0]?.children ?? [])),
    text,
    asksForPassword: hasVisiblePassword(children),
  };
}

/** Whether a text is a web page and not Markdown that contains some tags. */
export const isHtml = (text: string): boolean =>
  /^(?:\s|<!--[\s\S]*?-->|<\?xml[^>]*>)*<(?:!doctype\s+html|html|head|body|main|article)\b/i.test(
    text,
  );
