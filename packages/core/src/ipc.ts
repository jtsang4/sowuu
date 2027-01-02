import * as fs from "node:fs";
import type * as http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Core } from "./core.ts";
import { NOT_RESPONDING, NOT_RUNNING, OutOfReach } from "./messages.ts";

// `import * as http from "node:http"` runs the ESM facade getters, which load undici on startup.
const nodeHttp = () => process.getBuiltinModule("node:http");
const sha256 = (data: string) => process.getBuiltinModule("node:crypto").hash("sha256", data);

/**
 * How the command line and the desktop app reach the core of this device: HTTP over a Unix
 * socket, or a named pipe on Windows. Only the same user can open it, so there is no token.
 */
export function socketPath(home: string): string {
  if (process.platform === "win32") return `\\\\.\\pipe\\sowuu-${sha256(home).slice(0, 16)}`;
  const path = join(home, "daemon.sock");
  // The system limits these paths to about 100 bytes.
  if (Buffer.byteLength(path) < 100) return path;
  // Everyone can write to the directory for temporary files, so the socket gets one of its own.
  const name = `sowuu-${process.getuid?.()}-${sha256(home).slice(0, 16)}`;
  return join(tmpdir(), name, "sock");
}

/** Whether another user could have made or could open the directory of the socket. */
function isPrivate(dir: string): boolean {
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!stat) return false;
  return stat.isDirectory() && stat.uid === process.getuid?.() && (stat.mode & 0o077) === 0;
}

/** The socket to connect to. There is none if its directory is missing or another user made it. */
function trustedSocket(home: string): string | undefined {
  const path = socketPath(home);
  const isSafe = process.platform === "win32" || dirname(path) === home || isPrivate(dirname(path));
  return isSafe ? path : undefined;
}

/**
 * What each RPC method needs before running:
 * - "none": answers immediately (live UI reads, status, file/sync ops, pausing or removing).
 * - "complete": waits for extensions only when `{ complete: true }` is passed.
 * - "extensions": waits for extensions to finish starting, or fails honestly after the limit.
 * - predicate: waits for extensions only when the given call needs them (e.g. editing source params).
 * A script waits in the core, and only for its own extension: another one may run it while it starts.
 */
type Wait = "none" | "complete" | "extensions" | ((params: unknown) => boolean);

const editsSubscription = (params: unknown): boolean => {
  if (!params || typeof params !== "object") return false;
  const p = params as Record<string, unknown>;
  return Boolean(p.params || p.deviceParams || p.interval !== undefined || p.devices);
};

/** Methods of the core that other processes may call, with whether they wait for extensions to start. */
const METHODS = {
  status: "none",
  here: "none",
  pause: "none",
  resume: "none",
  dismissNotice: "none",
  list: "none",
  groups: "none",
  overview: "complete",
  seen: "none",
  notifyHere: "none",
  setNotifyHere: "none",
  notifyFailed: "none",
  notifications: "none",
  notify: "extensions",
  tryNotifier: "extensions",
  confirmNotifier: "extensions",
  search: "none",
  about: "none",
  unsearched: "none",
  changes: "none",
  read: "none",
  outdated: "none",
  sourceOf: "none",
  locate: "none",
  history: "none",
  readFile: "none",
  compare: "none",
  readRevision: "none",
  readConflict: "none",
  restore: "none",
  restoreFile: "none",
  undo: "none",
  previewUndo: "none",
  write: "none",
  remove: "none",
  deleted: "none",
  deletedAddresses: "none",
  removeAll: "none",
  addresses: "none",
  countOf: "none",
  filters: "none",
  undelete: "none",
  collected: "none",
  clear: "none",
  resolve: "none",
  fetch: "none",
  scan: "none",
  createIndex: "extensions",
  storage: "none",
  restoreMissing: "none",
  configure: "none",
  serverSpaces: "none",
  connect: "none",
  join: "none",
  sync: "none",
  invite: "none",
  renewRecoveryCode: "none",
  devices: "none",
  revoke: "none",
  disconnect: "none",
  listExtensions: "complete",
  inspectExtension: "extensions",
  cancelExtension: "none",
  installExtension: "none",
  findExtensionUpdate: "extensions",
  enableExtension: "none",
  removeExtension: "none",
  reloadExtension: "none",
  checkExtension: "extensions",
  skills: "none",
  readableFiles: "none",
  openScript: "none",
  answerScript: "none",
  processOn: "none",
  extensionUi: "extensions",
  configureExtension: "extensions",
  setSecret: "none",
  listSecrets: "none",
  sources: "complete",
  listSubscriptions: "complete",
  subscribe: "extensions",
  updateSubscription: editsSubscription,
  unsubscribe: "none",
  sourceLocal: "extensions",
  forgetSourceLocal: "extensions",
  runSubscription: "extensions",
  types: "complete",
  knownTypes: "none",
  dates: "none",
  act: "extensions",
  agents: "none",
  previewAgents: "none",
  addAgents: "none",
  removeAgents: "none",
  acceptNote: "none",
  undoNote: "none",
  working: "none",
} as const satisfies Partial<Record<keyof Core, Wait>>;

