import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { AGENT_VARIABLES } from "@sowuu/core/agent-files";
import { _electron } from "playwright";
import type { ElectronApplication, Locator, Page } from "playwright";
import { removeDir } from "../../../packages/core/test/remove-dir.ts";

const APP = join(import.meta.dirname, "..");
/**
 * What starts the app. Nobody at a Mac sees its windows, so that tests can run while they work. `SHOW_WINDOWS=1` shows
 * them. On GitHub they show on every system, so that real windows are tested too, and so does a packaged app.
 */
const unseen =
  process.platform === "darwin" && !process.env.SHOW_WINDOWS && !process.env.GITHUB_ACTIONS;
export const START = [...(unseen ? ["-r", join(import.meta.dirname, "unseen.cjs")] : []), APP];
const CLI = join(APP, "../../packages/cli/dist/main.mjs");
const run = promisify(execFile);
const LOG_LINES = 40;
const active = new Set<Demo>();
const printed = new Set<Demo>();
let onFailed: ((fn: () => void) => void) | undefined;

if (process.env.VITEST) {
  const vitest = await import("vite-plus/test");
  onFailed = vitest.onTestFailed;
  vitest.afterEach(({ task }) => {
    if (task.result?.state === "fail") {
      for (const demo of active) {
        if (!printed.has(demo)) demo.printLogs();
      }
    }
    printed.clear();
    for (const demo of active) demo.clearConsole();
  });
}

/** The line of something that waits on the Overview while another card is open. */
export const lineOf = (page: Page, title: string): Locator =>
  page
    .getByRole("main")
    .getByRole("button", { name: title, expanded: false })
    .and(page.locator("main button:not(article button)"));
/** Its card, opened from its line if it is not the open one. */
export async function opened(page: Page, title: string): Promise<Locator> {
  const card = page.getByRole("article", { name: title });
  const line = lineOf(page, title);
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    const left = Math.max(100, deadline - Date.now());
    await card.or(line).waitFor({ timeout: left });
    if (await card.isVisible()) return card;
    // The app may open the card itself right as we click its collapsed line; settle on whichever happens first.
    const step = Math.min(1000, left);
    const open = card.waitFor({ timeout: step });
    const click = line.click({ timeout: step });
    open.catch(() => {});
    click.catch(() => {});
    try {
      await Promise.any([open, click]);
    } catch {
      // Neither settled in this slice; re-check until the deadline.
    }
    if (await card.isVisible()) return card;
  }
  await card.waitFor({ timeout: 100 });
  return card;
}

/** Two devices of one person and their server, all in one temporary directory. */
export class Demo {
  readonly dir = fs.mkdtempSync(join(tmpdir(), "sowuu-app-"));
  readonly #cleanups: (() => unknown)[] = [];
  #console: string[] = [];

  constructor() {
    active.add(this);
    try {
      onFailed?.(() => {
        printed.add(this);
        this.printLogs();
      });
    } catch {
      // Top-level Demo (outside a test): `afterEach` handles it instead.
    }
  }

  root = (device: string) => join(this.dir, device, "sowuu");
  home = (device: string) => join(this.dir, device, "home");

  /** Where Claude Code would keep its sessions on this device. */
  sessions = (device: string) => join(this.dir, device, "claude/projects");

  /** Where agents have their own files on this device. */
  user = (device: string) => join(this.dir, device, "user");

