import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import type { World } from "./world.ts";

/**
 * A built checkout of Sowuu. Everything that can differ between two versions is in this file: how to start it, when
 * it has finished what it does by itself, and where a person looks and what they know about it. Change it here when a
 * new version offers more, and keep what older versions need.
 */
export class Version {
  readonly dir: string;
  /** The last commit that changed it, with `+` for local changes or a stale build. */
  readonly name: string;
  /** Its last commit came after it was built, so what runs may be older than its name says. */
  readonly isBehind: boolean;

  constructor(dir: string) {
    this.dir = resolve(dir);
    const built = builtAt(this.dir);
    const git = (...args: string[]) =>
      execFileSync("git", ["--no-optional-locks", "-C", this.dir, ...args], {
        encoding: "utf8",
      }).trim();
    // Only what belongs to Sowuu. A new story changes nothing about it, so setups stay usable.
    const parts = ["--", "packages", "apps", "extensions", "skills"];
    this.isBehind = built < Number(git("log", "-1", "--format=%ct", ...parts)) * 1000;
    const isChanged = this.isBehind || git("status", "--porcelain", ...parts) !== "";
    this.name = `${git("log", "-1", "--format=%h", "--abbrev=8", ...parts)}${isChanged ? "+" : ""}`;
  }

  /**
   * The package as npm would install it, in a directory of its own. In the checkout, an agent would see the whole
   * repository, and the parts of Sowuu that compile need files from all over it.
   */
  install(to: string): string {
    if (fs.existsSync(join(to, "node_modules"))) return to;
    const from = join(this.dir, "packages/cli");
    const temp = `${to}.${process.pid}`;
    fs.rmSync(temp, { recursive: true, force: true });
    fs.cpSync(join(from, "dist"), join(temp, "dist"), { recursive: true });
    const about = JSON.parse(fs.readFileSync(join(from, "package.json"), "utf8")) as object;
    const installed = { ...about, devDependencies: undefined, scripts: undefined };
    fs.writeFileSync(join(temp, "package.json"), JSON.stringify(installed, null, 2));
    const options = ["--prod", "--prefer-offline", "--ignore-workspace", "--ignore-scripts"];
    execFileSync("pnpm", ["install", ...options, "--config.node-linker=hoisted"], {
      cwd: temp,
      timeout: 120_000,
      killSignal: "SIGKILL",
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        TMPDIR: process.env.TMPDIR,
        npm_config_userconfig: "/dev/null",
      },
      stdio: "pipe",
    });
    fs.rmSync(to, { recursive: true, force: true });
    fs.renameSync(temp, to);
    return to;
  }

  /** As an ordinary installation does it. */
  installSkill(home: string): void {
    for (const agent of [".claude", ".codex"]) {
      const to = join(home, agent, "skills/sowuu");
      fs.cpSync(join(this.dir, "skills/sowuu"), to, { recursive: true });
    }
  }

  isSetUp = (world: World): boolean => fs.existsSync(join(world.home, ".sowuu/config.json"));

  /** Starts the background process again, as the computer would in the morning. So it notices the new time. */
  async start(world: World): Promise<void> {
    if (!this.isSetUp(world)) return;
    const { code, log } = await world.run("sowuu", ["daemon", "start"]);
    if (code !== 0) throw new Error(`The background process did not start: ${log}`);
  }

  async stop(world: World): Promise<void> {
    if (this.isSetUp(world)) await world.run("sowuu", ["daemon", "stop"]);
  }

  /** Whether extensions, subscriptions, or background commands are working right now. */
  async isBusy(world: World): Promise<boolean> {
    if (world.activeProcesses().length > 0) return true;
    if (!this.isSetUp(world)) return false;
    const [subs, exts] = await Promise.all([
      world.run("sowuu", ["--json", "sub", "ls"], 20_000),
      world.run("sowuu", ["--json", "ext", "ls"], 20_000),
    ]);
    if (subs.code !== 0 || exts.code !== 0) return true;
    const sources = JSON.parse(subs.out) as { state?: { running?: boolean } }[];
    const installed = JSON.parse(exts.out) as { state?: string }[];
    return (
      sources.some(({ state }) => state?.running) ||
      installed.some(({ state }) => state === "starting")
    );
  }

  /** The real app, with a window that nobody at this computer sees. */
  app(world: World): { electron: string; args: string[] } {
    const dir = join(this.dir, "apps/desktop");
    return {
      electron: createRequire(join(dir, "package.json"))("electron") as string,
      args: [
        "-r",
        join(import.meta.dirname, "hidden.cjs"),
        dir,
        `--user-data-dir=${join(world.root, "desktop")}`,
      ],
    };
  }

  /** What somebody who uses it knows about the app. Not what it can do for them. */
  readonly known =
    "Sowuu is an app on your computer. It keeps your things, your agents work with it, and you can open it and look.";
}

/** A fresh command line program can sit beside a window built from a different checkout. */
export function builtAt(dir: string) {
  const files = [
    "packages/cli/dist/main.mjs",
    "apps/desktop/out/main/index.js",
    "apps/desktop/out/preload/index.cjs",
    "apps/desktop/out/renderer/index.html",
  ];
  return Math.min(
    ...files.map((file) => {
      const built = fs.statSync(join(dir, file), { throwIfNoEntry: false });
      if (!built)
        throw new Error(`${dir} is not built: ${file} is missing. Run \`pnpm build\` there`);
      return built.mtimeMs;
    }),
  );
}
