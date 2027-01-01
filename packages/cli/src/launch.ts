import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { call, createClient, DENIED, NotRunningError } from "@sowuu/core/ipc";
import type { Client } from "@sowuu/core/ipc";
import { NotSetUpError, OutOfReach } from "@sowuu/core/messages";
import type { Reader } from "@sowuu/core/reader";
import { appImage, readConfig } from "@sowuu/core/config";
import { setZone } from "@sowuu/core/zone";

/**
 * The command that runs this program again: Node.js, or the desktop app acting as Node.js. The app
 * needs `ELECTRON_RUN_AS_NODE` for that.
 */
export function selfCommand(...args: string[]): [string, string[]] {
  const image = appImage();
  return image
    ? [image, args]
    : [process.execPath, [lastingPath(process.argv[1] as string), ...args]];
}

/** The runtime and the entry point of this copy, also for commands started by a script or an agent. */
export function exposeCommand(): void {
  const cli = fs.realpathSync(process.argv[1]!);
  const bin = join(dirname(cli), "bin");
  const path = process.env.PATH?.split(delimiter) ?? [];
  process.env.PATH = [bin, ...path.filter((dir) => dir !== bin)].join(delimiter);
  // Node falls back to looking up cmd.exe by name when a launcher omits ComSpec.
  if (process.platform === "win32") {
    process.env.ComSpec ||= join(process.env.SystemRoot ?? "C:\\Windows", "System32", "cmd.exe");
  }
  process.env.SOWUU_NODE = process.execPath;
  process.env.SOWUU_CLI = cli;
}

/** pnpm 10 starts a path that has the version in it and that an update removes. */
export function lastingPath(script: string): string {
  const link = script.replace(
    /([\\/])(?:node_modules[\\/])?\.pnpm[\\/][^\\/]+[\\/]node_modules[\\/]sowuu(?=[\\/])/,
    "$1node_modules$1sowuu",
  );
  try {
    return fs.realpathSync(link) === fs.realpathSync(script) ? link : script;
  } catch {
    return script;
  }
}

/** Whether bunx, npx, `pnpm dlx` or `yarn dlx` put the program into a cache that is emptied later. */
export function isTemporary(script: string): boolean {
  return /[\\/](?:_npx|dlx|dlx-[^\\/]+|\.?bunx-[^\\/]+|xfs-[^\\/]+)[\\/]/.test(script);
}

export function logFile(home: string): string {
  return join(home, "logs", "daemon.log");
}

/** Starts the background process and waits until it answers. */
export async function startDaemon(home: string, paused = false): Promise<void> {
  if (!readConfig(home)) throw new NotSetUpError();
  fs.mkdirSync(join(home, "logs"), { recursive: true });
  const log = fs.openSync(logFile(home), "a", 0o600);
  const [command, args] = selfCommand("daemon", "run");
  const child = spawn(command, args, {
    detached: true,
    stdio: ["ignore", log, log],
    env: {
      ...process.env,
      SOWUU_HOME: home,
      ...(paused && { SOWUU_START_PAUSED: "1" }),
      ...(process.env.TERM && { SOWUU_FROM_TERMINAL: "1" }),
    },
    windowsHide: true,
  });
  let exit: number | null | undefined;
  child.once("exit", (code) => (exit = code));
  child.unref();
  fs.closeSync(log);
  const limit = Number(process.env.SOWUU_START_TIMEOUT) || 60_000;
  for (let waited = 0; waited < limit; waited += 100) {
    if (await isRunning(home)) return;
    if (exit !== undefined) break;
    await new Promise((resolve) => setTimeout(resolve, Math.min(100, limit - waited)));
  }
  if (exit === undefined && child.pid && isAlive(child.pid))
    throw Object.assign(
      new Error(
        `Sowuu is still starting. Check with \`sowuu daemon status\`. See ${logFile(home)}`,
      ),
      { stillStarting: true },
    );
  throw new Error(`Sowuu did not start. See ${logFile(home)}`);
}

export type Status = Awaited<ReturnType<Client["status"]>>;

async function statusOf(home: string): Promise<Status | null> {
  try {
    return (await call(home, "status")) as Status;
  } catch (error) {
    if (!(error instanceof NotRunningError)) throw error;
    // macOS reports a missing socket before it checks the sandbox. Starting a daemon
    // would already have changed the store by the time the system refused listen().
    if (process.env.CODEX_SANDBOX === "seatbelt" || process.env.SANDBOX_RUNTIME === "1")
      throw new OutOfReach();
    return null;
  }
}

export const isRunning = async (home: string): Promise<boolean> => (await statusOf(home)) !== null;

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export async function stopDaemon(home: string): Promise<boolean> {
  const status = await statusOf(home);
  if (!status) return false;
  const pid = typeof status.pid === "number" && status.pid !== process.pid ? status.pid : null;
  await call(home, "shutdown").catch((error) => {
    if (!(error instanceof NotRunningError)) throw error;
  });
  // Wait past the daemon's own 10s shutdown limit and until the OS process has actually exited,
  // so deleting or moving the directory right after `daemon stop` does not hit locked files.
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline && ((await isRunning(home)) || (pid !== null && isAlive(pid)))) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return true;
}

/** Whether the system refused something, also deeper down. */
export function isDenied(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const { code = "" } = error as NodeJS.ErrnoException;
  return error instanceof OutOfReach || DENIED.has(code) || isDenied(error.cause);
}

/** Whether this process is kept away from Sowuu, as in the sandbox of an agent. */
export const isOutOfReach = (home: string): Promise<boolean> =>
  isRunning(home).then(
    () => false,
    (error) => isDenied(error),
  );

/** In a sandbox that keeps it from the background process, the client only reads. */
export async function connect(
  home: string,
): Promise<{ client: Client; reader?: Reader; status?: Status }> {
  let status: Status | null;
  try {
    status = await statusOf(home);
    if (!status) {
      await startDaemon(home);
      status = await statusOf(home);
    }
  } catch (error) {
    if (!isDenied(error)) throw error;
    const { openReader } = await import("@sowuu/core/reader");
    const reader = await openReader(home);
    if (reader.zone) setZone(reader.zone);
    return { client: reader.client, reader };
  }
  // A command and a script read and write dates like the background process. One from before an update says nothing.
  if (status?.zone) setZone(status.zone);
  return { client: createClient(home), status: status ?? undefined };
}
