/** Reads one address. What comes back is either the text or the reason why there is none, never a guess. */
import { execFile } from "node:child_process";
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { linkKey } from "@sowuu/sdk";
import { withoutQuery } from "./address.ts";
import { isHtml, readPage } from "./html.ts";
import type { Page } from "./html.ts";
import type { Match, Reading } from "./rules.ts";

const run = promisify(execFile);
const MOST_BYTES = 8 * 1024 * 1024;
const MOST_TEXT = 1_000_000;
const TIMEOUT = 30_000;

export type Trouble = {
  kind: "login" | "refused" | "gone" | "moved" | "doubt" | "failed";
  text: string;
  /** The command that logs in again. */
  login?: string;
  /** Where the page is now. */
  to?: string;
};

export type Answer =
  | (Reading & { etag?: string; modified?: string })
  | { same: true }
  | { trouble: Trouble };

export interface Known {
  etag?: string | null;
  modified?: string | null;
  /** The text that Sowuu has. */
  text?: string;
  /** Take what looks like an error too. */
  accept?: boolean;
}

const trouble = (kind: Trouble["kind"], text: string, more?: Partial<Trouble>): Answer => ({
  trouble: { kind, text, ...more },
});

const LOGIN_TITLE = /\b(?:sign|log)[ -]?(?:in|on)\b|\blogin\b|登录|登陆|登入/i;
const LOGIN_TEXT =
  /(?:please|must|need to|have to) (?:sign|log) ?in|(?:sign|log) ?in to (?:continue|view|see|read|access)|session (?:has |is )?expired|请.{0,12}登录|登录后/i;
const ERROR =
  /something went wrong|try again later|access denied|too many requests|(?:temporarily|service) unavailable|maintenance|just a moment|checking your browser|enable javascript|you are (?:a )?human|not a robot|captcha|server error|bad gateway|page not found|系统繁忙|稍后再试|访问过于频繁|人机验证|出错了|页面不存在/i;
const LOGIN_PLACE = /[/.](?:log-?in|sign-?in|sso|oauth2?|auth|passport|accounts?|cas)(?=[/.?]|$)/i;

/** Why an answer is probably not the page that the person means. */
export function doubt(
  page: Omit<Page, "asksForPassword"> & Partial<Page>,
  before = "",
): Trouble | null {
  const { title, text } = page;
  const heading = `${title}\n${/^# .*/m.exec(text)?.[0] ?? ""}`;
  const isShort = text.length < 1000;
  if (!text.trim()) return { kind: "failed", text: "The page has no text that can be read." };
  if (
    (page.asksForPassword && text.length < 1500) ||
    (isShort && (LOGIN_TITLE.test(heading) || LOGIN_TEXT.test(text)))
  )
    return { kind: "login", text: "The page asks for a login." };
  const begin = `“${text.replace(/\s+/g, " ").slice(0, 120)}”`;
  if (isShort && ERROR.test(heading + text))
    return { kind: "doubt", text: `The answer looks like an error: ${begin}` };
  if (before.length > 1000 && text.length * 5 < before.length)
    return { kind: "doubt", text: `The page has much less text than before: ${begin}` };
  return null;
}

/** A text that begins with its title. */
export const titled = (title: string, text: string): string =>
  /^# /m.test(text) || !title ? text : `# ${title}\n\n${text}`;

