import { execFile, execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import { loginShellEnv } from "@sowuu/core/shell";
import { findCommand, link, offerCommand } from "../src/main/terminal.ts";

const run = promisify(execFile);

function tempDir(parent = tmpdir()): string {
  const dir = fs.mkdtempSync(join(parent, "sowuu-terminal-"));
  onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10 }));
  return dir;
}

describe.skipIf(process.platform === "win32")("the command in a terminal", () => {
  /** A user whose shell searches these directories in the home, and the app with its link. */
  function user(shell: string, ...searched: string[]) {
    const home = tempDir();
    const program = join(home, "Sowuu.app/sowuu");
    const command = join(home, ".sowuu/bin/sowuu");
    const write = (file: string, text: string, mode = 0o644) => {
      fs.mkdirSync(dirname(join(home, file)), { recursive: true });
      fs.writeFileSync(join(home, file), text, { mode });
    };
    write("Sowuu.app/sowuu", "#!/bin/sh\necho from the app\n", 0o755);
    fs.mkdirSync(dirname(command), { recursive: true });
    link(program, command);
    const env: NodeJS.ProcessEnv = {
      HOME: home,
      SHELL: shell,
      PATH: [...searched.map((dir) => join(home, dir)), "/usr/bin", "/bin"].join(":"),
    };
    const offer = () => offerCommand(command, home, env, join(home, "shared"));
    const read = (file: string) => fs.readFileSync(join(home, file), "utf8");
    const files = () => fs.readdirSync(home).sort();
    return { home, command, env, write, offer, read, files };
  }

  test("is a link where the shell looks already, and stays one", () => {
    const { home, env, command, offer, files } = user("/bin/zsh", ".local/bin/", "bin");
    expect(offer()).toBe(true);
    expect(offer()).toBe(true);
    expect(findCommand(env)).toBe(join(home, ".local/bin/sowuu"));
    expect(fs.readlinkSync(join(home, ".local/bin/sowuu"))).toBe(command);
    expect(files()).toEqual([".local", ".sowuu", "Sowuu.app"]);
  });

  test("leaves the sowuu that the user has", () => {
    const { home, env, write, offer, read, files } = user("/bin/zsh", ".local/bin", "npm/bin");
    write("npm/bin/sowuu", "from npm", 0o755);
    expect(offer()).toBe(true);
    expect(findCommand(env)).toBe(join(home, "npm/bin/sowuu"));
    expect(read("npm/bin/sowuu")).toBe("from npm");
    expect(files()).toEqual([".sowuu", "Sowuu.app", "npm"]);
  });

  test("replaces a link that leads nowhere, but no file of the user", () => {
    const { home, env, write, offer, read } = user("/bin/zsh", ".local/bin", "bin");
    write(".local/bin/sowuu", "not a program");
    fs.mkdirSync(join(home, "bin"));
    fs.symlinkSync(join(home, "removed"), join(home, "bin/sowuu"));
    expect(offer()).toBe(true);
    expect(read(".local/bin/sowuu")).toBe("not a program");
    expect(findCommand(env)).toBe(join(home, "bin/sowuu"));
  });

  test("goes into the profile when only Homebrew has a directory for it", () => {
    const { write, offer, read, files } = user("/bin/zsh", "shared");
    write("shared/brew", "");
    write(".zshrc", "alias ll='ls -l'");
    expect(offer()).toBe(true);
    expect(offer()).toBe(true);
    expect(read(".zshrc")).toBe(
      "alias ll='ls -l'\n\n# Added by Sowuu\nexport PATH=\"$PATH:$HOME/.sowuu/bin\"\n",
    );
    expect(files()).toEqual([".sowuu", ".zshrc", "Sowuu.app", "shared"]);
  });

  test("changes nothing when the user does not want it", () => {
    const { env, offer, files } = user("/bin/zsh", ".local/bin");
    env.SOWUU_NO_MODIFY_PATH = "1";
    expect(offer()).toBe(false);
    expect(files()).toEqual([".sowuu", "Sowuu.app"]);
  });

  test("says so when the profile cannot be changed", () => {
    const { home, offer } = user("/bin/zsh");
    fs.mkdirSync(join(home, ".zshrc"));
    expect(offer()).toBe(false);
  });

  const mac = process.platform === "darwin";
  test.for([
    ["zsh", ".zshrc"],
    ["bash", mac ? ".bash_profile" : ".bashrc"],
    ["fish", ".config/fish/config.fish"],
    ["sh", ".profile"],
  ])("runs in a new terminal with %s", async ([name, profile], { skip }) => {
    const shell = findCommand({ PATH: `${process.env.PATH}:/bin` }, name);
    if (!shell) return skip();
    const { env, offer, home } = user(shell);
    expect(offer()).toBe(true);
    expect(fs.existsSync(join(home, profile as string))).toBe(true);
    const isLogin = mac || name === "sh";
    const { stdout } = await run(shell, [isLogin ? "-ilc" : "-ic", "sowuu"], { env });
    expect(stdout).toContain("from the app");
  });

  test.for(["zsh", "bash", "fish", "sh", "tcsh"])(
    "reads the login profile of %s",
    async (name, { skip }) => {
      const shell = findCommand({ PATH: `${process.env.PATH}:/bin` }, name);
      if (!shell) return skip();
      const { home, write } = user(shell);
      const file = {
        zsh: ".zshrc",
        bash: ".bash_profile",
        fish: ".config/fish/config.fish",
        sh: ".profile",
        tcsh: ".tcshrc",
      }[name]!;
      const set = { fish: "set -gx LETTER_LOGIN ready", tcsh: "setenv LETTER_LOGIN ready" }[name];
      write(file, `${set ?? "export LETTER_LOGIN=ready"}\n`);
      vi.stubEnv("SHELL", shell);
      vi.stubEnv("HOME", home);
      vi.stubEnv("ZDOTDIR", home);
      vi.stubEnv("XDG_CONFIG_HOME", join(home, ".config"));
      vi.stubEnv("SOWUU_HOME", join(home, "data"));
      onTestFinished(() => {
        vi.unstubAllEnvs();
      });
      expect((await loginShellEnv())?.LETTER_LOGIN).toBe("ready");
    },
  );

  test.runIf(mac)("does not hide the profile that Bash reads", () => {
    const { write, offer, files, read } = user("/bin/bash");
    write(".profile", "export A=1\n");
    expect(offer()).toBe(true);
    expect(files()).toEqual([".profile", ".sowuu", "Sowuu.app"]);
    expect(read(".profile")).toContain(".sowuu/bin");
  });
});

