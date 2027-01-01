/**
 * Declarative fetcher rules: matching URLs to official CLIs or plain HTTP, safe argument
 * substitution, and formatting JSON / Markdown / comments into readable Markdown.
 */
import * as fs from "node:fs";
import { join } from "node:path";
import builtinRaw from "./builtin-rules.json" with { type: "json" };
import { canonicalUrl, GOOGLE_POLICY_REASON, isGoogleWorkspaceUrl } from "./urls.ts";

export interface CommandRule {
  id: string;
  service: string;
  title: string;
  /** Regex matching a canonical URL, with optional named capture groups. */
  match: string;
  kind: "command";
  program: string;
  args: string[];
  format: "markdown" | "json" | "text";
  titlePath?: string[];
  titleTemplate?: string;
  bodyPath?: string[];
  messagesPath?: string[];
  commentsArgs?: string[];
  commentsPath?: string[];
  loginCommand?: string;
  authError?: string;
  forbiddenError?: string;
  notFoundError?: string;
}

export interface HttpRule {
  id: string;
  service: string;
  title: string;
  match: string;
  kind: "http";
  format: "html";
}

export type FetcherRule = CommandRule | HttpRule;

export interface MatchedRule {
  rule: FetcherRule;
  url: string;
  vars: Record<string, string>;
}

const SERVICE_NAME = /^[a-z][a-z0-9-]{0,31}$/;

export function validateRule(raw: unknown): CommandRule {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("A rule must be a JSON object.");
  }
  const r = raw as Record<string, unknown>;
  const str = (key: string, required = true): string | undefined => {
    const v = r[key];
    if (v === undefined) {
      if (required) throw new Error(`Rule is missing "${key}".`);
      return undefined;
    }
    if (typeof v !== "string" || !v.trim()) throw new Error(`"${key}" must be a non-empty string.`);
    return v.trim();
  };
  const strList = (key: string, required = false): string[] | undefined => {
    const v = r[key];
    if (v === undefined) {
      if (required) throw new Error(`Rule is missing "${key}".`);
      return undefined;
    }
    const list = typeof v === "string" ? [v] : v;
    if (
      !Array.isArray(list) ||
      !list.every((item) => typeof item === "string" && item.length > 0)
    ) {
      throw new Error(`"${key}" must be a list of non-empty strings.`);
    }
    return list;
  };

  const id = str("id")!;
  const service = str("service") ?? id;
  if (!SERVICE_NAME.test(id) || !SERVICE_NAME.test(service)) {
    throw new Error("Use lowercase letters, digits, and hyphens for id and service.");
  }
  if (service === "web" || service === "offers") {
    throw new Error(`The service name "${service}" is reserved.`);
  }
  const title = str("title", false) ?? service;
  const match = str("match")!;
  try {
    new RegExp(match);
  } catch (error) {
    throw new Error(`Invalid match pattern: ${(error as Error).message}`);
  }
  if (/(?:^|[^a-z])google\.co(?:m|\.[a-z]{2})/i.test(match.replace(/\\\./g, "."))) {
    throw new Error(GOOGLE_POLICY_REASON);
  }
  const program = str("program")!;
  const args = strList("args", true)!;
  const format = str("format")!;
  if (format !== "markdown" && format !== "json" && format !== "text") {
    throw new Error('format must be "markdown", "json", or "text".');
  }
  return {
    id,
    service,
    title,
    match,
    kind: "command",
    program,
    args,
    format,
    titlePath: strList("titlePath"),
    titleTemplate: str("titleTemplate", false),
    bodyPath: strList("bodyPath"),
    messagesPath: strList("messagesPath"),
    commentsArgs: strList("commentsArgs"),
    commentsPath: strList("commentsPath"),
    loginCommand: str("loginCommand", false),
    authError: str("authError", false),
    forbiddenError: str("forbiddenError", false),
    notFoundError: str("notFoundError", false),
  };
}

export const BUILTIN_RULES: readonly FetcherRule[] = builtinRaw as FetcherRule[];

