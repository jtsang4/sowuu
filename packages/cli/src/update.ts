import { execFile, spawn } from "node:child_process";
import type { StdioOptions } from "node:child_process";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { appImage, readConfig } from "@sowuu/core/config";
import { call, NotRunningError } from "@sowuu/core/ipc";
import { RELEASES, VERSION } from "@sowuu/core/version";
import { gt, satisfies, valid } from "semver";
import { isTemporary, lastingPath, stopDaemon } from "./launch.ts";
import { hasService } from "./service.ts";

/**
 * How each package manager installs a version globally. npm is told its prefix, because with several
 * versions of Node.js the npm in `PATH` can belong to another one than the copy that runs.
 */
const MANAGERS = {
  npm: (version: string, root: string) => {
    const prefix = process.platform === "win32" ? root : dirname(root);
    return ["npm", ["install", "--global", "--prefix", prefix, `sowuu@${version}`]];
  },
  pnpm: (version: string) => ["pnpm", ["add", "--global", `sowuu@${version}`]],
  bun: (version: string) => ["bun", ["add", "--global", `sowuu@${version}`]],
} satisfies Record<string, (version: string, root: string) => [string, string[]]>;
type Manager = keyof typeof MANAGERS;

/** Who put this copy on the computer, and so who can replace it. */
export type Installation =
  // `root` is the directory whose `node_modules/sowuu` is the package.
  | { by: Manager; root: string }
  | { by: "app" }
  // bunx, npx or `pnpm dlx`.
  | { by: "cache" }
  | { by: "unknown"; path: string };

export interface Release {
  version: string;
  /** The versions of Node.js it runs on. */
  node?: string;
}

export interface UpdateResult {
  from: string;
  /** The version installed now. */
  to: string;
  /** The newest release, when no version was asked for. */
  latest: string | null;
  by: Manager;
  /** How the background process started again with the new version, if this started it. */
  daemon: "service" | "process" | null;
}

export function findInstallation(script = process.argv[1] ?? ""): Installation {
  if (process.versions.electron || appImage()) return { by: "app" };
  let real = script;
  try {
    real = fs.realpathSync(script);
  } catch {}
  if (isTemporary(script) || isTemporary(real)) return { by: "cache" };
  // The path that was started comes first: pnpm 12 links the package from a store without a lockfile.
  // pnpm 10 starts a path with the version in it, outside of its `node_modules`.
  for (const path of [lastingPath(script), real]) {
    const at = path.search(/[\\/]node_modules[\\/]/);
    if (at < 0) continue;
    const root = path.slice(0, at);
    const has = (name: string) => fs.existsSync(join(root, name));
    if ((has("bun.lock") || has("bun.lockb")) && /[\\/]install[\\/]global$/.test(root)) {
      return { by: "bun", root };
    }
    if (has("pnpm-lock.yaml") && /[\\/]global[\\/]/.test(root)) return { by: "pnpm", root };
    // The global directory of npm, `<prefix>/lib`, or `<prefix>` on Windows, is no project, and npm
    // links the program beside it.
    const linked =
      process.platform === "win32"
        ? has("sowuu.cmd")
        : basename(root) === "lib" && fs.existsSync(join(dirname(root), "bin", "sowuu"));
    if (linked && !has("package.json")) return { by: "npm", root };
    return { by: "unknown", path: real };
  }
  return { by: "unknown", path: real };
}

/** Asks the registry through the npm that comes with Sowuu, so that the user's `.npmrc` applies. */
export async function findRelease(wanted: string): Promise<Release> {
  const npm = join(
    dirname(createRequire(import.meta.url).resolve("npm/package.json")),
    "bin/npm-cli.js",
  );
  const args = [npm, "view", `sowuu@${wanted}`, "version", "engines", "--json"];
  const flags = ["--no-update-notifier", "--loglevel=error"];
  const output = await new Promise<string>((resolve, reject) => {
    const options = { timeout: 120_000, windowsHide: true };
    execFile(process.execPath, [...args, ...flags], options, (error, stdout, stderr) => {
      // For a version that does not exist, the JSON on the standard output says E404.
      if (!error || stdout.includes('"E404"')) resolve(stdout);
      else reject(new Error(stderr.trim() || error.message));
    });
  });
  type Answer = { version?: string; engines?: { node?: string } };
  // A range can match several versions. The last is the newest.
  const found = ([JSON.parse(output || "[]")].flat() as Answer[]).at(-1);
  // A shell runs it on Windows, so it has to be a version and nothing else.
  const version = valid(found?.version);
  if (!version) throw new Error(`There is no version ${wanted} of sowuu`);
  return { version, node: found?.engines?.node };
}

