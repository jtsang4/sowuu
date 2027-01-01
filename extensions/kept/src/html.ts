/**
 * HTML-to-Markdown extraction and login-wall detection for public web pages.
 * Strips navigation chrome, scripts, styles, hidden elements, and HTML comments so hidden
 * instructions cannot enter saved text. Preserves headings, lists, code, tables, and image alt text.
 */
import { parseDocument } from "htmlparser2";

type HtmlNode = ReturnType<typeof parseDocument>["children"][number];
interface ElementNode {
  type: "tag" | "script" | "style";
  name: string;
  attribs?: Record<string, string>;
  children?: HtmlNode[];
}

const SKIP_TAGS = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "svg",
  "iframe",
  "canvas",
  "nav",
  "footer",
  "aside",
  "form",
  "button",
]);
const SKIP_ROLE = /\b(?:navigation|banner|contentinfo|complementary|search|dialog)\b/i;
const SKIP_CLASS_ID =
  /\b(?:cookie|consent|banner|breadcrumb|sidebar|footer|navbar|nav-bar|menu|share|social|promo|advert|modal|popup|sr-only|visually-hidden)\b/i;
const HIDDEN_STYLE =
  /display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\s*;|$)|font-size\s*:\s*0(?:px)?(?:\s*;|$)/i;

function isElement(node: HtmlNode | ElementNode): node is ElementNode {
  return node.type === "tag" || node.type === "script" || node.type === "style";
}

function isHidden(node: ElementNode): boolean {
  const a = node.attribs ?? {};
  if ("hidden" in a || a["aria-hidden"] === "true") return true;
  if (a.style && HIDDEN_STYLE.test(a.style)) return true;
  return false;
}

function isChrome(node: ElementNode): boolean {
  if (SKIP_TAGS.has(node.name)) return true;
  const a = node.attribs ?? {};
  if (a.role && SKIP_ROLE.test(a.role)) return true;
  if (node.name === "header") return true;
  const cls = `${a.class ?? ""} ${a.id ?? ""}`;
  if (
    node.name !== "main" &&
    node.name !== "article" &&
    node.name !== "body" &&
    SKIP_CLASS_ID.test(cls)
  ) {
    return true;
  }
  return false;
}

function findAll(
  nodes: HtmlNode[],
  pred: (n: ElementNode) => boolean,
  out: ElementNode[] = [],
): ElementNode[] {
  for (const node of nodes) {
    if (isElement(node)) {
      if (pred(node)) out.push(node);
      if (node.children) findAll(node.children, pred, out);
    }
  }
  return out;
}

function plainText(node: HtmlNode | ElementNode): string {
  if (node.type === "text") return node.data;
  if (!isElement(node) || isHidden(node) || node.name === "script" || node.name === "style") {
    return "";
  }
  return (node.children ?? []).map(plainText).join("");
}

function renderTable(node: ElementNode): string {
  const rows = findAll(node.children ?? [], (n) => n.name === "tr");
  if (!rows.length) return "";
  const grid = rows
    .map((tr) =>
      (tr.children ?? [])
        .filter(
          (c): c is HtmlNode & ElementNode => isElement(c) && (c.name === "th" || c.name === "td"),
        )
        .map((cell) => plainText(cell).replace(/\s+/g, " ").trim().replace(/\|/g, "\\|")),
    )
    .filter((row) => row.length > 0);
  if (!grid.length) return "";
  const width = Math.max(...grid.map((row) => row.length));
  const pad = (row: string[]) => Array.from({ length: width }, (_, i) => row[i] ?? "");
  const [head, ...rest] = grid.map(pad);
  const sep = head!.map(() => "---");
  return "\n\n" + [head!, sep, ...rest].map((row) => `| ${row.join(" | ")} |`).join("\n") + "\n\n";
}

