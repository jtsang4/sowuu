import { subscribe } from "node:diagnostics_channel";
import * as fs from "node:fs";
import dgram from "node:dgram";
import dns from "node:dns";
import net from "node:net";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inspect } from "node:util";
import type {
  ActionDefinition,
  ChangesRequest,
  CollectorContext,
  CollectorSetup,
  ExtractionResult,
  ExtractorDefinition,
  NotifierDefinition,
  ProcessorDefinition,
  Setting,
  SourceDefinition,
  TypeDefinition,
  TypesContext,
  TypesSetup,
} from "@sowuu/sdk";
import { sharedNameOf } from "../folder.ts";
import { safeFileName, safeId } from "../names.ts";
import { NO_NETWORK } from "./process.ts";
import { Peer } from "./protocol.ts";
import { automaticFlag, endPrograms, processGroups } from "./programs.ts";
import type { Contributions, HostApi, Message, Observed, PartInit, WorkerApi } from "./protocol.ts";

/** Entry point of the process that runs one extension. Each part is loaded when it is needed. */

if (process.env[NO_NETWORK] === "1") {
  const denied = () => {
    throw new Error("An extractor has no network");
  };
  globalThis.fetch = denied as typeof fetch;
  net.Socket.prototype.connect = denied as never;
  dgram.createSocket = denied as never;
  dns.lookup = denied as never;
  dns.promises.lookup = denied as never;
  try {
    // When a file needs more memory than there is, Linux ends this process and not one of the user's programs.
    if (process.platform === "linux") fs.writeFileSync("/proc/self/oom_score_adj", "1000");
  } catch {
    // Some containers do not allow it.
  }
}

const sources = new Map<string, SourceDefinition>();
const notifiers = new Map<string, NotifierDefinition>();
const types = new Map<string, TypeDefinition>();
const processors = new Map<string, ProcessorDefinition>();
const extractors = new Map<string, ExtractorDefinition>();
/** Characters that Sowuu takes from one file. */
const MAX_TEXT = 500_000;
const MAX_PAGES = 1000;
/** Every notifier has it. What it excludes never reaches `send`. */
const SHOWS: Setting = {
  type: "enum",
  label: "What a message shows",
  options: ["title", "all", "nothing"],
  default: "title",
};
/** Actions of the collector, by type and name. */
const deviceActions = new Map<string, Map<string, ActionDefinition>>();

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
  load,
  describe,
  changes: ({ source, params, cursor, manual }, signal) =>
    find(sources, source).changes({ params, cursor, manual, signal }),
  fetch: ({ source, params, id, version, stored, cleared }, signal) =>
    find(sources, source).fetch({ params, id, version, stored, cleared, signal }),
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
  async describeLocal({ source, params }, signal) {
    const lines = (await find(sources, source).local?.describe({ params, signal })) ?? [];
    return lines.map((line) => String(line).trim()).filter(Boolean);
  },
  async forgetLocal({ source, params }, signal) {
    await find(sources, source).local?.forget({ params, signal });
  },
  readers: ({ notifier, params }) => find(notifiers, notifier).readers(params),
  send: ({ notifier, params, message }, signal) =>
    find(notifiers, notifier).send({ ...message, params, signal }),
  async create({ type, input, actor }) {
    const { create } = find(types, type);
    if (!create) throw new Error(`"${type}" cannot be created directly`);
    const content = await create.run({ input, actor });
    acted.add(`${type} create`);
    return content;
  },
  async act({ type, action, ...call }) {
    const definition = deviceActions.get(type)?.get(action) ?? find(types, type).actions?.[action];
    if (!definition) throw new Error(`"${type}" has no action "${action}"`);
    const result = await definition.run(call);
    acted.add(`${type} ${action}`);
    return result;
  },
  process: ({ processor, changed }, signal) => find(processors, processor).run({ changed, signal }),
  extract: async ({ extractor, ...file }, signal) =>
    shortened(await find(extractors, extractor).extract({ ...file, signal })),
  zone: (name) => void (process.env.TZ = name),
  observed: (): Observed => ({ hosts: [...hosts], secrets: [...secrets], actions: [...acted] }),
  stopping: () => new Promise<void>((resolve) => setImmediate(resolve)),
};

