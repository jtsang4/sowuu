/**
 * Safe command execution (`execFile` without shell) and HTTP conditional fetching with login-wall
 * and redirect handling.
 */
import { execFile } from "node:child_process";
import { accessSync, constants, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { extractHtml, isLoginRedirect, looksLikeHtml } from "./html.ts";
import { buildArgs, formatCommentsList, parseCommandOutput } from "./rules.ts";
import type { CommandRule, MatchedRule } from "./rules.ts";

const run = promisify(execFile);

/** Raw fetch cap (8 MB) so large HTML pages and 50-page specs succeed; stored text caps at 1 MB. */
export const MAX_RAW_BYTES = 8 * 1024 * 1024;
export const MAX_STORED_CHARS = 1_000_000;
const FETCH_TIMEOUT_MS = 30_000;

export type FetchOutcome =
  | {
      status: "ok";
      title: string;
      body: string;
      comments: string;
      etag?: string;
      lastModified?: string;
      notes?: string[];
    }
  | { status: "not-modified" }
  | { status: "login-expired"; message: string; loginCommand?: string }
  | { status: "no-access"; message: string }
  | { status: "gone"; message: string }
  | { status: "moved"; message: string; movedTo: string }
  | { status: "unavailable"; message: string }
  | { status: "error"; message: string };

/** Resolves a program name along PATH (or full path) without invoking a shell. */
export function resolveProgram(program: string, envPath = process.env.PATH ?? ""): string | null {
  const candidates = /[\\/]/.test(program)
    ? [resolve(program)]
    : envPath
        .split(delimiter)
        .filter(Boolean)
        .map((dir) => join(dir, program));
  for (const candidate of candidates) {
    try {
      accessSync(candidate, constants.X_OK);
      return join(realpathSync.native(dirname(candidate)), basename(candidate));
    } catch {
      continue;
    }
  }
  return null;
}

/** Rejects programs or path arguments that point inside the synced context directory. */
export function checkOutsideContext(
  programPath: string,
  args: readonly string[],
  contextDir: string,
): void {
  if (!contextDir) return;
  let root: string;
  try {
    root = realpathSync.native(contextDir);
  } catch {
    return;
  }
  for (const part of [programPath, ...args]) {
    let target = resolve(homedir(), part);
    try {
      target = realpathSync.native(target);
    } catch {
      // Not every argument is a filesystem path.
    }
    const rel = relative(root, target);
    const inside = rel === "" || (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel));
    if (inside || part.includes(contextDir) || part.includes(root)) {
      throw new Error(
        "The program and its files must stay outside the context directory so synced content cannot choose what runs.",
      );
    }
  }
}

function boundText(text: string): { text: string; truncated: boolean } {
  if (text.length <= MAX_STORED_CHARS) return { text, truncated: false };
  return {
    text: text.slice(0, MAX_STORED_CHARS) + "\n\n[Trimmed at 1,000,000 characters.]",
    truncated: true,
  };
}

function classifyCliError(rule: CommandRule, stderr: string, message: string): FetchOutcome {
  const combined = `${stderr}\n${message}`.trim();
  if (rule.authError && new RegExp(rule.authError, "i").test(combined)) {
    const hint = rule.loginCommand ? ` Run \`${rule.loginCommand}\` and try again.` : "";
    return {
      status: "login-expired",
      message: `${rule.title} login has expired or is missing.${hint}`,
      loginCommand: rule.loginCommand,
    };
  }
  if (rule.notFoundError && new RegExp(rule.notFoundError, "i").test(combined)) {
    return {
      status: "gone",
      message: "This item could not be found at its source. It may have been deleted.",
    };
  }
  if (rule.forbiddenError && new RegExp(rule.forbiddenError, "i").test(combined)) {
    return {
      status: "no-access",
      message: "Your account does not have access to this item right now.",
    };
  }
  const short = (stderr || message).replace(/\s+/g, " ").trim().slice(0, 240);
  return { status: "error", message: `${rule.program} failed: ${short || "unknown error"}` };
}

async function execCommand(
  programPath: string,
  args: string[],
  signal?: AbortSignal,
): Promise<string> {
  const combined = AbortSignal.any([
    AbortSignal.timeout(FETCH_TIMEOUT_MS),
    ...(signal ? [signal] : []),
  ]);
  const child = run(programPath, args, {
    cwd: homedir(),
    encoding: "buffer",
    maxBuffer: MAX_RAW_BYTES,
    signal: combined,
    windowsHide: true,
  });
  child.child.stdin?.end();
  const { stdout } = await child;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(stdout);
  } catch {
    throw new Error("The program returned data that is not UTF-8 text.");
  }
}

