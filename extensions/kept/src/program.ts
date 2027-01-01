/** Starts a program and reads what it prints, also where the program is a script of Windows. */
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { promisify } from "node:util";
import { windowsShell } from "@sowuu/sdk";

const run = promisify(execFile);
const onWindows = process.platform === "win32";

/** What the program prints. Fails as `execFile` does, and ends the program if nobody waits any more. */
export async function outputOf(
  path: string,
  args: string[],
  { signal, maxBuffer }: { signal: AbortSignal; maxBuffer: number },
): Promise<string> {
  signal.throwIfAborted();
  const shell = onWindows && /\.(?:cmd|bat)$/i.test(path) ? windowsShell(path, args) : undefined;
  // The background service can have another PATH than the terminal where the person allowed the program.
  const places = [dirname(path), dirname(process.execPath), process.env.PATH];
  const running = run(shell?.command ?? path, shell?.args ?? args, {
    cwd: homedir(),
    env: { ...process.env, ...shell?.env, PATH: places.filter(Boolean).join(delimiter) },
    maxBuffer,
    windowsHide: true,
    windowsVerbatimArguments: shell !== undefined,
    ...(!onWindows && { signal }),
  });
  running.child.stdin?.end();
  // Windows ends only the process itself, and that can be the shell around the program.
  const stop = () => {
    const taskkill = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
    const all = ["/pid", String(running.child.pid), "/t", "/f"];
    execFile(taskkill, all, { windowsHide: true }, (error) => {
      if (error) running.child.kill();
    });
  };
  if (onWindows) signal.addEventListener("abort", stop, { once: true });
  try {
    return (await running).stdout;
  } finally {
    signal.removeEventListener("abort", stop);
  }
}