// The installed app, as people have it. It changes this user's applications or PATH, so only a computer
// that is thrown away afterwards may do it.
describe.runIf(process.env.CI && process.env.SOWUU_APP)("the installed app", () => {
  const packaged = process.env.SOWUU_APP ?? "";
  const release = (dir: string, ending: string) =>
    join(dir, fs.readdirSync(dir).find((name) => name.endsWith(ending)) as string);

  test.skipIf(process.platform === "win32")(
    "brings the command to new terminals",
    { timeout: 120_000 },
    async () => {
      const home = tempDir();
      let program: string;
      if (process.platform === "darwin") {
        fs.mkdirSync(join(homedir(), "Applications"), { recursive: true });
        const place = tempDir(join(homedir(), "Applications"));
        execFileSync("ditto", [join(packaged, "../../.."), join(place, "Sowuu.app")]);
        program = join(place, "Sowuu.app/Contents/MacOS/Sowuu");
      } else {
        program = release(join(dirname(packaged), ".."), ".AppImage");
      }
      const shell = process.env.SHELL || userInfo().shell || "/bin/bash";
      const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, SHELL: shell };
      for (const name of ["TERM", "SOWUU_HOME", "ZDOTDIR", "XDG_CONFIG_HOME"]) delete env[name];
      const args = [`--user-data-dir=${join(home, "app")}`];
      if (process.platform === "linux") args.push("--no-sandbox");
      const app = spawn(program, args, { env, stdio: "inherit" });
      const exited = new Promise((resolve) => app.once("exit", resolve));
      onTestFinished(async () => {
        app.kill();
        await exited;
      });
      const script = "command -v sowuu && sowuu --help";
      const terminal = [process.platform === "darwin" ? "-ilc" : "-ic", script];
      const stdout = await vi.waitFor(async () => (await run(shell, terminal, { env })).stdout, {
        timeout: 60_000,
        interval: 1000,
      });
      // Where it is depends on the directories that this computer has in its PATH.
      const found = stdout.split("\n")[0] as string;
      const command = join(home, ".sowuu/bin/sowuu");
      if (found !== command) {
        onTestFinished(() => fs.rmSync(found));
        expect(fs.readlinkSync(found)).toBe(command);
      }
      expect(stdout).toContain("Usage: sowuu");
    },
  );

  test.runIf(process.platform === "win32")(
    "is in the PATH until it is uninstalled",
    { timeout: 20 * 60_000 },
    async () => {
      const powershell = async (script: string) =>
        (await run("powershell.exe", ["-NoProfile", "-Command", script])).stdout.trim();
      const stored = async () =>
        (await run("reg.exe", ["query", "HKCU\\Environment", "/v", "Path"])).stdout.trim();
      // An entry with a variable has to stay as it is.
      await powershell(
        `$k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true);
         $p = $k.GetValue('Path', '', 'DoNotExpandEnvironmentNames').TrimEnd(';');
         $k.SetValue('Path', $p + ';%USERPROFILE%\\sowuu-test', 'ExpandString')`,
      );
      const before = await stored();
      expect(before).toContain("%USERPROFILE%\\sowuu-test");

      const installer = release(join(dirname(packaged), ".."), ".exe");
      const place = join(process.env.LOCALAPPDATA as string, "Programs", "@sowuudesktop");
      // The installer comes with checks in PowerShell. On the ARM computers of GitHub each takes 50 s.
      const isSlow = process.arch === "arm64";
      for (const _ of isSlow ? ["install"] : ["install", "update"]) {
        await run(installer, ["/S"]);
        const after = await stored();
        expect(after).toBe(`${before};${join(place, "resources\\bin")}`);
      }

      // What a terminal gets that is opened now.
      const path = await powershell(
        "[Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + " +
          "[Environment]::GetEnvironmentVariable('Path', 'User')",
      );
      const env = Object.fromEntries(
        Object.entries(process.env).filter(([name]) => name.toUpperCase() !== "PATH"),
      );
      const options = { env: { ...env, Path: path } };
      const git = "C:\\Program Files\\Git\\bin\\bash.exe";
      for (const [shell, args] of [
        ["cmd.exe", ["/c", "sowuu --help"]],
        ["powershell.exe", ["-NoProfile", "-Command", "sowuu --help"]],
        [git, ["-lc", "sowuu --help"]],
      ] as const) {
        const { stdout } = await run(shell, args, options);
        expect(stdout, basename(shell)).toContain("Usage: sowuu");
      }

      await run(join(place, "Uninstall Sowuu.exe"), ["/S"]);
      // The uninstaller goes on in a copy of itself.
      const patience = { timeout: isSlow ? 8 * 60_000 : 60_000, interval: 500 };
      await vi.waitFor(async () => expect(await stored()).toBe(before), patience);
      await vi.waitFor(() => expect(fs.existsSync(join(place, "Sowuu.exe"))).toBe(false), patience);
    },
  );
});
