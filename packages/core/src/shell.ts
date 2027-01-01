import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { userInfo } from "node:os";
import { endPrograms, processGroups } from "./extensions/programs.ts";

/** Exported variables of a new terminal, or null if the login shell did not answer. */
export async function loginShellEnv(): Promise<NodeJS.ProcessEnv | null> {
  if (process.platform === "win32") return process.env;
  try {
    const shell = process.env.SHELL || userInfo().shell;
    if (!shell) return null;
    // The profile can print anything. Only read what env writes, including newlines in values.
    const mark = randomUUID();
    const command = `printf '%s' ${mark}; exec /usr/bin/env -0`;
    const child = spawn(shell, ["-ilc", command], {
      cwd: process.env.HOME,
      detached: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const answer = await new Promise<string | null>((resolve) => {
      const stop = () => {
        clearTimeout(timer);
        if (child.pid) endPrograms(processGroups(child.pid));
        child.stdout.destroy();
        resolve(null);
      };
      const timer = setTimeout(stop, 5000);
      let text = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        text += chunk;
        if (text.length > 8 * 1024 * 1024) stop();
      });
      child.stdout.on("error", stop);
      child.on("error", stop);
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve(code === 0 ? (text.split(mark)[1] ?? null) : null);
      });
    });
    if (!answer?.endsWith("\0")) return null;
    const env = { ...process.env };
    for (const pair of answer.slice(0, -1).split("\0")) {
      const at = pair.indexOf("=");
      if (at < 1) return null;
      const key = pair.slice(0, at);
      env[key] = pair.slice(at + 1);
    }
    return env;
  } catch {
    // A system account need not have a login shell, or even an entry in the user database.
    return null;
  }
}