export function customRulesFile(localDir: string): string {
  return join(localDir, "rules.json");
}

export function loadCustomRules(localDir: string): CommandRule[] {
  const file = customRulesFile(localDir);
  if (!fs.existsSync(file)) return [];
  const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
  if (!Array.isArray(parsed)) return [];
  return parsed.map(validateRule);
}

export function saveCustomRule(localDir: string, rule: CommandRule): void {
  const existing = loadCustomRules(localDir).filter((item) => item.id !== rule.id);
  existing.push(rule);
  fs.mkdirSync(localDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(customRulesFile(localDir), JSON.stringify(existing, null, 2) + "\n", {
    mode: 0o600,
  });
}

export function removeCustomRules(localDir: string, idOrService: string): number {
  const existing = loadCustomRules(localDir);
  const kept = existing.filter((item) => item.id !== idOrService && item.service !== idOrService);
  const removed = existing.length - kept.length;
  if (removed > 0) {
    fs.writeFileSync(customRulesFile(localDir), JSON.stringify(kept, null, 2) + "\n", {
      mode: 0o600,
    });
  }
  return removed;
}

/** Returns custom rules first (so user overrides take precedence over generic `web`), then built-in rules. */
export function allRules(localDir?: string): FetcherRule[] {
  const custom = localDir ? loadCustomRules(localDir) : [];
  const builtInSpecific = BUILTIN_RULES.filter((r) => r.id !== "web");
  const webRule = BUILTIN_RULES.find((r) => r.id === "web")!;
  return [...custom, ...builtInSpecific, webRule];
}

export function serviceTitle(service: string, localDir?: string): string {
  const match = allRules(localDir).find((r) => r.service === service);
  return match?.title ?? service;
}

export function matchRule(rawUrl: string, rules: readonly FetcherRule[]): MatchedRule {
  const url = canonicalUrl(rawUrl);
  if (isGoogleWorkspaceUrl(url)) throw new Error(GOOGLE_POLICY_REASON);
  for (const rule of rules) {
    const m = new RegExp(rule.match).exec(url);
    if (!m) continue;
    const vars: Record<string, string> = { url };
    for (const [k, v] of Object.entries(m.groups ?? {})) {
      if (typeof v === "string") vars[k] = v;
    }
    return { rule, url, vars };
  }
  throw new Error(`No rule matches ${url}.`);
}

/**
 * Substitutes `{name}` or `{name:uri}` slots into argv strings safely.
 * Rejects control characters and leading hyphens so captured URL parts cannot inject CLI flags.
 */
export function buildArgs(template: readonly string[], vars: Record<string, string>): string[] {
  return template.map((part) => {
    const replaced = part.replace(
      /\{([a-zA-Z0-9_]+)(?::(uri))?\}/g,
      (_, key: string, mod?: string) => {
        const value = vars[key];
        if (value === undefined)
          throw new Error(`Rule template references missing slot "{${key}}".`);
        if (/\p{Cc}/u.test(value)) throw new Error(`Unsafe control character in slot "{${key}}".`);
        if (key !== "url" && value.startsWith("-")) {
          throw new Error(`Unsafe leading hyphen in slot "{${key}}".`);
        }
        return mod === "uri" ? encodeURIComponent(value) : value;
      },
    );
    return replaced;
  });
}

export function renderTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, key: string) => vars[key] ?? "");
}

function pickPath(obj: unknown, dotPath: string): unknown {
  let cur: unknown = obj;
  for (const segment of dotPath.split(".")) {
    if (!cur || typeof cur !== "object" || !(segment in cur)) return undefined;
    cur = (cur as Record<string, unknown>)[segment];
  }
  return cur;
}

