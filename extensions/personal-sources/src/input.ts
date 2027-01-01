import { execFile } from "node:child_process";
import {
  accessSync,
  constants,
  openSync,
  closeSync,
  fstatSync,
  readSync,
  realpathSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import type { CollectorContext } from "@sowuu/sdk";

export interface DetailInput {
  path: string;
  args: string[];
}

export type Input =
  | { kind: "web"; url: string; header?: string }
  | { kind: "file"; path: string }
  | {
      kind: "program";
      path: string;
      args: string[];
      extraArgs?: string[][];
      detail?: DetailInput;
    };

/** Whether a program input runs several fixed lists of the same executable. */
export const isMultiProgram = (input: Input): boolean =>
  input.kind === "program" && Array.isArray(input.extraArgs) && input.extraArgs.length > 0;

/** What people recognize it by, on other devices too. An address can contain a secret, so this is only its host. */
export const placeOf = (input: Input): string =>
  input.kind === "web" ? new URL(input.url).host : basename(input.path);

const LIMIT = 256 * 1024;
const MULTI_LIMIT = 512 * 1024;
const MAX_LISTS = 10;
const tooLong = "The input exceeds the 256 KiB sample limit.";
const run = promisify(execFile);

/** Strict identifier for `--detail` substitution: no leading hyphen, @, whitespace, slashes or control chars. */
export const SAFE_ID = /^[A-Za-z0-9._:][A-Za-z0-9._:@-]{0,127}$/;

function resolveProgram(program: string): string {
  const paths = /[\\/]/.test(program)
    ? [resolve(program)]
    : (process.env.PATH ?? "")
        .split(delimiter)
        .filter(Boolean)
        .map((dir) => join(dir, program));
  for (const path of paths) {
    try {
      accessSync(path, constants.X_OK);
      // An update can replace what a link leads to. The directory itself can belong to one shell only.
      return join(realpathSync.native(dirname(path)), basename(path));
    } catch {
      continue;
    }
  }
  throw new Error("Program not found. Give the full path to the executable.");
}

function parseArgv(raw: unknown, example: string): [string, ...string[]] {
  if (!Array.isArray(raw) || !raw[0] || !raw.every((arg) => typeof arg === "string"))
    throw new Error(`Use a JSON array such as ${example}.`);
  return raw as [string, ...string[]];
}

function selectDetail(detail: string): DetailInput {
  const [program, ...args] = parseArgv(JSON.parse(detail), '["mail","show","messages","{id}"]');
  if (program.includes("{id}"))
    throw new Error("The program name in --detail must be fixed and cannot contain {id}.");
  if (!args.some((arg) => arg.includes("{id}")))
    throw new Error("--detail must include {id} in at least one argument.");
  return { path: resolveProgram(program), args };
}

export function select({
  url,
  header,
  file,
  command,
  detail,
}: {
  url?: string;
  header?: string;
  file?: string;
  command?: string;
  detail?: string;
}): Input {
  if ([url, file, command].filter(Boolean).length !== 1)
    throw new Error("Choose one of --url, --file or --command.");
  if (header && !url) throw new Error("A key needs a web address.");
  if (detail && !command) throw new Error("--detail requires --command.");
  if (url) {
    const target = new URL(url);
    if (
      !["https:", "http:"].includes(target.protocol) ||
      target.username ||
      target.password ||
      target.hash
    )
      throw new Error("Use an HTTP or HTTPS address without a login or fragment.");
    if (header) {
      if (
        !/^[a-z][a-z0-9-]*$/i.test(header) ||
        /^(host|connection|content-length|transfer-encoding)$/i.test(header)
      )
        throw new Error("Choose a credential header such as X-Key.");
      if (
        target.protocol !== "https:" &&
        !["localhost", "127.0.0.1", "[::1]"].includes(target.hostname)
      )
        throw new Error("Use HTTPS for the key.");
    }
    return { kind: "web", url: target.href, header };
  }
  if (file) return { kind: "file", path: realpathSync(file) };
  const parsed: unknown = JSON.parse(command!);
  const detailSpec = detail ? selectDetail(detail) : undefined;
  if (Array.isArray(parsed) && parsed.length > 0 && Array.isArray(parsed[0])) {
    if (parsed.length > MAX_LISTS) throw new Error(`At most ${MAX_LISTS} commands per source.`);
    const commands = parsed.map((entry) =>
      parseArgv(entry, '[["bank","list","accounts"],["bank","list","transactions"]]'),
    );
    const firstPath = resolveProgram(commands[0]![0]);
    for (const [program] of commands.slice(1)) {
      if (resolveProgram(program) !== firstPath)
        throw new Error("All commands in one source must run the same program.");
    }
    const extraArgs = commands.slice(1).map(([, ...rest]) => rest);
    return {
      kind: "program",
      path: firstPath,
      args: commands[0]!.slice(1),
      ...(extraArgs.length > 0 && { extraArgs }),
      ...(detailSpec && { detail: detailSpec }),
    };
  }
  const [program, ...args] = parseArgv(parsed, '["calendar","list"]');
  return {
    kind: "program",
    path: resolveProgram(program),
    args,
    ...(detailSpec && { detail: detailSpec }),
  };
}

/** Other devices can change what is in the context directory, and would decide what runs here. */
function checkProgram(path: string, args: string[], context: string) {
  const root = realpathSync.native(context);
  for (const part of [path, ...args]) {
    let target = resolve(homedir(), part);
    try {
      target = realpathSync.native(target);
    } catch {
      // Not every argument is a path.
    }
    const below = relative(root, target);
    const isInside = below !== ".." && !below.startsWith(".." + sep) && !isAbsolute(below);
    if (isInside || part.includes(context) || part.includes(root))
      throw new Error(
        "Keep the program and its files outside the context directory. Other devices can change what is in there.",
      );
  }
}

export function local(path: string) {
  if (realpathSync(path) !== path) throw new Error("The approved path now points elsewhere.");
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const before = fstatSync(fd);
    if (!before.isFile()) throw new Error("Expected an ordinary file.");
    if (before.size > LIMIT) throw new Error(tooLong);
    const bytes = Buffer.alloc(before.size);
    const n = readSync(fd, bytes);
    const after = fstatSync(fd);
    if (n !== bytes.length || before.size !== after.size || before.mtimeMs !== after.mtimeMs)
      throw new Error("The file changed during the read.");
    return bytes;
  } finally {
    closeSync(fd);
  }
}

