import { fork } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { automaticFlag, endPrograms, processGroups } from "./programs.ts";
import { Peer } from "./protocol.ts";
import type { HostApi, Message, WorkerApi } from "./protocol.ts";

const FILE = fileURLToPath(
  new URL(import.meta.url.endsWith(".ts") ? "./worker.ts" : "./worker.mjs", import.meta.url),
);
const TIMEOUT = 5 * 60_000;
/** Tells a command that an extension started it, so perhaps nobody watches. */
export const BACKGROUND = "SOWUU_BACKGROUND";

/** Runs the code of one extension, apart from Sowuu so that it cannot take it down. */
export class ExtensionProcess {
  readonly #child: ChildProcess;
  readonly #peer: Peer;
  readonly #abort = new AbortController();
  readonly #automatic: boolean;
  #stopping?: Promise<void>;
  readonly exited: Promise<void>;

  /** With the ID of this device for automatic runs, which can be stopped together with their programs. */
  constructor(host: HostApi, device?: string, env = process.env) {
    const automatic = device !== undefined;
    this.#automatic = automatic;
    this.#child = fork(FILE, automatic ? [automaticFlag(device)] : [], {
      detached: automatic && process.platform !== "win32",
      serialization: "advanced",
      env: { ...env, ELECTRON_RUN_AS_NODE: "1", [BACKGROUND]: "1" },
      execArgv: ["--no-warnings"],
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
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
