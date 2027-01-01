import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { realpathSync } from "node:fs";
import { constants, setPriority, tmpdir } from "node:os";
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
/** Tells a worker to refuse the network to its own code. */
export const NO_NETWORK = "SOWUU_NO_NETWORK";

/** For files from strangers, and whether somebody waits for the text. */
export type Isolation = "background" | "now";

/** No network, and nothing written but temporary files, also by programs that the worker starts. */
const profile = () => `(version 1)(allow default)(deny network*)(deny file-write*)
(allow file-write* (subpath "/private/var/folders") (subpath ${JSON.stringify(realpathSync(tmpdir()))}) (literal "/dev/null"))`;
/** The heap of V8 does not count buffers, and a small PDF can unpack to gigabytes of them. */
const MEMORY = 1500;

let shields: string[] | undefined;
/** Programs of macOS that run another one with limits, as far as they work here. A sandbox allows no second one. */
function macShields(): string[] {
  const limited = ["/usr/sbin/taskpolicy", "-m", String(MEMORY)];
  const works = ([program, ...args]: string[]) => {
    try {
      execFileSync(program!, [...args, "/usr/bin/true"], { stdio: "ignore", timeout: 10_000 });
      return true;
    } catch {
      return false;
    }
  };
  const all = [["/usr/bin/sandbox-exec", "-p", profile(), ...limited], limited];
  return (shields ??= process.platform === "darwin" ? (all.find(works) ?? []) : []);
}

/** Runs the code of one extension, apart from Sowuu so that it cannot take it down. */
export class ExtensionProcess {
  readonly #child: ChildProcess;
  readonly #peer: Peer;
  readonly #abort = new AbortController();
  readonly #automatic: boolean;
  #stopping?: Promise<void>;
  readonly exited: Promise<void>;

  /** With the ID of this device for runs that are stopped together with the programs they started. */
  constructor(host: HostApi, device?: string, isolation?: Isolation) {
    const automatic = device !== undefined;
    this.#automatic = automatic;
    const args = automatic ? [automaticFlag(device)] : [];
    const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: "1", [BACKGROUND]: "1" };
    if (isolation) env[NO_NETWORK] = "1";
    const node = ["--no-warnings", ...(isolation ? ["--max-old-space-size=256"] : []), FILE];
    const [program, ...before] = [...(isolation ? macShields() : []), process.execPath];
    // The last of the shields is `taskpolicy`. With `-b` instead, a busy computer would take minutes to start it.
    if (isolation === "background" && before.length) before.splice(-1, 0, "-c", "utility");
    this.#child = spawn(program!, [...before, ...node, ...args], {
      detached: automatic && process.platform !== "win32",
      serialization: "advanced",
      env,
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    if (isolation === "background" && this.#child.pid) {
      try {
        setPriority(this.#child.pid, constants.priority.PRIORITY_LOW);
      } catch {
        // It has ended already.
      }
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