type Method = keyof typeof METHODS;
type Remote<F> = F extends (...args: infer A) => infer R
  ? (...args: A) => Promise<Awaited<R>>
  : never;
type CompleteRemote<F> = F extends (...args: infer A) => infer R
  ? A extends []
    ? (params?: { complete?: boolean }) => Promise<Awaited<R>>
    : (...args: A) => Promise<Awaited<R>>
  : never;
/** The core, called from another process. */
export type Client = {
  [M in Method]: (typeof METHODS)[M] extends "complete" ? CompleteRemote<Core[M]> : Remote<Core[M]>;
};

const isMethod = (name: string): name is Method => Object.hasOwn(METHODS, name);

export type CoreEvent =
  | { type: "change"; uris: string[] }
  | { type: "status" }
  | { type: "progress"; space: string; received: number; total?: number };

export async function serve(
  core: Core,
  onShutdown: () => void,
  prepare?: () => Promise<void>,
): Promise<http.Server> {
  const path = socketPath(core.home);
  let ready = Promise.resolve();
  let isPreparing = false;
  const server = nodeHttp().createServer((request, response) => {
    // The profile would wait for this answer, and this process for the profile.
    const isInProfile = isPreparing && request.headers[IN_PROFILE] !== undefined;
    void (isInProfile ? Promise.reject(new Error("Sowuu is still reading this profile")) : ready)
      .then(() => handle(core, request, response, onShutdown))
      .catch((error: unknown) => {
        if (!response.headersSent) response.writeHead(500, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: (error as Error).message }));
      });
  });
  // The core holds the lock on its home, so a socket that is still there is left over.
  if (process.platform !== "win32") {
    const dir = dirname(path);
    if (dir !== core.home) {
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { mode: 0o700 });
      if (!isPrivate(dir)) throw new Error(`Another user has access to ${dir}. Remove it first.`);
    }
    fs.rmSync(path, { force: true });
  }
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, resolve);
  });
  if (process.platform !== "win32") fs.chmodSync(path, 0o600);
  // Accept connections during startup, so another command knows there is already a daemon.
  if (prepare) {
    isPreparing = true;
    ready = prepare();
    await ready;
    isPreparing = false;
  }
  return server;
}

