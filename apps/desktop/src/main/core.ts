import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, symlinkSync } from "node:fs";
import { hostname, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { appImage, defaultHome, defaultRoot, readConfig } from "@sowuu/core/config";
import { call, NotRunningError, subscribe } from "@sowuu/core/ipc";
import type { CoreEvent } from "@sowuu/core/ipc";
import { app } from "electron";
import type { AppState, SetUpRequest } from "../bridge.ts";

/** The command line program that comes with the app. It contains the core. */
const CLI = app.isPackaged
  ? join(process.resourcesPath, "core", "main.mjs")
  : join(app.getAppPath(), "../../packages/cli/dist/main.mjs");

export const home = defaultHome();
const image = appImage();

/** What people and agents run. Its directory can be added to PATH. */
export const COMMAND = image
  ? join(home, "bin", "sowuu")
  : app.isPackaged
    ? join(process.resourcesPath, "bin", process.platform === "win32" ? "sowuu.cmd" : "sowuu")
    : "sowuu";

/** Files inside an AppImage have no lasting path. Called by this name, it acts as the command. */
function linkCommand(): void {
  if (!image) return;
  mkdirSync(dirname(COMMAND), { recursive: true, mode: 0o700 });
  rmSync(COMMAND, { force: true });
  symlinkSync(image, COMMAND);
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
  #env: Promise<NodeJS.ProcessEnv> | undefined;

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
      linkCommand();
      const { version } = await this.#status();
      // The command that started the trial space of an extension also decides about its version.
      const isMine = app.isPackaged && process.env.SOWUU_DEV !== "1";
      if (isMine && version !== app.getVersion()) await this.#cli(["daemon", "restart"]);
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
    await this.start();
  }

  async setUp({ root, name, invite }: SetUpRequest): Promise<void> {
    const options = ["--root", root, "--name", name];
    // Not as an argument: other users of the computer can see those.
    await this.#cli([invite ? "join" : "init", ...options], invite);
    await this.start();
  }

  async #cli(args: string[], input = ""): Promise<void> {
    this.#env ??= loginShellEnv();
    const env = { ...(await this.#env), SOWUU_HOME: home, ELECTRON_RUN_AS_NODE: "1" };
    await new Promise<void>((resolve, reject) => {
      const options = { env, timeout: 120_000 };
      const child = execFile(...commandLine(args), options, (error, _, stderr) => {
        if (error) reject(new Error(stderr.trim() || error.message));
        else resolve();
      });
      // It fails when the program ends without reading it. The exit code tells more than that.
      child.stdin?.on("error", () => {}).end(input);
    });
  }
}

/**
 * An app opened from the Dock does not see what the user's shell sets, such as the token that
 * `.npmrc` refers to or the path to Git. This asks the shell once.
 */
function loginShellEnv(): Promise<NodeJS.ProcessEnv> {
  if (process.platform === "win32" || process.env.TERM) return Promise.resolve(process.env);
  const shell = process.env.SHELL ?? userInfo().shell ?? "/bin/sh";
  const mark = randomUUID();
  const command = `printf '%s' ${mark}; /usr/bin/env -0; printf '%s' ${mark}`;
  return new Promise((resolve) => {
    const options = { timeout: 10_000, maxBuffer: 8 * 1024 * 1024 };
    execFile(shell, ["-ilc", command], options, (_, stdout) => {
      const text = stdout.split(mark)[1];
      if (!text) return resolve(process.env);
      const pairs = text.split("\0").filter(Boolean);
      const env = Object.fromEntries(
        pairs.map((pair) => [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)]),
      );
      resolve({ ...process.env, ...env });
    });
  });
}
