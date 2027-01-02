import { execFile } from "node:child_process";
import {
  accessSync,
  constants,
  openSync,
  closeSync,
  fstatSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { windowsShell } from "@sowuu/sdk";
import type { CollectorContext } from "@sowuu/sdk";

export type Input =
  | { kind: "web"; url: string; header?: string }
  | { kind: "file"; path: string }
  | {
      kind: "program";
      path: string;
      args: string[];
      /** Arguments for further lists. */
      more?: string[][];
      /** Arguments that print the whole of one entry, with `{id}` for its ID. */
      detail?: string[];
    };
type Program = Extract<Input, { kind: "program" }>;

/** What people recognize it by, on other devices too. An address can contain a secret, so this is only its host. */
export const placeOf = (input: Input): string =>
  input.kind === "web" ? new URL(input.url).host : basename(input.path);

const LIMIT = 256 * 1024;
const tooLong = "The input exceeds the 256 KiB sample limit.";
const run = promisify(execFile);
const onWindows = process.platform === "win32";

/** Finds the executable as a terminal would, preferring `.exe` and `.cmd` over npm's POSIX shims on Windows. */
export function findProgram(
  program: string,
  envPath = process.env.PATH ?? "",
  isWindows = onWindows,
): string | null {
  const names =
    isWindows && !/\.(?:exe|cmd|bat)$/i.test(program)
      ? [`${program}.exe`, `${program}.cmd`]
      : [program];
  const dirs = /[\\/]/.test(program) ? [""] : envPath.split(delimiter).filter(Boolean);
  for (const path of dirs.flatMap((dir) => names.map((name) => resolve(dir, name)))) {
    try {
      accessSync(path, constants.X_OK);
      if (!statSync(path).isFile()) continue;
      // An update can replace what a link leads to. The directory itself can belong to one shell only.
      return join(realpathSync.native(dirname(path)), basename(path));
    } catch {
      continue;
    }
  }
  return null;
}

/** How Node.js starts a program, routing `.cmd`/`.bat` scripts through `cmd.exe` on Windows. */
export function programCall(
  path: string,
  args: string[],
  isWindows = onWindows,
): { command: string; args: string[]; env: NodeJS.ProcessEnv; verbatim: boolean } {
  const shell = isWindows && /\.(?:cmd|bat)$/i.test(path) ? windowsShell(path, args) : undefined;
  // The background service can have another PATH than the terminal where the person allowed the program.
  const places = [dirname(path), dirname(process.execPath), process.env.PATH];
  return {
    command: shell?.command ?? path,
    args: shell?.args ?? args,
    env: { ...process.env, ...shell?.env, PATH: places.filter(Boolean).join(delimiter) },
    verbatim: shell !== undefined,
  };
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
  if (detail && !command) throw new Error("--detail needs --command.");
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
  const value = JSON.parse(command!) as unknown[];
  const lists = (Array.isArray(value?.[0]) ? value : [value]) as string[][];
  const commands = detail ? [...lists, JSON.parse(detail) as string[]] : lists;
  for (const argv of commands)
    if (!Array.isArray(argv) || !argv[0] || !argv.every((arg) => typeof arg === "string"))
      throw new Error('Use a JSON array such as ["calendar","list"], or an array of several.');
  const program = lists[0]![0]!;
  if (commands.some(([other]) => other !== program))
    throw new Error("All commands of a source need the same program.");
  const [args, ...more] = lists.map((argv) => argv.slice(1)) as [string[], ...string[][]];
  const one = detail ? commands.at(-1)!.slice(1) : undefined;
  if (one && !one.some((arg) => arg.includes("{id}")))
    throw new Error("--detail needs {id} where the id of an entry goes.");
  const found = findProgram(program);
  if (found) {
    return {
      kind: "program",
      path: found,
      args,
      ...(more.length && { more }),
      ...(one && { detail: one }),
    };
  }
  throw new Error("Program not found. Give the full path to the executable.");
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

/** The time limit holds for each command. */
async function output(path: string, args: string[], context: string, abort?: AbortSignal) {
  checkProgram(path, args, context);
  const signal = AbortSignal.any([AbortSignal.timeout(30_000), ...(abort ? [abort] : [])]);
  signal.throwIfAborted();
  const call = programCall(path, args);
  const child = run(call.command, call.args, {
    // The background process has another present directory than whoever tried it.
    cwd: homedir(),
    env: call.env,
    encoding: "buffer",
    maxBuffer: LIMIT,
    windowsHide: true,
    windowsVerbatimArguments: call.verbatim,
    ...(!onWindows && { signal }),
  });
  child.child.stdin?.end();
  // Windows ends only the process itself, and that can be the shell around the program.
  const stop = () => {
    const taskkill = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
    execFile(
      taskkill,
      ["/pid", String(child.child.pid), "/t", "/f"],
      { windowsHide: true },
      (e) => {
        if (e) child.child.kill();
      },
    );
  };
  if (onWindows) signal.addEventListener("abort", stop, { once: true });
  try {
    return textOf((await child).stdout);
  } catch (error) {
    if ((error as Error).message === notText) throw error;
    throw new Error("The program failed or returned more than 256 KiB.");
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

const notText = "The input is not UTF-8 text.";
function textOf(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error(notText);
  }
}

/**
 * An ID comes from outside and becomes an argument. This can be no option, no path out of a directory and no
 * second argument, and there is no shell.
 */
export const isSafeId = (id: string) => /^\w[\w.:@=+-]{0,255}$/.test(id);

export const readOne = (
  { path, detail }: Program,
  id: string,
  context: string,
  abort?: AbortSignal,
) =>
  output(
    path,
    detail!.map((arg) => arg.replaceAll("{id}", id)),
    context,
    abort,
  );

/** One text for each list, or only the text. */
export async function readInput(
  input: Input,
  name: string,
  secrets: CollectorContext["secrets"],
  /** The context directory. */
  context: string,
  abort?: AbortSignal,
): Promise<string | string[]> {
  if (input.kind === "program") {
    const first = await output(input.path, input.args, context, abort);
    if (!input.more) return first;
    const all = [first];
    for (const args of input.more) all.push(await output(input.path, args, context, abort));
    return all;
  }
  const signal = AbortSignal.any([AbortSignal.timeout(30_000), ...(abort ? [abort] : [])]);
  const key = input.kind === "web" && input.header ? await secrets.get(name) : undefined;
  if (input.kind === "web" && input.header && !key)
    throw new Error(`Store the key here with sowuu ext secret personal-sources ${name}`);
  const text = textOf(input.kind === "web" ? await web(input, key, signal) : local(input.path));
  if (key && [key, key.replace(/^Bearer /i, "")].some((value) => value && text.includes(value)))
    throw new Error("The response contains the access key. No sample was saved.");
  return text;
}
