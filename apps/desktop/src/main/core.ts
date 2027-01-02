import { execFile, spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, join } from "node:path";
import { appImage, defaultHome, defaultRoot, readConfig } from "@sowuu/core/config";
import { call, NotRunningError, subscribe } from "@sowuu/core/ipc";
import type { CoreEvent } from "@sowuu/core/ipc";
import { loginShellEnv, userEnvironment } from "@sowuu/core/shell";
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
  #terminal: Promise<boolean | null> | undefined;
  /** The system starts or stops the background process meanwhile, so the app must not do it too. */
  #handover: Promise<unknown> | null = null;
  readonly #stopping = new AbortController();

  constructor(onEvent: (event: CoreEvent) => void, onState: (state: AppState) => void) {
    this.#onEvent = onEvent;
    this.#onState = onState;
  }

  stop(): void {
    this.#stopping.abort();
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
        // With a service this writes it again: the path of an AppImage contains the version.
        await this.#cli(["daemon", "restart"]);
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
    await subscribe(home, this.#onEvent, this.#stopping.signal);
    if (this.#stopping.signal.aborted) return;
    // The process ended: an update from the command line, a crash, or the user stopped it.
    await new Promise((resolve) => setTimeout(resolve, 500).unref());
    if (this.#stopping.signal.aborted) return;
    await this.#handover?.catch(() => {});
    if (this.#stopping.signal.aborted) return;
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
    const env = process.env.TERM ? userEnvironment() : await loginShellEnv();
    // Without an answer from the shell, nobody knows what it needs.
    if (!env) return false;
    // The other packages for Linux install the command themselves.
    if (process.platform === "linux" && !image) return Boolean(findCommand(env));
    linkCommand();
    return offerCommand(LINK, homedir(), env);
  }

  async setUp({ root, name, invite, recovery }: SetUpRequest): Promise<void> {
    const options = ["--root", root, "--name", name];
    // Not as an argument: other users of the computer can see those.
    const isJoin = recovery !== undefined || invite !== undefined;
    const args = recovery
      ? ["--json", "join", "--server", recovery.server, "--recovery", "-", ...options]
      : ["--json", isJoin ? "join" : "init", ...options];
    await this.#cli(
      args,
      recovery?.code ?? invite,
      isJoin
        ? (progress) => this.#onEvent({ type: "progress", space: "personal", ...progress })
        : undefined,
    );
    await this.start();
  }

  async #cli(
    args: string[],
    input = "",
    onProgress?: (progress: { received: number; total?: number }) => void,
  ): Promise<string> {
    const env = {
      ...process.env,
      SOWUU_HOME: home,
      ELECTRON_RUN_AS_NODE: "1",
      ...(onProgress && { SOWUU_PROGRESS: "1" }),
    };
    if (!onProgress) {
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
    return new Promise((resolve, reject) => {
      const [file, argv] = commandLine(args);
      const child = spawn(file, argv, { env, stdio: ["pipe", "pipe", "pipe"] });
      let stdout = "";
      let stderrBuf = "";
      const errors: string[] = [];
      let timedOut = false;
      let timer: NodeJS.Timeout | undefined;
      const resetTimer = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          timedOut = true;
          child.kill();
        }, 120_000);
      };
      resetTimer();
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdout += chunk;
      });
      child.stderr.setEncoding("utf8");
      const handleLine = (line: string) => {
        if (line.startsWith("SOWUU_PROGRESS:")) {
          resetTimer();
          try {
            const parsed = JSON.parse(line.slice("SOWUU_PROGRESS:".length)) as {
              received: number;
              total?: number;
            };
            onProgress(parsed);
          } catch {
            // Ignore malformed progress lines.
          }
        } else if (line) {
          errors.push(line);
        }
      };
      child.stderr.on("data", (chunk: string) => {
        stderrBuf += chunk;
        const lines = stderrBuf.split("\n");
        stderrBuf = lines.pop() ?? "";
        for (const line of lines) handleLine(line);
      });
      child.on("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.on("close", (code, signal) => {
        clearTimeout(timer);
        if (stderrBuf) handleLine(stderrBuf);
        if (code === 0) resolve(stdout);
        else {
          reject(
            new Error(
              errors.join("\n").trim() ||
                (timedOut
                  ? "The server did not answer in time"
                  : `Command exited with ${signal ?? code}`),
            ),
          );
        }
      });
      child.stdin.on("error", () => {}).end(input);
    });
  }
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
