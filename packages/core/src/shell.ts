import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { userInfo } from "node:os";
import { basename } from "node:path";
import { endPrograms, processGroups } from "./extensions/programs.ts";

const PATIENCE = 10_000;

/** Some service managers omit even the account name that programs use to find a login. */
export function userEnvironment(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  if (process.platform === "win32") return env;
  try {
    const account = userInfo();
    env.HOME ||= account.homedir;
    if (account.shell) env.SHELL ||= account.shell;
    env.USER ||= env.LOGNAME || account.username;
    env.LOGNAME ||= env.USER;
  } catch {
    // Containers can run as a user without an entry in the account database.
  }
  return env;
}

/** Exported variables of a new terminal, or null if the login shell did not answer. */
export async function loginShellEnv(): Promise<NodeJS.ProcessEnv | null> {
  const env = userEnvironment();
  const shell = env.SHELL;
  // An account that only runs services has no profile, so nothing is missing.
  if (!shell || ["nologin", "false"].includes(basename(shell))) return env;
  const answer = await ask(shell, env);
  if (!answer) return null;
  for (const pair of answer.split("\0").filter(Boolean)) {
    const at = pair.indexOf("=");
    env[pair.slice(0, at)] = pair.slice(at + 1);
  }
  delete env.SOWUU_READING_PROFILE;
  return env;
}

function ask(shell: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  // The profile can print anything before and after, and a program that it leaves running keeps the output open.
  const mark = randomUUID();
  const command = `printf '%s' ${mark}; /usr/bin/env -0; printf '%s' ${mark}`;
  return new Promise((resolve) => {
    const child = spawn(shell, [shell.endsWith("csh") ? "-ic" : "-ilc", command], {
      // See `call` in ipc.ts.
      env: { ...env, SOWUU_READING_PROFILE: "1" },
      cwd: env.HOME,
      detached: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const finish = (answer: string | null) => {
      process.off("exit", stop);
      clearTimeout(timer);
      child.stdout.destroy();
      resolve(answer);
    };
    const stop = () => {
      if (child.pid) endPrograms(processGroups(child.pid));
      finish(null);
    };
    const timer = setTimeout(stop, PATIENCE);
    process.once("exit", stop);
    let text = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      text += chunk;
      const [, answer, end] = text.split(mark);
      if (end !== undefined) finish(answer ?? null);
      else if (text.length > 8 * 1024 * 1024) stop();
    });
    child.on("error", () => finish(null)).on("close", () => finish(null));
  });
}