  /** Never the real sessions or agents of whoever runs this. */
  #env(device: string): Record<string, string> {
    fs.mkdirSync(this.user(device), { recursive: true });
    const own = Object.entries(process.env).filter(([name]) => !AGENT_VARIABLES.includes(name));
    return {
      ...(Object.fromEntries(own) as Record<string, string>),
      HOME: this.user(device),
      USERPROFILE: this.user(device),
      SOWUU_HOME: this.home(device),
      CLAUDE_CONFIG_DIR: join(this.dir, device, "claude"),
      CODEX_HOME: join(this.dir, device, "codex"),
    };
  }

  async cli(device: string, ...args: string[]): Promise<string> {
    const env = { ...this.#env(device), SOWUU_ACTOR: "claude-code" };
    const { stdout } = await run(process.execPath, [CLI, ...args], { env });
    return stdout.trim();
  }

  /** `sowuu dev` in the directory of an extension, with the same app as `open`. */
  async dev(cwd: string, ...args: string[]): Promise<string> {
    const packaged = process.env.SOWUU_APP;
    const env = {
      ...this.#env("author"),
      SOWUU_APP: packaged ?? (createRequire(import.meta.url)("electron") as string),
      ...(!packaged && { SOWUU_APP_DIR: APP }),
      ...(process.env.CI && { ELECTRON_DISABLE_SANDBOX: "1" }),
    };
    return (await run(process.execPath, [CLI, "dev", ...args], { cwd, env })).stdout.trim();
  }

  /** Changes files as a program does that works while nobody watches. */
  async unwatched(page: Page, change: () => void): Promise<void> {
    const working = (running: boolean) =>
      page.evaluate((input) => window.sowuu.call("working", input), { pid: process.pid, running });
    await working(true);
    change();
    await working(false);
  }

  write(device: string, file: string, content: string | Uint8Array): void {
    const target = join(this.root(device), file);
    fs.mkdirSync(dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }

  read(device: string, file: string): string {
    return fs.readFileSync(join(this.root(device), file), "utf8");
  }

  async startServer(): Promise<{ url: string; token: string }> {
    const args = [CLI, "server", "--data", join(this.dir, "server"), "--port", "0"];
    const server = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "inherit"] });
    this.#cleanups.push(async () => {
      if (server.exitCode !== null || server.signalCode !== null) return;
      const exited = once(server, "exit");
      server.kill();
      await exited;
    });
    let output = "";
    for await (const chunk of server.stdout) {
      output += String(chunk);
      const match = /127\.0\.0\.1:(\d+)[\s\S]*space: (\S+)\n/.exec(output);
      if (match) return { url: `http://127.0.0.1:${match[1]}`, token: match[2] as string };
    }
    throw new Error(`The server did not start: ${output}`);
  }

  /** Opens the real app as this device. `SOWUU_APP` tests a packaged one. */
  async open(
    device: string,
    /** `null`: as the app itself decides. */
    options: { language?: string; dark?: boolean | null } = {},
  ): Promise<{ app: ElectronApplication; page: Page; close: () => Promise<void> }> {
    const packaged = process.env.SOWUU_APP;
    const app = await _electron.launch({
      executablePath: packaged ?? (createRequire(import.meta.url)("electron") as string),
      args: [
        ...(packaged ? [] : START),
        `--user-data-dir=${join(this.dir, device, "app")}`,
        `--lang=${options.language ?? "en"}`,
        // A window that another one covers draws no frames, and Playwright waits for frames to click.
        "--disable-backgrounding-occluded-windows",
        ...(process.env.CI && process.platform === "linux" ? ["--no-sandbox"] : []),
      ],
      env: this.#env(device),
      colorScheme: options.dark === null ? null : options.dark ? "dark" : "light",
    });
    // On Windows the background process inherits the output of the app, and under heavy load a
    // stalled Electron main process can fail to acknowledge Playwright's request to quit.
    let closed: Promise<void> | undefined;
    const close = () =>
      (closed ??= (async () => {
        const child = app.process();
        const exited = new Promise<void>((resolve) =>
          child.exitCode !== null || child.signalCode !== null
            ? resolve()
            : child.once("exit", () => resolve()),
        );
        let timer: NodeJS.Timeout | undefined;
        try {
          await Promise.race([
            exited,
            app.close().catch(() => {}),
            new Promise<void>((resolve) => {
              timer = setTimeout(() => {
                try {
                  child.kill("SIGKILL");
                } catch {}
                resolve();
              }, 10_000);
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
      })());
    this.#cleanups.push(close);
    const page = await app.firstWindow();
    page.on("console", (msg) => {
      if (msg.type() !== "error" && msg.type() !== "warning") return;
      this.#console.push(`[${device} ${msg.type()}] ${msg.text()}`);
      if (this.#console.length > LOG_LINES) this.#console.shift();
    });
    return { app, page, close };
  }

  clearConsole(): void {
    this.#console = [];
  }

  /** Prints the tail of each device's daemon log and recent renderer warnings on test failure. */
  printLogs(): void {
    if (!fs.existsSync(this.dir)) return;
    for (const name of fs.readdirSync(this.dir)) {
      const log = join(this.home(name), "logs", "daemon.log");
      if (!fs.existsSync(log)) continue;
      const lines = fs.readFileSync(log, "utf8").trimEnd().split("\n");
      const tail = lines.slice(-LOG_LINES);
      console.error(
        `\n--- daemon.log (${name}, last ${tail.length} of ${lines.length} lines) ---\n${tail.join("\n")}\n`,
      );
    }
    if (this.#console.length > 0) {
      console.error(`--- renderer console ---\n${this.#console.join("\n")}\n`);
    }
  }

  async close(): Promise<void> {
    active.delete(this);
    for (const cleanup of this.#cleanups.reverse()) await cleanup();
    for (const name of fs.readdirSync(this.dir)) {
      if (fs.existsSync(join(this.home(name), "config.json"))) {
        await this.cli(name, "daemon", "stop").catch(() => {});
      }
    }
    removeDir(this.dir);
  }
}
