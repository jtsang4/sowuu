import { spawn } from "node:child_process";
import { text } from "node:stream/consumers";

const WINDOWS = process.platform === "win32";

/** The exit code of a script that should be tried again soon, because nothing has happened yet. */
export const SOON = 75;

export class Failed extends Error {
  readonly code: number | null;
  constructor(message: string, code: number | null) {
    super(message);
    this.code = code;
  }
}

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
  // Windows starts it only through its shell, which would change some texts.
  const unsafe = WINDOWS && args.find((arg) => /["%!\r\n]/.test(arg));
  if (unsafe) throw new Error(`Windows cannot pass this on unchanged: ${unsafe}`);
  const child = spawn("sowuu", WINDOWS ? args.map((arg) => `"${arg}"`) : args, {
    shell: WINDOWS,
    windowsHide: true,
    cwd,
    env: { ...process.env, ...env },
  });
  const stop = () => child.kill("SIGTERM");
  signal?.addEventListener("abort", stop, { once: true });
  child.stdin.on("error", () => {}).end(input);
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