/** Source maps are embedded in every bundle, so errors and crashes name the author's file and line. */
const inTrial = process.env.SOWUU_DEV === "1";
process.setSourceMapsEnabled(true);

const realExit = process.exit.bind(process);
const ownDir = import.meta.dirname.replaceAll("\\", "/");
const isInternalFrame = (line: string): boolean =>
  line.replaceAll("\\", "/").includes(ownDir) ||
  /\(?node:(internal|events|timers|diagnostics_channel)/.test(line);

/** Without the frames of Sowuu and Node.js, which tell the author nothing. */
function trace(error: unknown): string {
  return inspect(error)
    .split("\n")
    .filter((line) => !isInternalFrame(line))
    .join("\n");
}

/** First source `file:line` outside Sowuu and Node internals, if any. */
function where(error: unknown): string | null {
  if (!(error instanceof Error) || !error.stack) return null;
  for (const line of error.stack.split("\n").slice(1)) {
    if (isInternalFrame(line)) continue;
    const match = /(?:\(|\bat\s+)((?:file:\/\/\/|[A-Za-z]:\\|\/)[^():\s]+):(\d+)(?::\d+)?\)?$/.exec(
      line.trim(),
    );
    if (!match) continue;
    const raw = match[1]!;
    const file = raw.startsWith("file://") ? fileURLToPath(raw) : raw;
    return `${file}:${match[2]!}`;
  }
  return null;
}

function withLocation(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  const loc = where(error);
  if (!loc || error.message.includes(loc)) return error;
  try {
    error.message = `${error.message} (${loc})`;
  } catch {
    // Frozen error object; fall back to original.
  }
  return error;
}

function writeStderrSync(text: string): void {
  try {
    fs.writeSync(2, `${text.trimEnd()}\n`);
  } catch {
    // stderr may already be closed.
  }
}

/** Record where an extension ended the worker itself before terminating. */
const wrappedExit = ((code?: string | number | null) => {
  const numeric = typeof code === "number" ? code : code ? Number(code) : 0;
  const marker = new Error(`Extension called process.exit(${numeric})`);
  Error.captureStackTrace(marker, wrappedExit);
  writeStderrSync(trace(marker));
  return realExit(numeric);
}) as typeof process.exit;
process.exit = wrappedExit;

const peer = new Peer(
  (message) => {
    if (process.connected) process.send?.(message);
  },
  async (method, params, signal) => {
    try {
      return await handlers[method as keyof Handlers](params as never, signal);
    } catch (error) {
      // Whoever asked sees the message. Only what the author did not mean to throw needs a trace.
      const isAction = method === "act" || method === "create";
      const isRefusal =
        error instanceof Error &&
        (error.name === "Unavailable" || (isAction && error.constructor === Error));
      if (!signal.aborted && !isRefusal) {
        console.error(`${method} failed: ${trace(error)}`);
        const isSourceError = error instanceof Error && error.name === "SourceError";
        const wantsLocation =
          !isSourceError &&
          (method === "load" ||
            method === "describe" ||
            inTrial ||
            (error instanceof Error && error.constructor !== Error));
        if (wantsLocation) throw withLocation(error);
      }
      throw error;
    }
  },
);

function host<M extends keyof HostApi>(method: M, params: Parameters<HostApi[M]>[0]) {
  return peer.call(method, params) as Promise<ReturnType<HostApi[M]>>;
}

async function load({ part, bundle, device }: PartInit): Promise<void> {
  const common = {
    device,
    log: (message: string) => void host("log", String(message)),
    safeId,
    safeFileName,
    resources: {
      list: (prefix: string) => host("list", prefix),
      read: (uri: string) => host("read", uri),
      search: (query: string, options: { limit?: number } = {}) =>
        host("search", { query, ...options }),
      changes: (request: ChangesRequest = {}) => host("changesSince", request),
    },
    settings: { get: (name: string) => host("setting", name) },
  };
  const module = (await import(pathToFileURL(bundle).href)) as { default?: unknown };
  if (typeof module.default !== "function") {
    const name = part === "types" ? "defineTypes" : "defineCollector";
    throw new Error(`The file for \`${part}\` must export ${name}(…) as its default export`);
  }
  if (part === "types") {
    const context: TypesContext = {
      ...common,
      type: (definition) => void types.set(definition.id, definition),
    };
    return (module.default as TypesSetup)(context);
  }
  const context: CollectorContext = {
    localDir: () => host("localDir", undefined),
    folderName: sharedNameOf,
    ...common,
    secrets: {
      get(name) {
        secrets.add(name);
        return host("secret", name);
      },
    },
    source: (definition) => void sources.set(definition.id, definition),
    notifier: (definition) => void notifiers.set(definition.id, definition),
    processor: (definition) => void processors.set(definition.id, definition),
    extractor: (definition) => void extractors.set(definition.id, definition),
    action(type, name, definition) {
      const others = deviceActions.get(type) ?? new Map<string, ActionDefinition>();
      deviceActions.set(type, others.set(name, definition));
    },
  };
  return (module.default as CollectorSetup)(context);
}

/** In this process, so that a file which unpacks to very much text costs the background process nothing. */
function shortened(result: ExtractionResult): ExtractionResult {
  if (result?.status !== "ok" || !Array.isArray(result.pages)) return result;
  let left = MAX_TEXT;
  const pages = result.pages.slice(0, MAX_PAGES).flatMap((page) => {
    const text = page.text.slice(0, left);
    left -= text.length;
    return text.trim() ? [{ ...page, text }] : [];
  });
  const before = result.pages.reduce((sum, { text }) => sum + text.length, 0);
  const truncated = result.truncated || before > MAX_TEXT || result.pages.length > MAX_PAGES;
  if (!pages.length && !truncated) return { status: "empty" };
  return { status: "ok", pages, ...(truncated && { truncated }) };
}

function describe(): Contributions {
  const homeless = [...deviceActions.keys()].find((type) => !types.has(type));
  if (homeless) throw new Error(`An action is for "${homeless}", but \`types\` does not define it`);
  const actionsOf = ({ id, actions }: TypeDefinition) => {
    const ofDevice = [...(deviceActions.get(id) ?? [])];
    return {
      ...actions,
      ...Object.fromEntries(
        ofDevice.map(([name, a]) => [name, { ...a, byCollector: true, exclusive: false }]),
      ),
    };
  };
  const all = {
    sources: [
      ...[...sources.values()].map(({ local, ...s }) => ({
        ...s,
        watches: s.watch !== undefined,
        ...(local && { hasLocal: true }),
      })),
      ...[...notifiers.values()].map(({ params, ...n }) => ({
        ...n,
        params: { ...params, shows: SHOWS },
        interval: 60,
        relation: "own",
        writes: "",
        watches: false,
        notifies: true,
      })),
    ],
    types: [...types.values()].map((t) => ({
      ...t,
      create: t.create ? { input: t.create.input ?? {} } : null,
      actions: actionsOf(t),
    })),
    processors: [...processors.values()],
    extractors: [...extractors.values()].map((e) => ({
      ...e,
      methods: e.methods ?? ["text"],
    })),
  };
  // Only data can cross to the other process, so the functions are left out.
  return JSON.parse(JSON.stringify(all)) as Contributions;
}

process.on("message", (message) => void peer.receive(message as Message));
process.on("disconnect", () => {
  // The daemon can die without asking the extension to stop.
  if (process.argv.at(-1)?.startsWith(automaticFlag(""))) endPrograms(processGroups(process.pid));
  realExit(0);
});
process.on("uncaughtException", (error) => {
  writeStderrSync(`Uncaught error: ${trace(error)}`);
  realExit(1);
});
process.on("unhandledRejection", (error) => {
  console.error(`Unhandled error: ${trace(error)}`);
});
