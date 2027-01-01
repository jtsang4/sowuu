import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { userInfo } from "node:os";
import { endPrograms, processGroups } from "./extensions/programs.ts";

/** Some service managers omit even the account name that programs use to find a login. */
export function userEnvironment(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  if (process.platform === "win32") return env;
  try {
    const account = userInfo();
    env.HOME ||= account.homedir;
    env.SHELL ||= account.shell ?? undefined;
    env.USER ||= env.LOGNAME || account.username;
    env.LOGNAME ||= env.USER;
  } catch {
    // Containers can run as a user without an entry in the account database.
  }
  return env;
}

/** Exported variables of a new terminal, or null if the login shell did not answer. */
export async function loginShellEnv(env = userEnvironment()): Promise<NodeJS.ProcessEnv | null> {
  if (process.platform === "win32") return env;
  try {
    const shell = env.SHELL;
    if (!shell) return null;
    // The profile can print anything. Only read what env writes, including newlines in values.
    const mark = randomUUID();
    const command = `printf '%s' ${mark}; exec /usr/bin/env -0`;
    const child = spawn(shell, ["-ilc", command], {
      env,
      cwd: env.HOME,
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
      process.once("exit", stop);
      let text = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        text += chunk;
        if (text.length > 8 * 1024 * 1024) stop();
      });
      child.stdout.on("error", stop);
      child.on("error", stop);
      child.on("close", (code) => {
        process.off("exit", stop);
        clearTimeout(timer);
        resolve(code === 0 ? (text.split(mark)[1] ?? null) : null);
      });
    });
    if (!answer?.endsWith("\0")) return null;
    const result = { ...env };
    for (const pair of answer.slice(0, -1).split("\0")) {
      const at = pair.indexOf("=");
      if (at < 1) return null;
      const key = pair.slice(0, at);
      result[key] = pair.slice(at + 1);
    }
    return result;
  } catch {
    return null;
  }
}
