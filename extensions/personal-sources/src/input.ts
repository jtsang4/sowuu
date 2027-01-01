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

export type Input =
  | { kind: "web"; url: string; header?: string }
  | { kind: "file"; path: string }
  | { kind: "program"; path: string; args: string[] };

/** What people recognize it by, on other devices too. An address can contain a secret, so this is only its host. */
export const placeOf = (input: Input): string =>
  input.kind === "web" ? new URL(input.url).host : basename(input.path);

const LIMIT = 256 * 1024;
const tooLong = "The input exceeds the 256 KiB sample limit.";
const run = promisify(execFile);

export function select({
  url,
  header,
  file,
  command,
}: {
  url?: string;
  header?: string;
  file?: string;
  command?: string;
}): Input {
  if ([url, file, command].filter(Boolean).length !== 1)
    throw new Error("Choose one of --url, --file or --command.");
  if (header && !url) throw new Error("A key needs a web address.");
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
  const argv: unknown = JSON.parse(command!);
  if (!Array.isArray(argv) || !argv[0] || !argv.every((arg) => typeof arg === "string"))
    throw new Error('Use a JSON array such as ["calendar","list"].');
  const [program, ...args] = argv as [string, ...string[]];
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
      const found = join(realpathSync.native(dirname(path)), basename(path));
      return { kind: "program", path: found, args };
    } catch {
      continue;
    }
  }
  throw new Error("Program not found. Give the full path to the executable.");
}

/** Other devices can change what is in the context directory, and would decide what runs here. */
function checkProgram({ path, args }: Extract<Input, { kind: "program" }>, context: string) {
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
  let bytes: Buffer;
  if (input.kind === "web") bytes = await web(input, key, signal);
  else if (input.kind === "file") bytes = local(input.path);
  else {
    checkProgram(input, context);
    try {
      const child = run(input.path, input.args, {
        // The background process has another present directory than whoever tried it.
        cwd: homedir(),
        encoding: "buffer",
        signal,
        maxBuffer: LIMIT,
        windowsHide: true,
      });
      child.child.stdin?.end();
      bytes = (await child).stdout;
    } catch {
      throw new Error("The program failed or returned more than 256 KiB.");
    }
  }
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
