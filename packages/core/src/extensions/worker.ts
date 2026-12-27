import { subscribe } from "node:diagnostics_channel";
import { pathToFileURL } from "node:url";
import { inspect } from "node:util";
import type {
  BackendSetup,
  ExtensionContext,
  ProcessorDefinition,
  SourceDefinition,
  TypeDefinition,
} from "@sowuu/sdk";
import { safeFileName, safeId } from "../names.ts";
import { Peer } from "./protocol.ts";
import type {
  Contributions,
  HostApi,
  Message,
  Observed,
  WorkerApi,
  WorkerInit,
} from "./protocol.ts";

/** Entry point of the process that runs one extension's backend. */

const sources = new Map<string, SourceDefinition>();
const types = new Map<string, TypeDefinition>();
const processors = new Map<string, ProcessorDefinition>();

const hosts = new Set<string>();
const secrets = new Set<string>();
const acted = new Set<string>();
subscribe("undici:request:create", (message) => {
  const { origin } = (message as { request: { origin?: string | URL } }).request;
  if (origin) hosts.add(new URL(origin).hostname);
});
subscribe("http.client.request.created", (message) => {
  hosts.add((message as { request: { host: string } }).request.host);
});

type Handlers = {
  [M in keyof WorkerApi]: (
    params: Parameters<WorkerApi[M]>[0],
    signal: AbortSignal,
  ) => ReturnType<WorkerApi[M]> | Promise<ReturnType<WorkerApi[M]>>;
};

function find<T>(map: Map<string, T>, id: string): T {
  const found = map.get(id);
  if (!found) throw new Error(`The extension no longer provides "${id}"`);
  return found;
}

const handlers: Handlers = {
  start,
  changes: ({ source, params, cursor }, signal) =>
    find(sources, source).changes({ params, cursor, signal }),
  fetch: ({ source, params, id, version }, signal) =>
    find(sources, source).fetch({ params, id, version, signal }),
  async watch({ source, params, token }, signal) {
    await find(sources, source).watch?.({
      params,
      signal,
      notify: () => void host("notify", token),
    });
    if (!signal.aborted) {
      await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
    }
  },
  async create({ type, input, actor }) {
    const { create } = find(types, type);
    if (!create) throw new Error(`"${type}" cannot be created directly`);
    const content = await create.run({ input, actor });
    acted.add(`${type} create`);
    return content;
  },
  async act({ type, action, ...call }) {
    const definition = find(types, type).actions?.[action];
    if (!definition) throw new Error(`"${type}" has no action "${action}"`);
    const result = await definition.run(call);
    acted.add(`${type} ${action}`);
    return result;
  },
  process: ({ processor, changed }, signal) => find(processors, processor).run({ changed, signal }),
  observed: (): Observed => ({ hosts: [...hosts], secrets: [...secrets], actions: [...acted] }),
};

/** While its author works on it, the log shows where in the source an error came from. */
const inTrial = process.env.SOWUU_DEV === "1";
if (inTrial) process.setSourceMapsEnabled(true);

/** Without the frames of Sowuu and Node.js, which tell the author nothing. */
function trace(error: unknown): string {
  const own = import.meta.dirname.replaceAll("\\", "/");
  return inspect(error)
    .split("\n")
    .filter(
      (line) =>
        !line.replaceAll("\\", "/").includes(own) && !/ \(?node:(internal|events)/.test(line),
    )
    .join("\n");
}

const peer = new Peer(
  (message) => process.send?.(message),
  async (method, params, signal) => {
    try {
      return await handlers[method as keyof Handlers](params as never, signal);
    } catch (error) {
      // An action refuses with a plain error, and whoever ran it sees the message.
      const isRefusal =
        (method === "act" || method === "create") &&
        error instanceof Error &&
        (error.constructor === Error || error.name === "Unavailable");
      if (inTrial && !signal.aborted && !isRefusal)
        console.error(`${method} failed: ${trace(error)}`);
      throw error;
    }
  },
);

function host<M extends keyof HostApi>(method: M, params: Parameters<HostApi[M]>[0]) {
  return peer.call(method, params) as Promise<ReturnType<HostApi[M]>>;
}

async function start({ bundle, device }: WorkerInit): Promise<Contributions> {
  const context: ExtensionContext = {
    device,
    log: (message) => void host("log", String(message)),
    safeId,
    safeFileName,
    secrets: {
      get(name) {
        secrets.add(name);
        return host("secret", name);
      },
    },
    resources: {
      list: (prefix) => host("list", prefix),
      read: (uri) => host("read", uri),
      search: (query, options = {}) => host("search", { query, ...options }),
    },
    source: (definition) => void sources.set(definition.id, definition),
    type: (definition) => void types.set(definition.id, definition),
    processor: (definition) => void processors.set(definition.id, definition),
  };
  const module = (await import(pathToFileURL(bundle).href)) as { default?: BackendSetup };
  if (typeof module.default !== "function") {
    throw new Error("The backend must export defineBackend(…) as its default export");
  }
  await module.default(context);
  // Only data can cross to the other process.
  const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
  return plain({
    sources: [...sources.values()].map((s) => ({ ...s, watches: s.watch !== undefined })),
    types: [...types.values()].map((t) => ({
      ...t,
      create: t.create ? { input: t.create.input } : null,
      actions: t.actions ?? {},
    })),
    processors: [...processors.values()],
  });
}

process.on("message", (message) => void peer.receive(message as Message));
process.on("disconnect", () => process.exit(0));
process.on("unhandledRejection", (error) => {
  void host("log", `Unhandled error: ${error instanceof Error ? error.stack : String(error)}`);
});
