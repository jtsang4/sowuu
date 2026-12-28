import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { homedir, hostname, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { appImage, defaultHome, defaultRoot, readConfig } from "@sowuu/core/config";
import { call, NotRunningError, subscribe } from "@sowuu/core/ipc";
import type { CoreEvent } from "@sowuu/core/ipc";
import { app } from "electron";
import type { AppState, SetUpRequest } from "../bridge.ts";
import { findCommand, link, offerCommand } from "./terminal.ts";

/** The command line program that comes with the app. It contains the core. */
const CLI = app.isPackaged
  ? join(process.resourcesPath, "core", "main.mjs")
  : join(app.getAppPath(), "../../packages/cli/dist/main.mjs");

/** Not while Sowuu is developed, and not in the trial space of an extension. */
const INSTALLED = app.isPackaged && process.env.SOWUU_DEV !== "1";

export const home = defaultHome();
const image = appImage();

const PROGRAM = join(
  process.resourcesPath,
  "bin",
  process.platform === "win32" ? "sowuu.cmd" : "sowuu",
);
/** Stays the same when the app moves, and when the name of an AppImage changes with its version. */
const LINK = join(home, "bin", "sowuu");

/** What people and agents run. Files inside an AppImage have no lasting path, so there it is the link. */
export const COMMAND = image ? LINK : app.isPackaged ? PROGRAM : "sowuu";

/** Called by this name, an AppImage acts as the command. */
function linkCommand(): void {
  mkdirSync(dirname(LINK), { recursive: true, mode: 0o700 });
  link(image ?? PROGRAM, LINK);
}

/**
 * On Linux, Chromium leaves its files and sockets open in the programs it starts. The background
 * process would hold the locks and the display connection of an app that is long closed.
 */
const CLOSE_INHERITED =
  'for fd in /proc/self/fd/*; do fd=${fd##*/}; [ "$fd" -gt 2 ] && eval "exec $fd>&-"; done; exec "$@"';

function commandLine(args: string[]): [string, string[]] {
  const command = [process.execPath, CLI, ...args];
  return process.platform === "linux"
    ? ["bash", ["-c", CLOSE_INHERITED, "sowuu", ...command]]
    : [process.execPath, command.slice(1)];
}

/** Keeps the background process running and passes its events on. It outlives the window and the app. */
export class CoreConnection {
  state: AppState = { phase: "starting" };
  readonly #onEvent: (event: CoreEvent) => void;
  readonly #onState: (state: AppState) => void;
  #shell: Promise<NodeJS.ProcessEnv | null> | undefined;
  #terminal: Promise<boolean | null> | undefined;
  /** The system starts or stops the background process meanwhile, so the app must not do it too. */
  #handover: Promise<unknown> | null = null;

  constructor(onEvent: (event: CoreEvent) => void, onState: (state: AppState) => void) {
    this.#onEvent = onEvent;
    this.#onState = onState;
  }

  #set(state: AppState): void {
    this.state = state;
    this.#onState(state);
  }

  async start(): Promise<void> {
    try {
      if (!readConfig(home)) {
        this.#set({
          phase: "new",
          defaultRoot: defaultRoot(),
          defaultName: hostname().replace(/\.(local|lan|home)$/i, ""),
        });
        return;
      }
      this.#set({ phase: "starting" });
      if (image) linkCommand();
      const { version } = await this.#status();
      // The command that started the trial space of an extension also decides about its version.
      if (INSTALLED && version !== app.getVersion()) {
        // The program may have another path now. That of an AppImage contains the version.
        const command = (await this.startsWithSystem()) ? "service install" : "daemon restart";
        await this.#cli(command.split(" "));
      }
      this.#set({ phase: "ready" });
      void this.#follow();
    } catch (error) {
      this.#set({ phase: "failed", message: (error as Error).message });
    }
  }

  async #status(): Promise<{ version: string }> {
    try {
      return (await call(home, "status")) as { version: string };
    } catch (error) {
      if (!(error instanceof NotRunningError)) throw error;
      await this.#cli(["daemon", "start"]);
      return (await call(home, "status")) as { version: string };
    }
  }

  async #follow(): Promise<void> {
    await subscribe(home, this.#onEvent);
    // The process ended: an update from the command line, a crash, or the user stopped it.
    await new Promise((resolve) => setTimeout(resolve, 500));
    await this.#handover?.catch(() => {});
    await this.start();
  }

  /** Whether the background process starts when the user logs in. */
  async startsWithSystem(): Promise<boolean | null> {
    if (!INSTALLED) return null;
    const answer = await this.#cli(["--json", "service", "status"]);
    return (JSON.parse(answer) as { installed: boolean }).installed;
  }

  async setStartsWithSystem(on: boolean): Promise<void> {
    if (!INSTALLED) throw new Error("This copy of Sowuu is not installed");
    this.#handover = this.#cli(["service", on ? "install" : "uninstall"]);
    try {
      await this.#handover;
    } finally {
      this.#handover = null;
    }
  }

  /**
   * Makes `sowuu` available in new terminals, once per start of the app, and answers whether it is.
   * `null`: not the business of this copy, because it is not installed or has a home of its own.
   */
  inTerminal(): Promise<boolean | null> {
    return (this.#terminal ??= this.#offerCommand());
  }

  async #offerCommand(): Promise<boolean | null> {
    if (!INSTALLED || process.env.SOWUU_HOME) return null;
    // Opened from the disk image or from the downloads, it can be gone tomorrow.
    if (process.platform === "darwin" && !app.isInApplicationsFolder()) return null;
    if (process.platform === "win32") {
      return (
        Boolean(findCommand(process.env, "sowuu.cmd")) || (await isInUserPath(dirname(PROGRAM)))
      );
    }
    this.#shell ??= loginShellEnv();
    const env = await this.#shell;
    // Without an answer from the shell, nobody knows what it needs.
    if (!env) return false;
    // The other packages for Linux install the command themselves.
    if (process.platform === "linux" && !image) return Boolean(findCommand(env));
    linkCommand();
    return offerCommand(LINK, homedir(), { SHELL: userInfo().shell ?? undefined, ...env });
  }

  async setUp({ root, name, invite }: SetUpRequest): Promise<void> {
    const options = ["--root", root, "--name", name];
    // Not as an argument: other users of the computer can see those.
    await this.#cli([invite ? "join" : "init", ...options], invite);
    await this.start();
  }

  async #cli(args: string[], input = ""): Promise<string> {
    this.#shell ??= loginShellEnv();
    const env = {
      ...((await this.#shell) ?? process.env),
      SOWUU_HOME: home,
      ELECTRON_RUN_AS_NODE: "1",
    };
    return new Promise((resolve, reject) => {
      const options = { env, timeout: 120_000 };
      const child = execFile(...commandLine(args), options, (error, stdout, stderr) => {
        if (error) reject(new Error(stderr.trim() || error.message));
        else resolve(stdout);
      });
      // It fails when the program ends without reading it. The exit code tells more than that.
      child.stdin?.on("error", () => {}).end(input);
    });
  }
}