async function handle(
  core: Core,
  request: http.IncomingMessage,
  response: http.ServerResponse,
  onShutdown: () => void,
): Promise<void> {
  const name = (request.url ?? "/").slice(1);
  if (name === "events") {
    response.writeHead(200, { "content-type": "application/x-ndjson" });
    const send = (event: CoreEvent) => response.write(`${JSON.stringify(event)}\n`);
    const onChange = (uris: string[]) => send({ type: "change", uris });
    const onStatus = () => send({ type: "status" });
    const onProgress = (progress: { space: string; received: number; total?: number }) =>
      send({ type: "progress", ...progress });
    core.events.on("change", onChange).on("status", onStatus).on("progress", onProgress);
    request.on("close", () =>
      core.events.off("change", onChange).off("status", onStatus).off("progress", onProgress),
    );
    send({ type: "status" });
    return;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  let result: unknown = null;
  if (name === "shutdown") setImmediate(onShutdown);
  else if (isMethod(name)) {
    const text = Buffer.concat(chunks).toString();
    const params = text ? (JSON.parse(text) as unknown) : undefined;
    const wait: Wait = METHODS[name];
    if (wait === "extensions" || (typeof wait === "function" && wait(params))) {
      await core.extensions?.waitReady();
    } else if (wait === "complete" && (params as { complete?: boolean } | undefined)?.complete) {
      if (name === "overview") await core.extensions?.started();
      else await core.extensions?.waitReady();
    }
    result = await (core[name] as (params: unknown) => unknown).call(core, params);
  } else throw new Error(`Unknown method: ${name}. Restart Sowuu after an update.`);
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify(result ?? null));
}

/** Says that the login shell which the background process is waiting for started the command. */
const IN_PROFILE = "x-sowuu-in-profile";

/** Nobody listens, or the process is just exiting. */
const GONE = new Set(["ENOENT", "ECONNREFUSED", "ECONNRESET", "EPIPE"]);

/** The system does not let this process connect, as in the sandbox of an agent. */
export const DENIED = new Set(["EPERM", "EACCES", "EROFS"]);

export class NotRunningError extends Error {
  constructor() {
    super(NOT_RUNNING);
  }
}

/** Pages of extensions run in the window of the app, and credentials are not for them. */
export function isForApp(name: string): boolean {
  return isMethod(name) && name !== "answerScript";
}

export function call(home: string, method: string, params?: unknown): Promise<unknown> {
  const path = trustedSocket(home);
  if (!path) return Promise.reject(new NotRunningError());
  const headers = process.env.SOWUU_READING_PROFILE ? { [IN_PROFILE]: "1" } : {};
  return new Promise((resolve, rejectWith) => {
    const reject = (error: NodeJS.ErrnoException) =>
      rejectWith(
        GONE.has(error.code ?? "")
          ? new NotRunningError()
          : DENIED.has(error.code ?? "")
            ? new OutOfReach()
            : error,
      );
    const request = nodeHttp().request(
      { socketPath: path, path: `/${method}`, method: "POST", headers, agent: false },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("error", reject);
        response.on("end", () => {
          const body = JSON.parse(Buffer.concat(chunks).toString()) as { error?: string };
          if (response.statusCode === 200) resolve(body);
          else reject(new Error(body.error));
        });
      },
    );
    request.on("error", reject);
    // A process can hold the socket without answering. Allow for the login shell during startup.
    if (method === "status") {
      request.setTimeout(15_000, () => request.destroy(new Error(NOT_RESPONDING)));
    }
    request.end(params === undefined ? "" : JSON.stringify(params));
  });
}

export function createClient(home: string): Client {
  const client: Record<string, unknown> = {};
  for (const method of Object.keys(METHODS)) {
    client[method] = (params?: unknown) => call(home, method, params);
  }
  return client as unknown as Client;
}

/** Calls back for every event until the connection closes, or at once if there is nobody to reach. */
export function subscribe(
  home: string,
  onEvent: (event: CoreEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const path = trustedSocket(home);
  if (!path || signal?.aborted) return Promise.resolve();
  const options = { socketPath: path, path: "/events", agent: false };
  return new Promise((resolve) => {
    const request = nodeHttp().request(options, (response) => {
      let buffer = "";
      response.setEncoding("utf8");
      response.on("data", (text: string) => {
        const lines = (buffer + text).split("\n");
        buffer = lines.pop() as string;
        for (const line of lines) onEvent(JSON.parse(line) as CoreEvent);
      });
      response.on("close", resolve);
    });
    const stop = () => {
      request.destroy();
      resolve();
    };
    signal?.addEventListener("abort", stop, { once: true });
    request.on("error", () => resolve());
    request.on("close", () => signal?.removeEventListener("abort", stop));
    request.end();
  });
}

/** Whether a process with this ID still exists on this machine. */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