async function body(response: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > MOST_BYTES) throw new Error("The page is larger than 8 MB.");
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  const type = response.headers.get("content-type") ?? "";
  const charset =
    /charset=["']?([\w-]+)/i.exec(type)?.[1] ??
    /<meta[^>]+charset=["']?([\w-]+)/i.exec(bytes.toString("latin1", 0, 2048))?.[1];
  try {
    return new TextDecoder(charset ?? "utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("The answer is not text that can be read.");
  }
}

async function fetchPage(url: string, known: Known, signal: AbortSignal): Promise<Answer> {
  const headers: Record<string, string> = {
    "user-agent": "Mozilla/5.0 (compatible; Sowuu)",
    accept: "text/html, text/markdown, text/plain;q=0.9, */*;q=0.1",
    ...(known.etag && { "if-none-match": known.etag }),
    ...(known.modified && { "if-modified-since": known.modified }),
  };
  let response = await fetch(url, { signal, headers, redirect: "manual" });
  const isRedirect = (status: number) =>
    status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
  for (let hops = 0; isRedirect(response.status);) {
    await response.body?.cancel();
    const location = response.headers.get("location");
    if (!location) return trouble("failed", "The site sent a redirect with no destination.");
    const to = new URL(location, response.url || url).href;
    if (LOGIN_PLACE.test(withoutQuery(to)) && !LOGIN_PLACE.test(withoutQuery(url)))
      return trouble("login", "The page leads to a login.");
    if (linkKey(to) !== linkKey(url) || ++hops > 3) {
      const place = withoutQuery(to);
      return trouble("moved", `The page moved to ${place}`, { to: place });
    }
    response = await fetch(to, { signal, headers, redirect: "manual" });
  }
  const { status } = response;
  if (status !== 200) {
    await response.body?.cancel();
    if (status === 304) return { same: true };
    if (status === 401) return trouble("login", "The page asks for a login.");
    if (status === 403) return trouble("refused", "The site refuses to show the page.");
    if (status === 404 || status === 410)
      return trouble("gone", "The site says that the page does not exist.");
    return trouble("failed", `The site answered with HTTP ${status}.`);
  }
  const type = response.headers.get("content-type") ?? "text/html";
  if (!/^\s*(?:text\/|application\/(?:json|xhtml\+xml|xml|yaml))/i.test(type)) {
    await response.body?.cancel();
    return trouble(
      "failed",
      `The address leads to a file (${type.split(";")[0]}), not to a page of text.`,
    );
  }
  const answer = await body(response);
  const page = isHtml(answer) ? readPage(answer, url) : { title: nameOf(url), text: answer.trim() };
  const problem = known.accept ? null : doubt(page, known.text);
  if (problem) return { trouble: problem };
  return {
    text: titled(page.title, page.text),
    etag: response.headers.get("etag") ?? undefined,
    modified: response.headers.get("last-modified") ?? undefined,
  };
}

/** What to call a page without a title. */
export function nameOf(url: string): string {
  const { host, pathname } = new URL(url);
  return pathname.split("/").filter(Boolean).at(-1) ?? host;
}

async function runProgram(
  { rule, args, parts }: Match,
  path: string,
  known: Known,
  signal: AbortSignal,
): Promise<Answer> {
  let answer: string;
  try {
    // The background service can have another PATH than the terminal where the person allowed the program.
    const places = [dirname(path), dirname(process.execPath), process.env.PATH];
    const child = run(path, args, {
      cwd: homedir(),
      env: { ...process.env, PATH: places.filter(Boolean).join(delimiter) },
      maxBuffer: MOST_BYTES,
      signal,
      windowsHide: true,
    });
    child.child.stdin?.end();
    answer = (await child).stdout.replace(/\r\n/g, "\n");
  } catch (error) {
    const {
      code,
      stdout = "",
      stderr = "",
      message,
    } = error as { code?: unknown; stdout?: string; stderr?: string; message: string };
    if (code === "ENOENT") return trouble("failed", `\`${rule.program}\` is no longer at ${path}.`);
    const output = [stderr, stdout].filter(Boolean).join("\n");
    if (rule.login?.isMissing(code, output)) {
      return trouble("login", `\`${rule.program}\` is not logged in.`, {
        login: rule.login.command,
      });
    }
    const why = (stderr.trim() || stdout.trim() || message).replace(/\s+/g, " ").slice(0, 200);
    return trouble("failed", `\`${rule.program}\` failed: ${why.replace(/\?[^\s"']*/g, "")}`);
  }
  let reading: Reading;
  try {
    reading = rule.read(answer, parts);
  } catch (error) {
    if (rule.login?.isMissing(0, answer)) {
      return trouble("login", `\`${rule.program}\` is not logged in.`, {
        login: rule.login.command,
      });
    }
    const why = error instanceof SyntaxError ? "It is not JSON." : (error as Error).message;
    return trouble("failed", `\`${rule.program}\` gave an answer that Sowuu does not know. ${why}`);
  }
  if (!reading.text.trim()) return trouble("failed", `\`${rule.program}\` gave an empty answer.`);
  return reading;
}

/** `path` is where the program is that the person allowed. */
export async function read(
  url: string,
  match: Match | null,
  path: string | undefined,
  known: Known,
  signal: AbortSignal,
): Promise<Answer> {
  if (match && !path) {
    return trouble("failed", `Nobody has allowed \`${match.consent}\` on this device.`);
  }
  const limited = AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT)]);
  try {
    const answer = match
      ? await runProgram(match, path!, known, limited)
      : await fetchPage(url, known, limited);
    signal.throwIfAborted();
    if ("text" in answer && answer.text.length > MOST_TEXT)
      return trouble("failed", "The text is longer than 1,000,000 characters.");
    return answer;
  } catch (error) {
    signal.throwIfAborted();
    const { message, cause, name } = error as Error;
    if (name === "TimeoutError") return trouble("failed", "There was no answer within 30 seconds.");
    const why = cause instanceof Error && cause.message ? cause.message : message;
    return trouble("failed", `The page could not be read: ${why}`);
  }
}

/** The program as a full path, found as a terminal would find it. */
export function findProgram(name: string): string | null {
  const dirs = /[\\/]/.test(name)
    ? [""]
    : (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  const exts =
    process.platform === "win32"
      ? ["", ...(process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";").filter(Boolean)]
      : [""];
  const places = dirs.flatMap((dir) => {
    const base = dir ? join(dir, name) : resolve(name);
    return exts.map((ext) =>
      ext && !base.toLowerCase().endsWith(ext.toLowerCase()) ? base + ext : base,
    );
  });
  return (
    places.find((place) => {
      try {
        if (!statSync(place).isFile()) return false;
        if (process.platform !== "win32") accessSync(place, constants.X_OK);
        return true;
      } catch {
        return false;
      }
    }) ?? null
  );
}

/** Resolves symlinks along the longest existing ancestor, even when the target does not exist yet. */
function canonicalPath(path: string): string {
  const tail: string[] = [];
  let current = path;
  for (;;) {
    try {
      return join(realpathSync.native(current), ...tail.toReversed());
    } catch {
      const parent = dirname(current);
      if (parent === current) return path;
      tail.push(basename(current));
      current = parent;
    }
  }
}

/** Other devices can change what is in the context directory, and would decide what runs here. */
export function checkOutside(context: string, parts: string[]): void {
  const root = realpathSync.native(context);
  const rawRoot = resolve(context);
  for (const part of parts) {
    const target = canonicalPath(resolve(homedir(), part));
    const way = relative(root, target);
    if (
      part.includes(root) ||
      part.includes(rawRoot) ||
      (way !== ".." && !way.startsWith(`..${sep}`) && !isAbsolute(way))
    )
      throw new Error(
        "Keep the program and its files outside the context directory. Other devices can change what is in there.",
      );
  }
}
