import { execFileSync, fork, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { constants, setPriority } from "node:os";
import { fileURLToPath } from "node:url";
import { automaticFlag, endPrograms, processGroups } from "./programs.ts";
import { Peer } from "./protocol.ts";
import type { HostApi, Message, WorkerApi } from "./protocol.ts";

const FILE = fileURLToPath(
  new URL(import.meta.url.endsWith(".ts") ? "./worker.ts" : "./worker.mjs", import.meta.url),
);
const TIMEOUT = 5 * 60_000;
const NO_NETWORK_PROFILE = "(version 1)(allow default)(deny network*)";
/** Tells a command that an extension started it, so perhaps nobody watches. */
export const BACKGROUND = "SOWUU_BACKGROUND";
/** Tells a worker to block Node network APIs in-process (paired with OS sandbox on macOS). */
export const NO_NETWORK = "SOWUU_NO_NETWORK";

export interface ProcessOptions {
  /** Caps memory and keeps network access out of the worker (and child processes on macOS). */
  isolated?: { memoryMB?: number };
}

let canSandboxMac: boolean | undefined;
function useMacSandbox(): boolean {
  if (process.platform !== "darwin") return false;
  if (canSandboxMac !== undefined) return canSandboxMac;
  try {
    execFileSync("/usr/bin/sandbox-exec", ["-p", NO_NETWORK_PROFILE, "/usr/bin/true"], {
      stdio: "ignore",
      timeout: 3000,
    });
    canSandboxMac = true;
  } catch {
    canSandboxMac = false;
  }
  return canSandboxMac;
}

function workerEnv(isolated: boolean): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: "1", [BACKGROUND]: "1" };
  if (isolated) {
    env[NO_NETWORK] = "1";
    for (const k of Object.keys(env)) if (/^(http|https|all)_proxy$/i.test(k)) delete env[k];
  }
  return env;
}

/** Runs the code of one extension, apart from Sowuu so that it cannot take it down. */
export class ExtensionProcess {
  readonly #child: ChildProcess;
  readonly #peer: Peer;
  readonly #abort = new AbortController();
  readonly #automatic: boolean;
  #stopping?: Promise<void>;
  readonly exited: Promise<void>;

  /** With the ID of this device for automatic runs, which can be stopped together with their programs. */
  constructor(host: HostApi, device?: string, options: ProcessOptions = {}) {
    const automatic = device !== undefined;
    const isolated = options.isolated !== undefined;
    this.#automatic = automatic;
    const args = automatic ? [automaticFlag(device)] : [];
    const execArgv = [
      "--no-warnings",
      ...(isolated ? [`--max-old-space-size=${options.isolated?.memoryMB ?? 256}`] : []),
    ];
    const common = {
      detached: automatic && process.platform !== "win32",
      serialization: "advanced" as const,
      env: workerEnv(isolated),
      stdio: ["ignore", "pipe", "pipe", "ipc"] as ["ignore", "pipe", "pipe", "ipc"],
    };
    this.#child =
      isolated && useMacSandbox()
        ? spawn(
            "/usr/bin/sandbox-exec",
            ["-p", NO_NETWORK_PROFILE, process.execPath, ...execArgv, FILE, ...args],
            common,
          )
        : fork(FILE, args, { ...common, execArgv });
    if (isolated && this.#child.pid) {
      try {
        setPriority(this.#child.pid, constants.priority.PRIORITY_BELOW_NORMAL);
      } catch {}
    }
    for (const stream of [this.#child.stdout, this.#child.stderr]) {
      stream?.on("data", (data: Buffer) => host.log(data.toString().trimEnd()));
    }
    this.#peer = new Peer(
      (message) => {
        if (this.#child.connected) this.#child.send(message, () => {});
      },
      (method, params) => (host[method as keyof HostApi] as (p: unknown) => unknown)(params),
    );
    this.#child.on("message", (message) => void this.#peer.receive(message as Message));
    this.exited = new Promise((resolve) => {
      const onExit = () => {
        const { pid } = this.#child;
        if (automatic && !this.#stopping && pid && process.platform !== "win32")
          endPrograms(new Set([pid]));
        const reason = new Error("The extension's process stopped");
        this.#abort.abort(reason);
        this.#peer.close(reason);
        resolve();
      };
      this.#child.once("exit", onExit).once("error", onExit);
    });
  }

  call<M extends keyof WorkerApi>(
    method: M,
    params: Parameters<WorkerApi[M]>[0],
    { timeout = TIMEOUT, signal }: { timeout?: number; signal?: AbortSignal } = {},
  ): Promise<ReturnType<WorkerApi[M]>> {
    const signals = [this.#abort.signal];
    if (Number.isFinite(timeout)) signals.push(AbortSignal.timeout(timeout));
    if (signal) signals.push(signal);
    const result = this.#peer.call(method, params, AbortSignal.any(signals));
    return result as Promise<ReturnType<WorkerApi[M]>>;
  }

  stop(): Promise<void> {
    return (this.#stopping ??= this.#stop());
  }

  async #stop(): Promise<void> {
    const { pid } = this.#child;
    if (this.#automatic && pid && !this.#abort.signal.aborted) {
      // Remember helpers before cancellation can leave them without their parent. The schedulers
      // send their cancellations in this turn. Wait for delivery unless the worker is stuck.
      const groups = processGroups(pid);
      await Promise.resolve();
      await this.call("stopping", null, { timeout: 1000 }).catch(() => {});
      if (!this.#abort.signal.aborted) {
        for (const group of processGroups(pid)) groups.add(group);
      }
      endPrograms(groups);
    }
    if (this.#child.connected) this.#child.disconnect();
    const timer = setTimeout(() => this.#child.kill("SIGKILL"), 3000);
    await this.exited;
    clearTimeout(timer);
  }
}