function pickFirstString(obj: unknown, paths: readonly string[] | undefined): string | undefined {
  for (const p of paths ?? []) {
    const v = pickPath(obj, p);
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return undefined;
}

function authorOf(entry: Record<string, unknown>): string {
  const direct = entry.author ?? entry.sender ?? entry.user ?? entry.creator;
  if (typeof direct === "string" && direct.trim()) return direct.trim();
  if (direct && typeof direct === "object") {
    const a = direct as Record<string, unknown>;
    for (const k of ["name", "login", "username", "display_name", "id"]) {
      if (typeof a[k] === "string" && a[k].trim()) return a[k].trim();
    }
  }
  return "Unknown";
}

function formatStamp(iso: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(iso);
  return m ? `${m[1]} ${m[2]}` : iso;
}

function timeOf(entry: Record<string, unknown>): string {
  for (const k of ["createdAt", "submittedAt", "created_at", "create_time", "time", "updated_at"]) {
    const v = entry[k];
    if (typeof v === "string" && v.trim()) return formatStamp(v.trim());
    if (typeof v === "number" && Number.isFinite(v)) {
      const ms = v < 1e12 ? v * 1000 : v;
      return formatStamp(new Date(ms).toISOString());
    }
  }
  return "";
}

function repliesOf(entry: Record<string, unknown>): Record<string, unknown>[] {
  const replyList = entry.reply_list as { replies?: unknown[] } | undefined;
  if (!Array.isArray(replyList?.replies)) return [];
  return replyList.replies.filter((r): r is Record<string, unknown> =>
    Boolean(r && typeof r === "object"),
  );
}

function textOf(entry: Record<string, unknown>): string {
  for (const k of ["body", "text", "content", "message"]) {
    const v = entry[k];
    if (typeof v === "string" && v.trim()) return v.trim();
    if (
      v &&
      typeof v === "object" &&
      "text" in v &&
      typeof (v as { text: unknown }).text === "string"
    ) {
      return (v as { text: string }).text.trim();
    }
  }
  // Feishu drive comments nest reply_list.replies[].content.elements[].text_run.content
  const replies = repliesOf(entry);
  if (replies.length === 1) {
    return extractElementsText(replies[0]!.content) || textOf(replies[0]!);
  }
  if (replies.length > 1) {
    const parts = replies
      .map((r) => {
        const who = authorOf(r);
        const when = timeOf(r);
        const txt = extractElementsText(r.content) || textOf(r);
        return txt ? `${who}${when ? ` (${when})` : ""}: ${txt}` : "";
      })
      .filter(Boolean);
    if (parts.length) return parts.join("\n");
  }
  return "";
}

function extractElementsText(content: unknown): string {
  if (!content || typeof content !== "object") return "";
  const elements = (content as { elements?: unknown[] }).elements;
  if (!Array.isArray(elements)) return "";
  return elements
    .map((el) => {
      if (!el || typeof el !== "object") return "";
      const e = el as Record<string, unknown>;
      const run = e.text_run as { content?: string } | undefined;
      if (typeof run?.content === "string") return run.content;
      const docsLink = e.docs_link as { url?: string } | undefined;
      if (typeof docsLink?.url === "string") return docsLink.url;
      return "";
    })
    .join("")
    .trim();
}

export function formatCommentsList(raw: unknown, paths: readonly string[]): string {
  const entries: Record<string, unknown>[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (item && typeof item === "object") entries.push(item as Record<string, unknown>);
    }
  } else if (raw && typeof raw === "object") {
    for (const path of paths) {
      const val = pickPath(raw, path);
      if (Array.isArray(val)) {
        for (const item of val) {
          if (item && typeof item === "object") entries.push(item as Record<string, unknown>);
        }
      }
    }
  }
  if (!entries.length) return "";
  const blocks: string[] = [];
  for (const entry of entries) {
    // Skip GitLab automated system log noise if marked system: true
    if (entry.system === true) continue;
    const body = textOf(entry);
    if (!body) continue;
    const replies = repliesOf(entry);
    const rawAuthor = authorOf(entry);
    const author =
      rawAuthor !== "Unknown" ? rawAuthor : replies[0] ? authorOf(replies[0]) : "Unknown";
    const when = timeOf(entry) || (replies[0] ? timeOf(replies[0]) : "");
    const status =
      entry.is_solved === true || entry.solved === true || entry.resolved === true
        ? "resolved"
        : typeof entry.state === "string" && entry.state !== "COMMENTED"
          ? entry.state.toLowerCase()
          : "";
    const quote = typeof entry.quote === "string" && entry.quote.trim() ? entry.quote.trim() : "";
    const header = [author, when, status].filter(Boolean).join(" · ");
    const lines = [`### ${header}`];
    if (quote) lines.push(`> ${quote.replace(/\n+/g, "\n> ")}`);
    lines.push("", body);
    blocks.push(lines.join("\n"));
  }
  return blocks.join("\n\n");
}