async function fetchHttp(
  url: string,
  options: { etag?: string; lastModified?: string; signal?: AbortSignal },
): Promise<FetchOutcome> {
  const signal = AbortSignal.any([
    AbortSignal.timeout(FETCH_TIMEOUT_MS),
    ...(options.signal ? [options.signal] : []),
  ]);
  const headers: Record<string, string> = {
    "user-agent": "Sowuu/0.1 (personal saved copy)",
    accept: "text/html, text/markdown, text/plain;q=0.9, */*;q=0.1",
  };
  if (options.etag) headers["if-none-match"] = options.etag;
  if (options.lastModified) headers["if-modified-since"] = options.lastModified;

  let currentUrl = url;
  let response: Response;
  try {
    response = await fetch(currentUrl, { signal, redirect: "manual", headers });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    return {
      status: "error",
      message: `Could not reach ${new URL(url).host}: ${(error as Error).message}`,
    };
  }

  // Follow only harmless same-host trailing-slash or http->https upgrades; report all other moves.
  for (let hops = 0; hops < 2 && [301, 302, 303, 307, 308].includes(response.status); hops++) {
    const location = response.headers.get("location");
    await response.body?.cancel();
    if (!location) break;
    const nextUrl = new URL(location, currentUrl).href;
    if (isLoginRedirect(url, nextUrl)) {
      return {
        status: "login-expired",
        message: "The page redirected to a login screen. The last saved text was kept.",
      };
    }
    const a = new URL(currentUrl);
    const b = new URL(nextUrl);
    const onlySlashOrHttps =
      a.host === b.host &&
      a.search === b.search &&
      a.pathname.replace(/\/+$/, "") === b.pathname.replace(/\/+$/, "");
    if (!onlySlashOrHttps) {
      return {
        status: "moved",
        message: `The page moved to ${nextUrl}. Confirm if you want to follow the new address.`,
        movedTo: nextUrl,
      };
    }
    currentUrl = nextUrl;
    response = await fetch(currentUrl, { signal, redirect: "manual", headers });
  }

  if (response.status === 304) {
    await response.body?.cancel();
    return { status: "not-modified" };
  }
  if (response.status === 401) {
    await response.body?.cancel();
    return { status: "login-expired", message: "The site asked for a login (HTTP 401)." };
  }
  if (response.status === 403) {
    await response.body?.cancel();
    return { status: "no-access", message: "Access was refused (HTTP 403)." };
  }
  if (response.status === 404 || response.status === 410) {
    await response.body?.cancel();
    return { status: "gone", message: `The page is gone (HTTP ${response.status}).` };
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    return { status: "error", message: `The site answered with HTTP ${response.status}.` };
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.byteLength;
    if (total > MAX_RAW_BYTES) {
      await response.body.cancel();
      return { status: "error", message: "The page is larger than 8 MB." };
    }
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  let raw: string;
  try {
    raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { status: "error", message: "The page is not readable UTF-8 text." };
  }

  const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
  const etag = response.headers.get("etag") ?? undefined;
  const lastModified = response.headers.get("last-modified") ?? undefined;

  if (
    contentType.includes("text/plain") ||
    contentType.includes("text/markdown") ||
    !looksLikeHtml(raw)
  ) {
    const clean = raw.replace(/\r\n/g, "\n").trim();
    const h1 = /^#\s+(.+)$/m.exec(clean);
    const title = (
      h1?.[1] ??
      new URL(url).pathname.split("/").filter(Boolean).at(-1) ??
      new URL(url).host
    ).trim();
    const bounded = boundText(clean);
    return { status: "ok", title, body: bounded.text, comments: "", etag, lastModified };
  }

  const extracted = extractHtml(raw, url, currentUrl);
  if (extracted.loginWall) {
    return { status: "login-expired", message: extracted.loginWall };
  }
  if (!extracted.markdown) {
    return { status: "error", message: "No readable text was found on the page." };
  }
  const bounded = boundText(extracted.markdown);
  return {
    status: "ok",
    title: extracted.title || new URL(url).host,
    body: bounded.text,
    comments: "",
    etag,
    lastModified,
  };
}

export interface FetchOptions {
  contextDir?: string;
  etag?: string;
  lastModified?: string;
  signal?: AbortSignal;
  envPath?: string;
}

/** Fetches a matched URL via plain HTTP or an approved CLI program without a shell. */
export async function fetchMatched(
  matched: MatchedRule,
  options: FetchOptions = {},
): Promise<FetchOutcome> {
  const { rule, url, vars } = matched;
  if (rule.kind === "http") {
    return fetchHttp(url, options);
  }
  const programPath = resolveProgram(rule.program, options.envPath);
  if (!programPath) {
    return {
      status: "unavailable",
      message: `${rule.program} is not installed on this device.`,
    };
  }
  const args = buildArgs(rule.args, vars);
  checkOutsideContext(programPath, args, options.contextDir ?? "");

  let stdout: string;
  try {
    stdout = await execCommand(programPath, args, options.signal);
  } catch (error) {
    if (options.signal?.aborted) throw error;
    const err = error as Error & { stderr?: Buffer | string };
    const stderr = Buffer.isBuffer(err.stderr) ? err.stderr.toString("utf8") : (err.stderr ?? "");
    return classifyCliError(rule, stderr, err.message);
  }

  let parsed: { title: string; body: string; comments: string };
  try {
    parsed = parseCommandOutput(rule, stdout, vars);
  } catch (error) {
    return {
      status: "error",
      message: `Could not read ${rule.program} output: ${(error as Error).message}`,
    };
  }

  const notes: string[] = [];
  if (rule.commentsArgs?.length) {
    try {
      const cArgs = buildArgs(rule.commentsArgs, vars);
      checkOutsideContext(programPath, cArgs, options.contextDir ?? "");
      const cOut = await execCommand(programPath, cArgs, options.signal);
      const cJson = JSON.parse(cOut) as unknown;
      const formatted = formatCommentsList(cJson, rule.commentsPath ?? ["items", "comments"]);
      if (formatted) parsed.comments = formatted;
    } catch {
      // Keep the document text even when a company admin blocks the comments scope.
      notes.push("Comments could not be read on this check.");
    }
  }

  const bounded = boundText(parsed.body);
  return {
    status: "ok",
    title: parsed.title,
    body: bounded.text,
    comments: parsed.comments,
    ...(notes.length > 0 && { notes }),
  };
}