async function web(
  input: Extract<Input, { kind: "web" }>,
  key: string | undefined,
  signal: AbortSignal,
) {
  const response = await fetch(input.url, {
    signal,
    redirect: "manual",
    headers: input.header && key ? { [input.header]: key } : {},
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    const target = response.headers.get("location");
    if (target && [301, 302, 303, 307, 308].includes(response.status)) {
      const slash = new URL(input.url);
      if (!input.header && !slash.pathname.endsWith("/")) {
        slash.pathname += "/";
        if (URL.parse(target, input.url)?.href === slash.href)
          throw new Error(`Only a trailing slash was added. Try ${slash.href}`);
      }
      throw new Error(
        `Ask the person before following this redirect: ${JSON.stringify(target.slice(0, 200))}`,
      );
    }
    throw new Error(`HTTP ${response.status}`);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    if ((size += chunk.byteLength) > LIMIT) throw new Error(tooLong);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function execProgram(
  path: string,
  args: string[],
  context: string,
  signal: AbortSignal,
): Promise<string> {
  checkProgram(path, args, context);
  let bytes: Buffer;
  try {
    const child = run(path, args, {
      // The background process has another present directory than whoever tried it.
      cwd: homedir(),
      encoding: "buffer",
      signal,
      maxBuffer: LIMIT,
      windowsHide: true,
    });
    child.child.stdin?.end();
    bytes = (await child).stdout;
  } catch (error) {
    if (signal.aborted) throw error;
    throw new Error("The program failed or returned more than 256 KiB.");
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("The input is not UTF-8 text.");
  }
}

export async function readDetail(
  detail: DetailInput,
  id: string,
  context: string,
  abort?: AbortSignal,
): Promise<string> {
  if (!SAFE_ID.test(id)) {
    throw new Error(`Unsafe id for --detail: ${JSON.stringify(id)}`);
  }
  const signal = AbortSignal.any([AbortSignal.timeout(30_000), ...(abort ? [abort] : [])]);
  const args = detail.args.map((arg) => arg.replaceAll("{id}", id));
  return execProgram(detail.path, args, context, signal);
}

export async function readInput(
  input: Input,
  name: string,
  secrets: CollectorContext["secrets"],
  /** The context directory. */
  context: string,
  abort?: AbortSignal,
): Promise<string> {
  const signal = AbortSignal.any([AbortSignal.timeout(30_000), ...(abort ? [abort] : [])]);
  const key = input.kind === "web" && input.header ? await secrets.get(name) : undefined;
  if (input.kind === "web" && input.header && !key)
    throw new Error(`Store the key here with sowuu ext secret personal-sources ${name}`);
  if (input.kind === "program") {
    if (input.extraArgs?.length) {
      const lists = [input.args, ...input.extraArgs];
      const parts: string[] = [];
      let total = 0;
      for (const args of lists) {
        const out = await execProgram(input.path, args, context, signal);
        total += Buffer.byteLength(out);
        if (total > MULTI_LIMIT)
          throw new Error("Combined output exceeds the 512 KiB sample limit.");
        parts.push(out);
      }
      return JSON.stringify(parts);
    }
    return execProgram(input.path, input.args, context, signal);
  }
  let bytes: Buffer;
  if (input.kind === "web") bytes = await web(input, key, signal);
  else bytes = local(input.path);
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("The input is not UTF-8 text.");
  }
  if (key && [key, key.replace(/^Bearer /i, "")].some((value) => value && text.includes(value)))
    throw new Error("The response contains the access key. No sample was saved.");
  return text;
}
