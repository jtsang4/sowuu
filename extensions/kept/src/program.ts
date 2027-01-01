/** Starts a program and reads what it prints, also where the program is a script of Windows. */
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const onWindows = process.platform === "win32";

/**
 * What makes the shell of Windows start a script. npm installs its programs there as `.cmd`, which Node.js does not
 * start itself. The line only names variables, and the shell does not look into their values again. So nothing in an
 * address can become a command, and `%41` stays as it is.
 */
export function throughShell(
  path: string,
  args: string[],
): { args: string[]; env: Record<string, string> } {
  if (args.some((arg) => /["\r\n\0]/.test(arg)))
    throw new Error("A quotation mark or a line break cannot be passed to a .cmd file on Windows.");
  // A backslash at the end would take the quotation mark after it along.
  const values = [path, ...args.map((arg) => arg.replace(/\\+$/, "$&$&"))];
  const env = Object.fromEntries(values.map((value, i) => [`KEPT_PART_${i}`, value]));
  const line = values.map((value, i) => (value ? `"%KEPT_PART_${i}%"` : '""')).join(" ");
  return { args: ["/d", "/v:off", "/s", "/c", `"${line}"`], env };
}

/** What the program prints. Fails as `execFile` does, and ends the program if nobody waits any more. */
export async function outputOf(
  path: string,
  args: string[],
  { signal, maxBuffer }: { signal: AbortSignal; maxBuffer: number },
): Promise<string> {
  signal.throwIfAborted();
  const shell = onWindows && /\.(?:cmd|bat)$/i.test(path) ? throughShell(path, args) : undefined;
  // The background service can have another PATH than the terminal where the person allowed the program.
  const places = [dirname(path), dirname(process.execPath), process.env.PATH];
  const running = run(shell ? (process.env.ComSpec ?? "cmd.exe") : path, shell?.args ?? args, {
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