/**
 * An app opened from the Dock does not see what the user's shell sets, such as the token that
 * `.npmrc` refers to or the path to Git. This asks the shell once. `null`: it did not answer.
 */
function loginShellEnv(): Promise<NodeJS.ProcessEnv | null> {
  if (process.platform === "win32" || process.env.TERM) return Promise.resolve(process.env);
  const shell = process.env.SHELL ?? userInfo().shell ?? "/bin/sh";
  const mark = randomUUID();
  const command = `printf '%s' ${mark}; /usr/bin/env -0; printf '%s' ${mark}`;
  return new Promise((resolve) => {
    const options = { timeout: 10_000, maxBuffer: 8 * 1024 * 1024 };
    execFile(shell, ["-ilc", command], options, (_, stdout) => {
      const text = stdout.split(mark)[1];
      if (!text) return resolve(null);
      const pairs = text.split("\0").filter(Boolean);
      const env = Object.fromEntries(
        pairs.map((pair) => [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)]),
      );
      resolve({ ...process.env, ...env });
    });
  });
}

/** The installer adds it. An app that was open before does not have it in its own `PATH`. */
function isInUserPath(dir: string): Promise<boolean> {
  const reg = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "reg.exe");
  return new Promise((resolve) => {
    execFile(reg, ["query", "HKCU\\Environment", "/v", "Path"], (_, stdout) =>
      resolve(stdout.toLowerCase().includes(dir.toLowerCase())),
    );
  });
}
