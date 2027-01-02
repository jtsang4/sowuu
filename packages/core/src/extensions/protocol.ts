import { SourceError, Unavailable } from "@sowuu/sdk";
import type {
  ActionDefinition,
  ActionResult,
  ChangedResource,
  Changes,
  ChangesRequest,
  ExtractionMethod,
  ExtractionResult,
  ExtractorDefinition,
  Fields,
  Json,
  ProcessorDefinition,
  ProcessorOutput,
  Resource,
  ResourceChanges,
  ResourceContent,
  SourceContent,
  StoredContent,
  ResourceSummary,
  SourceDefinition,
  TypeDefinition,
  Values,
} from "@sowuu/sdk";

import type { Notification } from "../notifications.ts";
import type { Part } from "./build.ts";

/** What an extension registered, without its functions. */
export interface SourceInfo extends Omit<
  SourceDefinition,
  "changes" | "fetch" | "watch" | "local"
> {
  watches: boolean;
  /** This source holds device-local permissions or data that can be inspected and forgotten. */
  hasLocal?: boolean;
  /** It brings nothing in. Sowuu gives it messages instead. */
  notifies?: boolean;
}
export interface ActionInfo extends Omit<ActionDefinition, "run"> {
  /** The collector does it, so it needs what that needs of a device. */
  byCollector?: boolean;
}
export interface TypeInfo extends Omit<TypeDefinition, "create" | "actions"> {
  create: { input: Fields } | null;
  actions: Record<string, ActionInfo>;
}
export type ProcessorInfo = Omit<ProcessorDefinition, "run">;
export interface ExtractorInfo extends Omit<ExtractorDefinition, "extract" | "methods"> {
  methods: readonly ExtractionMethod[];
}

export interface Contributions {
  sources: SourceInfo[];
  types: TypeInfo[];
  processors: ProcessorInfo[];
  extractors: ExtractorInfo[];
}

export interface PartInit {
  part: Part;
  bundle: string;
  device: { id: string; name: string; slug: string };
}

/** Calls from Sowuu to the extension's process. */
export interface WorkerApi {
  load(init: PartInit): void;
  /** What the loaded parts registered. */
  describe(call: null): Contributions;
  changes(call: {
    source: string;
    params: Values;
    cursor: Json | undefined;
    manual?: boolean;
  }): Changes;
  fetch(call: {
    source: string;
    params: Values;
    id: string;
    version: string;
    stored: StoredContent | null;
    cleared: boolean;
  }): SourceContent | null;
  /** Runs until cancelled. */
  watch(call: { source: string; params: Values; token: string }): void;
  describeLocal(call: { source: string; params: Values }): string[];
  forgetLocal(call: { source: string; params: Values }): void;
  readers(call: { notifier: string; params: Values }): string;
  send(call: { notifier: string; params: Values; message: Notification }): void;
  create(call: { type: string; input: Values; actor: string }): ResourceContent;
  act(call: {
    type: string;
    action: string;
    resource: Resource;
    input: Values;
    actor: string;
    seen?: string;
  }): ActionResult;
  process(call: { processor: string; changed: ChangedResource[] }): ProcessorOutput[];
  extract(call: { extractor: string; path: string; name: string; size: number }): ExtractionResult;
  /** The time zone for everything from here on. */
  zone(name: string): void;
  /** What the extension has done since it started, for `sowuu dev check`. */
  observed(call: null): Observed;
  /** Acknowledges delivery of all preceding cancellations. */
  stopping(call: null): void;
}

export interface Observed {
  /** Hosts that it contacted. */
  hosts: string[];
  /** Secrets that it asked for. */
  secrets: string[];
  /** Actions that ran without an error, such as `todo claim`. */
  actions: string[];
}

/** Calls from the extension's process to Sowuu. */
export interface HostApi {
  log(message: string): void;
  notify(token: string): void;
  localDir(): string;
  secret(name: string): string | undefined;
  setting(name: string): Json | undefined;
  list(prefix: string): ResourceSummary[];
  read(uri: string): Resource | null;
  search(call: { query: string; limit?: number }): ResourceSummary[];
  changesSince(call: ChangesRequest): ResourceChanges;
}

export type Message =
  | { type: "call"; id: number; method: string; params: unknown }
  | { type: "result"; id: number; value: unknown }
  | {
      type: "error";
      id: number;
      message: string;
      unavailable?: boolean;
      hint?: string;
      offer?: Values;
    }
  | { type: "cancel"; id: number };

/** `fetch failed` says nothing. The reason is in the cause. */
export function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const { message, cause } = error;
  const reason = cause instanceof Error ? describeError(cause) : "";
  return reason && !message.includes(reason) ? `${message}: ${reason}` : message;
}

/** The same small call protocol in both directions, over Node's channel between processes. */
export class Peer {
  readonly #send: (message: Message) => void;
  readonly #handle: (method: string, params: unknown, signal: AbortSignal) => unknown;
  readonly #waiting = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void }
  >();
  readonly #running = new Map<number, AbortController>();
  #next = 0;

  constructor(
    send: (message: Message) => void,
    handle: (method: string, params: unknown, signal: AbortSignal) => unknown,
  ) {
    this.#send = send;
    this.#handle = handle;
  }

  call(method: string, params: unknown, signal?: AbortSignal): Promise<unknown> {
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        this.#waiting.delete(id);
        this.#send({ type: "cancel", id });
        reject(signal?.reason as Error);
      };
      if (signal?.aborted) return reject(signal.reason as Error);
      signal?.addEventListener("abort", onAbort, { once: true });
      const settle =
        <T>(done: (value: T) => void) =>
        (value: T) => {
          signal?.removeEventListener("abort", onAbort);
          done(value);
        };
      this.#waiting.set(id, { resolve: settle(resolve), reject: settle(reject) });
      this.#send({ type: "call", id, method, params });
    });
  }

  async receive(message: Message): Promise<void> {
    if (message.type === "cancel") {
      this.#running.get(message.id)?.abort();
    } else if (message.type === "call") {
      const { id, method, params } = message;
      const controller = new AbortController();
      this.#running.set(id, controller);
      try {
        const value = await this.#handle(method, params, controller.signal);
        if (!controller.signal.aborted) this.#send({ type: "result", id, value });
      } catch (error) {
        const text = describeError(error);
        // Each side has its own copy of the class.
        const { name, hint: said, offer } = (error ?? {}) as Partial<Unavailable>;
        const unavailable = name === "Unavailable";
        const hint =
          (unavailable || name === "SourceError") && typeof said === "string" ? said : undefined;
        if (!controller.signal.aborted)
          this.#send({
            type: "error",
            id,
            message: text,
            unavailable,
            hint,
            ...(unavailable && offer !== undefined && { offer }),
          });
      } finally {
        this.#running.delete(id);
      }
    } else {
      const waiting = this.#waiting.get(message.id);
      this.#waiting.delete(message.id);
      if (message.type === "result") waiting?.resolve(message.value);
      else {
        const { message: text, unavailable, hint, offer } = message;
        waiting?.reject(
          unavailable
            ? new Unavailable(text, hint, offer)
            : hint
              ? new SourceError(text, hint)
              : new Error(text),
        );
      }
    }
  }

  close(reason: Error): void {
    for (const { reject } of this.#waiting.values()) reject(reason);
    this.#waiting.clear();
    for (const controller of this.#running.values()) controller.abort();
  }
}