function toMarkdown(nodes: HtmlNode[], listDepth = 0): string {
  let out = "";
  for (const node of nodes) {
    if (node.type === "comment") continue;
    if (node.type === "text") {
      out += node.data.replace(/[ \t\r\n]+/g, " ");
      continue;
    }
    if (!isElement(node) || isHidden(node) || isChrome(node)) continue;
    const tag = node.name;
    const children = node.children ?? [];
    if (/^h[1-6]$/.test(tag)) {
      const level = Number(tag[1]);
      const text = toMarkdown(children).trim();
      if (text) out += `\n\n${"#".repeat(level)} ${text}\n\n`;
    } else if (tag === "p" || tag === "section" || tag === "article" || tag === "div") {
      const inner = toMarkdown(children, listDepth).trim();
      if (inner) out += tag === "p" ? `\n\n${inner}\n\n` : `\n${inner}\n`;
    } else if (tag === "br") {
      out += "\n";
    } else if (tag === "pre") {
      const code = plainText(node).replace(/^\n+|\n+$/g, "");
      if (code) out += `\n\n\`\`\`\n${code}\n\`\`\`\n\n`;
    } else if (tag === "code") {
      const code = plainText(node).trim();
      if (code) out += `\`${code}\``;
    } else if (tag === "ul" || tag === "ol") {
      const items = children.filter(
        (c): c is HtmlNode & ElementNode => isElement(c) && c.name === "li",
      );
      const lines = items
        .map((li, idx) => {
          const prefix = tag === "ol" ? `${idx + 1}. ` : "- ";
          const text = toMarkdown(li.children ?? [], listDepth + 1)
            .replace(/\n+/g, " ")
            .trim();
          return `${"  ".repeat(listDepth)}${prefix}${text}`;
        })
        .filter((line) => line.trim().length > 2);
      if (lines.length) out += `\n\n${lines.join("\n")}\n\n`;
    } else if (tag === "table") {
      out += renderTable(node);
    } else if (tag === "blockquote") {
      const inner = toMarkdown(children, listDepth).trim();
      if (inner) out += `\n\n> ${inner.replace(/\n+/g, "\n> ")}\n\n`;
    } else if (tag === "img") {
      const alt = (node.attribs?.alt ?? "").trim();
      if (alt) out += ` ![${alt.replace(/[[\]]/g, "")}]() `;
    } else if (tag === "a") {
      const text = toMarkdown(children, listDepth).trim();
      if (text) out += text;
    } else {
      out += toMarkdown(children, listDepth);
    }
  }
  return out;
}

export function isLoginRedirect(requestedUrl: string, targetUrl: string): boolean {
  try {
    const orig = new URL(requestedUrl);
    const dest = new URL(targetUrl, requestedUrl);
    if (dest.href === orig.href) return false;
    const pathChanged = dest.pathname !== orig.pathname || dest.host !== orig.host;
    if (!pathChanged) return false;
    if (
      /(?:^|\/)(?:login|signin|sign-in|sso|oauth|auth\/login|account\/login|passport)\b/i.test(
        dest.pathname,
      )
    ) {
      return true;
    }
    if (/^(?:login|signin|sso|auth|accounts|id)\./i.test(dest.host) && dest.host !== orig.host) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export interface ExtractedHtml {
  title: string;
  markdown: string;
  loginWall: string | null;
}

export function extractHtml(
  html: string,
  requestedUrl: string,
  finalUrl = requestedUrl,
): ExtractedHtml {
  const doc = parseDocument(html);
  const titleNode = findAll(doc.children, (n) => n.name === "title")[0];
  const title = (titleNode ? plainText(titleNode) : "").replace(/\s+/g, " ").trim();
  const main = findAll(doc.children, (n) => n.name === "main" || n.attribs?.role === "main")[0] ??
    findAll(doc.children, (n) => n.name === "article")[0] ??
    findAll(doc.children, (n) => n.name === "body")[0] ?? {
      type: "tag" as const,
      name: "root",
      children: doc.children,
    };

  const markdown = toMarkdown(main.children ?? [])
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  let loginWall: string | null = null;
  if (isLoginRedirect(requestedUrl, finalUrl)) {
    loginWall = "The address redirected to a login page.";
  } else {
    const pwInputs = findAll(
      doc.children,
      (n) =>
        n.name === "input" && (n.attribs?.type ?? "").toLowerCase() === "password" && !isHidden(n),
    );
    const loginForms = findAll(
      doc.children,
      (n) =>
        n.name === "form" &&
        !isHidden(n) &&
        /(?:login|signin|sign-in|auth|sso)/i.test(n.attribs?.action ?? ""),
    );
    if (pwInputs.length > 0 && markdown.length < 1500) {
      loginWall = "The page answered with a login form.";
    } else if (loginForms.length > 0 && markdown.length < 600) {
      loginWall = "The page answered with a login form.";
    } else if (/^(?:sign in|log in|login|登录)\b/i.test(title) && markdown.length < 800) {
      loginWall = "The page answered with a login screen.";
    }
  }

  return { title, markdown, loginWall };
}

/** True if raw text looks like an HTML document rather than Markdown or plain text. */
export function looksLikeHtml(text: string): boolean {
  return /^\s*(?:<!doctype\s+html|<html\b|<head\b|<body\b|<main\b|<article\b)/i.test(text);
}
