import * as fs from "node:fs";
import { basename, delimiter, dirname, join, resolve } from "node:path";

/** What the user's shell has in its environment, such as `PATH`, `SHELL` and `ZDOTDIR`. */
type ShellEnv = NodeJS.ProcessEnv;

const directories = (env: ShellEnv) =>
  (env.PATH ?? env.Path ?? "").split(delimiter).filter(Boolean);

/** The `sowuu` that a terminal runs. It may be another one than that of the app, such as from npm. */
export function findCommand(env: ShellEnv, name = "sowuu"): string | null {
  const isProgram = (file: string) => {
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return fs.statSync(file).isFile();
    } catch {
      return false;
    }
  };
  return (
    directories(env)
      .map((dir) => join(dir, name))
      .find(isProgram) ?? null
  );
}

/** Replaces what is there in one step, so the command never misses. */
export function link(target: string, file: string): void {
  const next = `${file}.${process.pid}`;
  fs.rmSync(next, { force: true });
  fs.symlinkSync(target, next);
  try {
    fs.renameSync(next, file);
  } catch (error) {
    fs.rmSync(next, { force: true });
    throw error;
  }
}

/**
 * Makes `command` available in new terminals, on macOS and Linux. Answers whether it is. It changes as
 * little as it can: nothing if there is a `sowuu`, else a link in a directory that the shell already
 * searches, else a line in the file that the shell reads at its start.
 */
export function offerCommand(
  command: string,
  userHome: string,
  env: ShellEnv,
  shared = "/usr/local/bin",
): boolean {
  if (findCommand(env)) return true;
  if (env.SOWUU_NO_MODIFY_PATH) return false;
  const searched = directories(env).map((dir) => resolve(dir));
  for (const dir of [join(userHome, ".local/bin"), join(userHome, "bin"), shared]) {
    if (!searched.includes(dir) || belongsToHomebrew(dir)) continue;
    const file = join(dir, "sowuu");
    // It does not run, or the search had found it. Only a link that leads nowhere is of no use to anyone.
    const there = fs.lstatSync(file, { throwIfNoEntry: false });
    if (there && !(there.isSymbolicLink() && !fs.existsSync(file))) continue;
    try {
      if (dir !== shared) fs.mkdirSync(dir, { recursive: true });
      link(command, file);
      return true;
    } catch {
      // It belongs to another user, as /usr/local/bin often does.
    }
  }
  try {
    addToProfile(dirname(command), userHome, env);
    return true;
  } catch {
    return false;
  }
}

/** Homebrew complains about files there that it does not know. */
function belongsToHomebrew(dir: string): boolean {
  return fs.existsSync(join(dir, "brew")) || fs.existsSync(join(dir, "../Homebrew"));
}

function addToProfile(dir: string, userHome: string, env: ShellEnv): void {
  const short = dir.replace(userHome, "$HOME");
  const [file, line] = profile(userHome, env, short);
  const before = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const isKnown = before
    .split("\n")
    .some((text) => !text.trim().startsWith("#") && (text.includes(short) || text.includes(dir)));
  if (isKnown) return;
  fs.mkdirSync(dirname(file), { recursive: true });
  const gap = before === "" ? "" : before.endsWith("\n") ? "\n" : "\n\n";
  fs.appendFileSync(file, `${gap}# Added by Sowuu\n${line}\n`);
}

/** The file that a new terminal reads. At the end of `PATH`, a `sowuu` that the user installs wins. */
function profile(userHome: string, env: ShellEnv, dir: string): [file: string, line: string] {
  const line = `export PATH="$PATH:${dir}"`;
  switch (basename(env.SHELL ?? "")) {
    case "zsh":
      return [join(env.ZDOTDIR || userHome, ".zshrc"), line];
    case "fish":
      return [
        join(env.XDG_CONFIG_HOME || join(userHome, ".config"), "fish/config.fish"),
        `set -gx PATH $PATH "${dir}"`,
      ];
    case "bash": {
      if (process.platform !== "darwin") return [join(userHome, ".bashrc"), line];
      // Terminals on macOS start a login shell. Bash reads only the first of these that exists.
      const files = [".bash_profile", ".bash_login", ".profile"].map((name) =>
        join(userHome, name),
      );
      return [files.find((file) => fs.existsSync(file)) ?? (files[0] as string), line];
    }
    default:
      return [join(userHome, ".profile"), line];
  }
}
