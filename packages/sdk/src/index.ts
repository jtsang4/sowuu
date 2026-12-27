/** The public contract between Sowuu and its extensions. Official extensions use nothing else. */

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
export type Values = Record<string, Json>;

/** Describes one input. The host validates against it and renders forms from it. */
export interface Field {
  type: "string" | "text" | "number" | "boolean" | "enum" | "list";
  label?: string;
  description?: string;
  required?: boolean;
  default?: Json;
  /** Allowed values when `type` is `enum`. */
  options?: readonly string[];
}
export type Fields = Record<string, Field>;

export type FileContent = string | Uint8Array;

/** What an extension writes: metadata and text for `index.md`, plus any other files. */
export interface ResourceContent {
  title: string;
  /** Extra frontmatter fields. */
  meta?: Values;
  /** Markdown body of `index.md`. */
  body: string;
  /** Files relative to the resource directory, for example `original/response.json`. */
  files?: Record<string, FileContent>;
}

export interface Resource {
  uri: string;
  type: string;
  title: string;
  revision: string;
  /** Milliseconds. When the content happened, or else when it last changed. */
  updated: number;
  /** Two versions could not be merged and wait for a decision. */
  conflicted?: boolean;
  /** It no longer exists where it was pulled from. Sowuu keeps it. */
  gone?: boolean;
  meta: Values;
  body: string;
  /** Absolute directory of the resource on this device. */
  dir: string;
  files: { path: string; size: number }[];
}

export type ResourceSummary = Pick<
  Resource,
  "uri" | "type" | "title" | "revision" | "updated" | "conflicted" | "gone" | "meta"
>;

/** One upstream item. `version` changes whenever the item has to be fetched again. */
export interface UpstreamItem {
  /** Resource path below the extension's own prefix, for example `codex/laptop/019e41`. */
  id: string;
  version: string;
}

export interface Changes {
  items: UpstreamItem[];
  /** IDs that disappeared upstream. They are marked, not deleted. */
  deleted?: string[];
  /** Saved only after every item of this batch has been stored. */
  cursor?: Json;
  /** Ask to be called again immediately with the new cursor. */
  more?: boolean;
}

export interface SourceCall {
  params: Values;
  signal: AbortSignal;
}

export interface SourceDefinition {
  id: string;
  title: string;
  description?: string;
  params?: Fields;
  /** Seconds between checks. */
  interval: number;
  /** `own`: the user's own activity. `followed`: other people's content the user follows. */
  relation: "own" | "followed";
  /** Resource path prefix written by this source. It must be inside the manifest's `owns`. */
  writes: string;
  /**
   * Subscribe on every device automatically, for data that lives on each device. A device without such
   * data returns no items.
   */
  perDevice?: boolean;
  changes(call: SourceCall & { cursor: Json | undefined }): Promise<Changes>;
  /** Called only when the stored version differs. Return `null` to skip the item. */
  fetch(call: SourceCall & { id: string; version: string }): Promise<ResourceContent | null>;
  /** Optional wake-up signal. It carries no data, so a missed event costs only latency. */
  watch?(call: SourceCall & { notify: () => void }): void | Promise<void>;
}

export interface ActionResult {
  /** Frontmatter changes. `null` removes a field. */
  set?: Values;
  title?: string;
  body?: string;
  files?: Record<string, FileContent>;
  delete?: boolean;
  /** Returned to the caller. */
  message?: string;
}

export interface ActionCall {
  resource: Resource;
  input: Values;
  /** Who asked, for example `claude` or `desktop`. */
  actor: string;
}

export interface ActionDefinition {
  title: string;
  description?: string;
  input?: Fields;
  /** Possible only while the frontmatter has one of these values, for example `{ status: ["open"] }`. */
  when?: Record<string, readonly Json[]>;
  /** The server decides between devices that act at the same time, as when claiming a task. */
  exclusive?: boolean;
  run(call: ActionCall): ActionResult | Promise<ActionResult>;
}

export interface TypeDefinition {
  /** Resource path prefix, for example `todo`. Resources live at `<prefix>/<random id>`. */
  id: string;
  title: string;
  /** Name for many of them, for example "Tasks". */
  plural?: string;
  description?: string;
  /** Omit when users cannot create this type directly. */
  create?: {
    input: Fields;
    run(call: { input: Values; actor: string }): ResourceContent | Promise<ResourceContent>;
  };
  actions?: Record<string, ActionDefinition>;
}

/** `path` is a resource path inside the manifest's `owns`. */
export type ProcessorOutput =
  | (ResourceContent & { path: string; deleted?: false })
  | { path: string; deleted: true };

export interface ChangedResource extends ResourceSummary {
  deleted: boolean;
}

export interface ProcessorDefinition {
  id: string;
  title: string;
  /** Resource path prefixes whose changes trigger a run. */
  watches: readonly string[];
  /**
   * Seconds after which it runs again even if nothing changed, for results that depend on the time. Then
   * `changed` can be empty.
   */
  interval?: number;
  /**
   * Gets what changed since the last run that succeeded, up to 200 resources at a time. The first
   * runs get everything that is already there.
   */
  run(call: { changed: ChangedResource[]; signal: AbortSignal }): Promise<ProcessorOutput[]>;
}

export interface ExtensionContext {
  /** This device. `slug` is safe to use inside resource paths. */
  device: { id: string; name: string; slug: string };
  log(message: string): void;
  /**
   * Turns any text, such as an upstream ID or a URL, into an ID for a resource. The same text always
   * gives the same ID, and different texts give different ones.
   */
  safeId(text: string): string;
  /** Turns an upstream file name into one that every system accepts. */
  safeFileName(name: string): string;
  /** Credentials stay on this device and are never synced. */
  secrets: { get(name: string): Promise<string | undefined> };
  resources: {
    list(prefix: string): Promise<ResourceSummary[]>;
    read(uri: string): Promise<Resource | null>;
    search(query: string, options?: { limit?: number }): Promise<ResourceSummary[]>;
  };
  source(definition: SourceDefinition): void;
  type(definition: TypeDefinition): void;
  processor(definition: ProcessorDefinition): void;
}

/**
 * Throw it when this device cannot do something, although another one might: nobody is logged in here,
 * a program is missing, or it is the wrong system. The message says what the user can do about it.
 *
 * Sowuu does not treat it as a failure. It shows the message, tries again at the usual interval, and does
 * not let the user move a subscription to such a device.
 */
export class Unavailable extends Error {
  override name = "Unavailable";
}

export type BackendSetup = (ctx: ExtensionContext) => void | Promise<void>;

export function defineBackend(setup: BackendSetup): BackendSetup {
  return setup;
}

/** The `sowuu` field in an extension's `package.json`. */
export interface ExtensionManifest {
  title: string;
  description?: string;
  /** Version of this contract the extension was written for. */
  api: 1;
  backend?: string;
  ui?: string;
  /**
   * Resource path prefixes of this extension. No other extension writes there. People and agents only
   * create resources there when one of its types has `create`.
   */
  owns: string[];
  /** A JSON file per language, such as `{ "zh": "zh.json" }`. Its keys are the English texts. */
  translations?: Record<string, string>;
  permissions?: { network?: string[]; secrets?: string[]; files?: string[] };
}
