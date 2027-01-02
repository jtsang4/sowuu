import { execFile, spawn } from "node:child_process";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { sowuuCommand } from "@sowuu/sdk";

/** The exit code of a script that should be tried again soon, because nothing has happened yet. */
export const SOON = 75;
/** Those of `ask.ts` if the same is asked already, and if nothing here is called what `--step-with` says. */
export const ASKED = 73;
export const NOT_HERE = 69;

export class Failed extends Error {
  readonly code: number | null;
  constructor(message: string, code: number | null) {
    super(message);
    this.code = code;
  }
}

/** Ends a script with the code of its failure, so that whoever started it need not read the text. */
export const coded =
  <C, R>(run: (call: C) => Promise<R>) =>
  (call: C): Promise<R | undefined> =>
    run(call).catch((error: unknown) => {
      if (!(error instanceof Failed) || error.code === null) throw error;
      console.error(error.message);
      process.exitCode = error.code;
      return undefined;
    });

interface Options {
  input?: string;
  cwd?: string;
  env?: Record<string, string>;
  signal?: AbortSignal;
}

/** What a command of Sowuu prints. If it fails, the message says what the person can do. */
export async function sowuu(
  args: string[],
  { input = "", cwd, env, signal }: Options = {},
): Promise<string> {
  signal?.throwIfAborted();
  const child = spawn(...sowuuCommand(args), {
    windowsHide: true,
    cwd,
    env: { ...process.env, ...env },
  });
  // On Windows SIGTERM ends the process before it can release the answer. The watcher
  // keeps a pipe open so go-on can stop its agent and record the outcome itself.
  const watching = env?.SOWUU_WATCH_ANSWER === "1";
  child.stdin.on("error", () => {});
  if (!watching) child.stdin.end(input);
  const stop = () => {
    if (watching) child.stdin.end();
    else if (process.platform === "win32" && child.pid && child.exitCode === null) {
      execFile(
        join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe"),
        ["/pid", String(child.pid), "/t", "/f"],
        { windowsHide: true },
        (error) => {
          if (error) child.kill();
        },
      );
    } else child.kill("SIGTERM");
  };
  signal?.addEventListener("abort", stop, { once: true });
  const ended = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject).once("close", resolve);
  });
  try {
    const [code, out, log] = await Promise.all([ended, text(child.stdout), text(child.stderr)]);
    if (code === 0) return out.trim();
    throw new Failed(log.trim() || `It ended with ${code}`, code);
  } finally {
    signal?.removeEventListener("abort", stop);
  }
}
