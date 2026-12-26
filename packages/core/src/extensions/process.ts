import { fork } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Peer } from "./protocol.ts";
import type { Contributions, HostApi, Message, WorkerApi, WorkerInit } from "./protocol.ts";

const FILE = fileURLToPath(
  new URL(import.meta.url.endsWith(".ts") ? "./worker.ts" : "./worker.mjs", import.meta.url),
);
const TIMEOUT = 5 * 60_000;

/** One extension's backend, running in its own process so that it cannot take Sowuu down with it. */
export class ExtensionProcess {
  readonly #child: ChildProcess;
  readonly #peer: Peer;
  readonly #abort = new AbortController();
  readonly exited: Promise<void>;

  constructor(host: HostApi) {
    this.#child = fork(FILE, [], {
      serialization: "advanced",
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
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
        const reason = new Error("The extension's process stopped");
        this.#abort.abort(reason);
        this.#peer.close(reason);
        resolve();
      };
      this.#child.once("exit", onExit).once("error", onExit);
    });
  }

  start(init: WorkerInit): Promise<Contributions> {
    return this.call("start", init, { timeout: 30_000 });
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

  async stop(): Promise<void> {
    if (this.#child.connected) this.#child.disconnect();
    const timer = setTimeout(() => this.#child.kill("SIGKILL"), 3000);
    await this.exited;
    clearTimeout(timer);
  }
}