function formatMessages(raw: unknown, paths: readonly string[]): string {
  const entries: Record<string, unknown>[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (item && typeof item === "object") entries.push(item as Record<string, unknown>);
    }
  } else {
    for (const path of paths) {
      const val = pickPath(raw, path);
      if (Array.isArray(val)) {
        for (const item of val) {
          if (item && typeof item === "object") entries.push(item as Record<string, unknown>);
        }
        if (entries.length) break;
      }
    }
  }
  return entries
    .map((m) => {
      const who = authorOf(m);
      const when = timeOf(m);
      const body = textOf(m);
      if (!body) return "";
      const head = [who, when].filter(Boolean).join(" · ");
      return `**${head}**\n\n${body}`;
    })
    .filter(Boolean)
    .join("\n\n");
}

/** Parses command output into `{ title, body, comments }` according to the rule's format fields. */
export function parseCommandOutput(
  rule: CommandRule,
  stdout: string,
  vars: Record<string, string>,
): { title: string; body: string; comments: string } {
  const fallbackTitle = rule.titleTemplate
    ? renderTemplate(rule.titleTemplate, vars)
    : (vars.url ?? rule.title);

  if (rule.format === "markdown") {
    const body = stdout.replace(/\r\n/g, "\n").trim();
    const h1 = /^#\s+(.+)$/m.exec(body);
    const title = (h1?.[1] ?? fallbackTitle).replace(/\s+/g, " ").trim();
    return { title, body, comments: "" };
  }

  if (rule.format === "text") {
    const body = stdout.replace(/\r\n/g, "\n").trimEnd();
    return { title: fallbackTitle, body, comments: "" };
  }

  const parsed = JSON.parse(stdout) as unknown;
  const title = pickFirstString(parsed, rule.titlePath) ?? fallbackTitle;

  const sections: string[] = [];
  if (rule.messagesPath?.length) {
    const msgs = formatMessages(parsed, rule.messagesPath);
    if (msgs) sections.push(msgs);
  }
  const seenBody = new Set<string>();
  for (const path of rule.bodyPath ?? []) {
    const val = pickPath(parsed, path);
    if (typeof val === "string" && val.trim() && !seenBody.has(val.trim())) {
      seenBody.add(val.trim());
      if ((rule.bodyPath?.length ?? 0) > 1 && path.includes(".") === false) {
        const label = path.charAt(0).toUpperCase() + path.slice(1);
        sections.push(`## ${label}\n\n${val.trim()}`);
      } else {
        sections.push(val.trim());
      }
    } else if (Array.isArray(val) && val.length > 0) {
      const items = val
        .map((v) =>
          typeof v === "string"
            ? `- ${v}`
            : v && typeof v === "object" && "text" in v
              ? `- ${String((v as { text: unknown }).text)}`
              : "",
        )
        .filter(Boolean);
      if (items.length) {
        const label = path.split(".").at(-1) ?? path;
        sections.push(
          `## ${label.charAt(0).toUpperCase() + label.slice(1)}\n\n${items.join("\n")}`,
        );
      }
    }
  }
  const body = sections.join("\n\n").trim();
  const comments = rule.commentsPath?.length ? formatCommentsList(parsed, rule.commentsPath) : "";
  return { title, body, comments };
}
