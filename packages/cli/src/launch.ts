import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { join } from "node:path";
import { call, createClient, NotRunningError } from "@sowuu/core/ipc";
import type { Client } from "@sowuu/core/ipc";
import { appImage, NotSetUpError, readConfig } from "@sowuu/core";

/**
 * The command that runs this program again: Node.js, or the desktop app acting as Node.js. The app
 * needs `ELECTRON_RUN_AS_NODE` for that.
 */
export function selfCommand(...args: string[]): [string, string[]] {
  const image = appImage();
  return image ? [image, args] : [process.execPath, [process.argv[1] as string, ...args]];
}

export function logFile(home: string): string {
  return join(home, "logs", "daemon.log");
}

/** Starts the background process and waits until it answers. */
export async function startDaemon(home: string): Promise<void> {
  if (!readConfig(home)) throw new NotSetUpError();
  fs.mkdirSync(join(home, "logs"), { recursive: true });
  const log = fs.openSync(logFile(home), "a", 0o600);
  const [command, args] = selfCommand("daemon", "run");
  const child = spawn(command, args, {
    detached: true,
    stdio: ["ignore", log, log],
    env: { ...process.env, SOWUU_HOME: home },
    windowsHide: true,
  });
  let exit: number | null | undefined;
  child.once("exit", (code) => (exit = code));
  child.unref();
  fs.closeSync(log);
  for (let waited = 0; waited < 60_000; waited += 100) {
    if (await isRunning(home)) return;
    if (exit !== undefined) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Sowuu did not start. See ${logFile(home)}`);
}

export async function isRunning(home: string): Promise<boolean> {
  try {
    await call(home, "status");
    return true;
  } catch (error) {
    if (error instanceof NotRunningError) return false;
    throw error;
  }
}

export async function stopDaemon(home: string): Promise<boolean> {
  if (!(await isRunning(home))) return false;
  await call(home, "shutdown");
  for (let i = 0; i < 100 && (await isRunning(home)); i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return true;
}

export async function connect(home: string): Promise<Client> {
  if (!(await isRunning(home))) await startDaemon(home);
  return createClient(home);
}
