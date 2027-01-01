import { spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import { text } from "node:stream/consumers";
import { windowsShell } from "@sowuu/sdk";

export interface Start {
  args: string[];
  /** For the standard input, because an argument has a limit and others can see it. */
  input: string;
  /** Keeps the input open until the output has this, for a program that ends with its input. */
  until?: RegExp;
}

export interface Ended {
  code: number | null;
  out: string;
  log: string;
}

/** How long an agent has to put its files in order when it is stopped. */
const GRACE = 3000;
const WINDOWS = process.platform === "win32";

/** Where a command is, or null if it is not installed. */
export function find(command: string, path = process.env.PATH ?? ""): string | null {
  const names = WINDOWS ? [`${command}.exe`, `${command}.cmd`] : [command];
  for (const dir of path.split(delimiter).filter(Boolean)) {
    for (const name of names) {
      const file = join(dir, name);
      try {
        accessSync(file, constants.X_OK);
        if (statSync(file).isFile()) return file;
      } catch {
        // Not here.
      }
    }
  }
  return null;
}

/** Runs a program to its end, with everything that it starts. If it is stopped, `out` has what came until then. */
export async function run(
  program: string,
  { args, input, until }: Start,
  { cwd, signal }: { cwd: string; signal: AbortSignal },
): Promise<Ended> {
  signal.throwIfAborted();
  // Windows starts a script only through its shell. Arguments travel via env so nothing is parsed.
  const shell = WINDOWS && /\.(cmd|bat)$/i.test(program) ? windowsShell(program, args) : undefined;
  const child = spawn(shell?.command ?? program, shell?.args ?? args, {
    cwd,
    ...(shell && { env: { ...process.env, ...shell.env }, windowsVerbatimArguments: true }),
    // A group of its own, so that its helpers end with it.
    detached: !WINDOWS,
    windowsHide: true,
  });
  const kill = (how: "SIGTERM" | "SIGKILL") => {
    if (!child.pid) return;
    if (WINDOWS) spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true });
    else {
      try {
        process.kill(-child.pid, how);
      } catch {
        // It has just ended.
      }
    }
  };
  let late: NodeJS.Timeout | undefined;
  const stop = () => {
    kill("SIGTERM");
    late = setTimeout(kill, GRACE, "SIGKILL");
  };
  signal.addEventListener("abort", stop, { once: true });
  try {
    const ended = new Promise<number | null>((resolve, reject) => {
      child.once("error", reject).once("close", resolve);
    });
    // It may end without reading everything. The exit code tells more than that.
    child.stdin.on("error", () => {});
    if (until) child.stdin.write(input);
    else child.stdin.end(input);
    let out = "";
    child.stdout.setEncoding("utf8").on("data", (part: string) => {
      out += part;
      if (until?.test(out)) child.stdin.end();
    });
    const [code, log] = await Promise.all([ended, text(child.stderr)]);
    return { code, out, log };
  } finally {
    signal.removeEventListener("abort", stop);
    clearTimeout(late);
    // A helper can go on when the agent itself has ended.
    if (late && !WINDOWS) kill("SIGKILL");
  }
}
