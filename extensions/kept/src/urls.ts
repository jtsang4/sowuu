/** URL normalization, Google Workspace exclusion, and safe user-message URL extraction. */

const TRACKING_PARAM = /^(?:utm_\w+|fbclid|gclid|msclkid|mc_[ce]id|igshid|spm|from_source)$/i;

function decoded(text: string): string {
  try {
    return decodeURIComponent(text).normalize();
  } catch {
    return text;
  }
}

/**
 * Google's Workspace AI Tools Addendum forbids retaining copies or derived indexes after
 * disconnecting. Sowuu ships no rule for these hosts and refuses to keep them.
 */
const GOOGLE_WORKSPACE_HOSTS = new Set([
  "docs.google.com",
  "drive.google.com",
  "sheets.google.com",
  "slides.google.com",
  "forms.google.com",
  "mail.google.com",
  "calendar.google.com",
  "meet.google.com",
  "keep.google.com",
  "chat.google.com",
]);

export const GOOGLE_POLICY_REASON =
  "Sowuu does not keep copies from Google Workspace because Google's AI tools terms forbid keeping copies after disconnecting.";

export function isGoogleWorkspaceUrl(raw: string): boolean {
  try {
    const host = new URL(raw).hostname.toLowerCase();
    return GOOGLE_WORKSPACE_HOSTS.has(host);
  } catch {
    return false;
  }
}

/**
 * Normalizes an HTTP(S) URL into its full, openable form (used in frontmatter `url` and requests).
 * Strips fragments, tracking query parameters, and default ports while keeping scheme and host.
 */
export function canonicalUrl(raw: string): string {
  let target: URL;
  try {
    target = new URL(raw.trim());
  } catch {
    throw new Error("Give a full http:// or https:// web address.");
  }
  if (target.protocol !== "https:" && target.protocol !== "http:") {
    throw new Error("Only http:// and https:// addresses are supported.");
  }
  if (target.username || target.password) {
    throw new Error("Remove credentials from the web address before keeping it.");
  }
  if (!/^#!?\//.test(target.hash)) target.hash = "";
  target.hostname = target.hostname.toLowerCase();
  if (
    (target.protocol === "https:" && target.port === "443") ||
    (target.protocol === "http:" && target.port === "80")
  ) {
    target.port = "";
  }
  for (const [key, value] of Array.from(target.searchParams.entries())) {
    if (TRACKING_PARAM.test(key) || (key === "from" && value.startsWith("from_"))) {
      target.searchParams.delete(key);
    }
  }
  target.searchParams.sort();
  if (target.pathname.length > 1 && target.pathname.endsWith("/")) {
    target.pathname = target.pathname.replace(/\/+$/, "");
  }
  return target.href;
}

/**
 * Comparison key matching Sowuu's shared URL equivalence (`explore/related`): ignores scheme,
 * leading `www.`, tracking parameters, trailing slash, and non-route fragments.
 */
export function urlKey(raw: string): string {
  const full = canonicalUrl(raw);
  const target = new URL(full);
  const host = target.hostname.replace(/^www\./, "");
  const port = target.port ? `:${target.port}` : "";
  const path = decoded(target.pathname).replace(/\/+$/, "");
  const query = target.search ? decoded(target.search) : "";
  const page = /^#!?\//.test(target.hash) ? decoded(target.hash) : "";
  return `${host}${port}${path}${query}${page}`;
}

const URL_MATCH = /https?:\/\/[^\s<>()[\]"`'，。；：！？、）］》」』]+/g;

function trimTrailingPunctuation(raw: string): string {
  let url = raw;
  while (url.length > 0 && /[.,;:!?'"`)\]}]$/.test(url)) {
    const last = url.at(-1)!;
    if (last === ")" && url.includes("(")) {
      const opens = (url.match(/\(/g) ?? []).length;
      const closes = (url.match(/\)/g) ?? []).length;
      if (closes <= opens) break;
    }
    url = url.slice(0, -1);
  }
  return url;
}

/**
 * Extracts HTTP(S) URLs written directly by the person in `## User` turns of an agent-session
 * transcript. Ignores assistant text, tool blocks, fenced code blocks, quoted lines, and
 * `[sowuu:background]` automated prompts.
 */
export function urlsInUserMessages(sessionBody: string): string[] {
  const trimmed = sessionBody.trimStart();
  if (trimmed.startsWith("[sowuu:background]")) return [];

  const found = new Set<string>();
  let inUser = false;
  let fenced = false;

  for (const line of sessionBody.split(/\r?\n/)) {
    if (/^\s*(?:```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const heading = /^## (User|Assistant)\s*$/.exec(line);
    if (heading) {
      inUser = heading[1] === "User";
      continue;
    }
    if (!inUser) continue;
    // Skip quoted text or tool output lines.
    if (/^\s*>/.test(line)) continue;
    if (line.includes("[sowuu:background]")) return [];
    for (const match of line.matchAll(URL_MATCH)) {
      const cleaned = trimTrailingPunctuation(match[0]);
      try {
        const normalized = canonicalUrl(cleaned);
        if (!isGoogleWorkspaceUrl(normalized)) found.add(normalized);
      } catch {
        // Skip malformed or credentialed URLs.
      }
    }
  }
  return [...found];
}

/** Extracts any valid canonical HTTP(S) URLs anywhere in text (used for activity detection). */
export function urlsInText(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(URL_MATCH)) {
    const cleaned = trimTrailingPunctuation(match[0]);
    try {
      found.add(canonicalUrl(cleaned));
    } catch {
      // Ignore malformed URLs.
    }
  }
  return [...found];
}