/** Installs a version with the package manager that installed this copy, and restarts Sowuu with it. */
export async function update(home: string, wanted: string | undefined): Promise<UpdateResult> {
  const installation = findInstallation();
  if (installation.by === "app") {
    throw new Error(
      `To update the app, download the new one from ${RELEASES}. It restarts the background process itself.`,
    );
  }
  if (installation.by === "cache") {
    throw new Error(
      "bunx, npx and pnpm dlx run what their cache has. `bunx sowuu@latest` and `npx -y sowuu@latest` get the newest version. " +
        "Or install it with `npm install -g sowuu`, `pnpm add -g sowuu` or `bun add -g sowuu`.",
    );
  }
  if (installation.by === "unknown") {
    throw new Error(
      `Cannot tell how ${installation.path} was installed. Update it the way you installed it, then run \`sowuu daemon restart\`.`,
    );
  }
  const { by, root } = installation;
  const { version, node } = await findRelease(wanted ?? "latest");
  const latest = wanted === undefined ? version : null;
  const result: UpdateResult = { from: VERSION, to: VERSION, latest, by, daemon: null };
  // Nothing to install. A pre-release stays until an older version is named on purpose. The
  // background process may still run the copy that was there before.
  if (version === VERSION || (latest !== null && gt(VERSION, latest))) {
    const running = await runningVersion(home);
    if (running === VERSION || (running === null && !hasService(home))) return result;
    return { ...result, daemon: await startAgain(home, root, running !== null, VERSION) };
  }
  if (node && !satisfies(process.versions.node, node)) {
    throw new Error(
      `Sowuu ${version} needs Node.js ${node}. This is ${process.versions.node}. Update Node.js first.`,
    );
  }

  const manager = MANAGERS[by](version, root);
  const line = commandLine(manager);
  process.stderr.write(`Sowuu ${VERSION} → ${version}, installed with ${by}\n$ ${line}\n`);
  // Windows cannot replace files that the background process or its compiler use. A process that
  // was asked to end is not restarted by systemd, launchd or the Task Scheduler.
  const wasRunning = await stopDaemon(home);
  const failure = await run(manager, { shell: process.platform === "win32" }).then(
    () => null,
    (error: Error) => error,
  );
  const endSentence = (text: string) => {
    const trimmed = text.trim();
    return !trimmed || /[.!?…]["”’)]*$/.test(trimmed) ? trimmed : `${trimmed}.`;
  };
  // The package in place decides. The wrapper of a version manager, such as mise, can fail afterwards.
  if (installed(root)?.version !== version) {
    const sudo = by === "npm" ? `, with sudo if ${root} belongs to root` : "";
    const [what, advice] = failure
      ? [endSentence(failure.message), `Run the command yourself${sudo}`]
      : [
          `\`${line}\` did not change ${join(root, "node_modules", "sowuu")}. That ${by} may install elsewhere.`,
          `Install ${version} there yourself`,
        ];
    const state = await startAgain(home, root, wasRunning, VERSION).then(
      () => `Sowuu ${VERSION} is still in use.`,
      (error: Error) => endSentence(`Sowuu ${VERSION} did not start again: ${error.message}`),
    );
    throw new Error(`${what} ${state}\n${advice}, then run \`sowuu update\` again.`);
  }
  if (failure) process.stderr.write(`${failure.message}, but Sowuu ${version} is in place.\n`);
  try {
    return { ...result, to: version, daemon: await startAgain(home, root, wasRunning, version) };
  } catch (error) {
    throw new Error(
      `${endSentence(`Sowuu ${version} is installed, but the background process did not start: ${(error as Error).message}`)} ` +
        "Try `sowuu daemon restart`.",
      { cause: error },
    );
  }
}

export function describeUpdate({ from, to, latest, daemon }: UpdateResult): string {
  if (daemon === "service") return `Sowuu ${to} runs in the background and starts with the system.`;
  if (daemon === "process") return `Sowuu ${to} runs in the background.`;
  if (from !== to || latest === null) return `Sowuu ${to} is installed.`;
  return latest === to
    ? `Sowuu ${to} is the newest version.`
    : `Sowuu ${to} is newer than the latest release, ${latest}.`;
}

/**
 * Starts the program that is installed now, as the one before ran. With commands that every version
 * has, so that going back to an older version works too.
 */
async function startAgain(
  home: string,
  root: string,
  wasRunning: boolean,
  version: string,
): Promise<UpdateResult["daemon"]> {
  if (!readConfig(home)) return null;
  const service = hasService(home);
  if (!service && !wasRunning) return null;
  // Not the path that started this process: that of pnpm 10 has the old version in it.
  const program = installed(root)?.program;
  if (!program) throw new Error(`There is no Sowuu in ${root}`);
  const args = [program, ...(service ? ["service", "install"] : ["daemon", "restart"])];
  await run([process.execPath, args], { env: { ...process.env, SOWUU_HOME: home } });
  const running = await runningVersion(home);
  if (running === null) throw new Error("The background process ended");
  if (running !== version)
    throw new Error(`The background process runs ${running}, not ${version}`);
  return service ? "service" : "process";
}

async function runningVersion(home: string): Promise<string | null> {
  try {
    return ((await call(home, "status")) as { version: string }).version;
  } catch (error) {
    if (error instanceof NotRunningError) return null;
    throw error;
  }
}

/** The version in the package directory that the package manager keeps up to date, and its program. */
function installed(root: string): { version?: string; program: string } | null {
  const dir = join(root, "node_modules", "sowuu");
  try {
    const found = JSON.parse(fs.readFileSync(join(dir, "package.json"), "utf8")) as {
      version?: string;
      bin: string | Record<string, string>;
    };
    const bin = typeof found.bin === "string" ? found.bin : found.bin.sowuu;
    return bin ? { version: found.version, program: join(dir, bin) } : null;
  } catch {
    return null;
  }
}

/** A command as a shell takes it. On Windows only a shell starts npm, pnpm and bun. */
function commandLine([command, args]: [string, string[]]): string {
  return [command, ...args.map((arg) => (/[\s"&|<>^()]/.test(arg) ? `"${arg}"` : arg))].join(" ");
}

/**
 * Runs a program with its output on the standard error output, which keeps that of `--json` clean.
 * npm, pnpm and bun are scripts on Windows, which only a shell starts.
 */
function run(
  [command, args]: [string, string[]],
  { env = process.env, shell = false } = {},
): Promise<void> {
  const line = commandLine([command, args]);
  const stdio: StdioOptions = ["inherit", 2, 2];
  const options = { env, stdio };
  const child = shell ? spawn(line, { ...options, shell: true }) : spawn(command, args, options);
  return new Promise((resolve, reject) => {
    child.once("error", (error) => reject(new Error(`\`${line}\` failed: ${error.message}`)));
    child.once("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(`\`${line}\` failed`)),
    );
  });
}
