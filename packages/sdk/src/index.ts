/** The public contract between Sowuu and its extensions. Official extensions use nothing else. */

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
export type Values = Record<string, Json>;

/** Describes one input. The host validates against it and renders forms from it. */
export interface Field {
  type: "string" | "text" | "number" | "boolean" | "enum" | "list" | "resource";
  label?: string;
  description?: string;
  required?: boolean;
  default?: Json;
  /** Allowed values when `type` is `enum` or `list`. */
  options?: readonly string[];
  /**
   * The type of the content when `type` is `resource`, such as `todo`. The value is its address. In the
   * app, people choose it by its title, or make a new one if the type has `create`. On the command line,
   * people and agents give the path of its directory.
   */
  of?: string;
}
export type Fields = Record<string, Field>;

/**
 * One setting of an extension, or one parameter of a source. The user changes it in the settings of the
 * app, or with `sowuu ext set` and `sowuu auto set`.
 */
export interface Setting extends Field {
  /**
   * For a value that is right on one device only, such as the path of a program.
   *
   * Such a setting of an extension stays on its device. Such a parameter of a source has a value for each
   * device that collects. The user sees all of them with the names of the devices, and can change them
   * anywhere.
   */
  perDevice?: boolean;
  /**
   * For a parameter that changes when or how a source works, but not what it offers, such as the time of a
   * check. After a change, the source goes on from its `cursor`. Otherwise it starts without one.
   */
  keepsCursor?: boolean;
  /** The app never asks for it, because a script, an `offer` of `Unavailable` or the command line sets it. */
  hidden?: boolean;
}

/** Reads the extension's own settings. */
export interface SettingsReader {
  /**
   * The value that the user chose, or else the default. `name` has to be in `settings` of the manifest.
   * After a change, the extension is loaded again.
   */
  get(name: string): Promise<Json | undefined>;
}

export type FileContent = string | Uint8Array;

/** What an extension writes: metadata and text for `index.md`, plus any other files. */
export interface ResourceContent {
  title: string;
  /** Extra frontmatter fields. */
  meta?: Values;
  /** Markdown body of `index.md`. */
  body: string;
  /**
   * Files relative to the resource directory, for example `files/prices.csv`. Search finds the text in them, except
   * in `original/`, which is for raw data from the source.
   */
  files?: Record<string, FileContent>;
}

/** A passage that the user wrote or dictated. */
export interface Said {
  /** Word for word as it is in `body`. */
  text: string;
  /** When, as an ISO date with a time. */
  at?: string;
  /** The source cannot tell whether the user or a program wrote it. Without this, it was the user. */
  by?: "unknown";
}

/** What Sowuu has of an item. */
export interface StoredContent extends Pick<Resource, "title" | "meta" | "body" | "files"> {
  said?: Said[];
}

/** What `fetch` of a source returns. */
export interface SourceContent extends ResourceContent {
  /**
   * What the user wrote themselves, in the order of `body`. `sowuu search` shows it with what it is about. Leave out
   * what they only quote, what other people wrote, and what a program wrote in their name.
   */
  said?: Said[];
  /**
   * Files that are not in `files` stay as they were stored. For a source that deletes parts of an item
   * after a while.
   */
  keepsFiles?: boolean;
}

export interface Resource {
  /** Its address, percent-encoded once per segment. Pass this on in links and fields. */
  uri: string;
  /** Literal NFC path between the space and ID, as used in a list prefix. */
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
  /**
   * Its directory on this device, as an absolute path. People and agents name it by that, so print it as it is.
   * It has `/` on Windows too, because some shells there drop each `\`.
   */
  dir: string;
  files: { path: string; size: number }[];
}

export type ResourceSummary = Pick<
  Resource,
  "uri" | "dir" | "type" | "title" | "revision" | "updated" | "conflicted" | "gone" | "meta"
>;

/** What to compare with the present. */
export interface ChangesRequest {
  /**
   * The `mark` of an earlier answer, or a day such as `2027-01-31`, which counts from its beginning. Without it, the
   * answer begins with yesterday. `now` gives an empty answer with a mark to begin with.
   *
   * A mark counts only on the device that gave it, because each device receives changes in an order of its own, and
   * only for the same `prefix` or a part of it. Anything else throws an error that says so.
   */
  since?: string;
  /** A type such as `todo`, or an address and all below it. The address of one resource shows all of its changes. */
  prefix?: string;
}

/**
 * What is different on this device since then. It compares two states, so a resource that changed twenty times is
 * there once.
 */
export interface ResourceChanges {
  /**
   * What last changed here comes first. Without a `prefix`, these are the resources that people and agents write. What
   * sources and processors brought in is then only counted in `collected`, because it can be thousands.
   */
  changes: ResourceChange[];
  /**
   * What a source with `authored` wrote for the user, the latest first. Absent if there is nothing, and with a
   * `prefix`, because `changes` has it then.
   */
  authored?: AuthoredChange[];
  /** What other sources and processors brought in, if there was no `prefix`. */
  collected: CollectedChanges[];
  /**
   * What did not fit in this answer, counted by where it lies. Empty if `changes` has everything. Pass each `request` to
   * `changes` to see it one by one.
   */
  rest: UnlistedChanges[];
  /** How many resources changed meanwhile and are now as they were, or came and went. */
  same: number;
  /**
   * Keep it, and pass it as `since` the next time. Without a `prefix`, that answer begins after everything that this
   * one lists or counts, so read `rest` first if you need it. With a `prefix`, it goes on exactly where this answer
   * ends, also when there is a `rest`. All parts of an answer describe the moment of the first one. What changed while
   * you read is in the next answer after the last part.
   */
  mark: string;
  /** To read this same answer from the start, pass this as `since`. Add a `prefix` for details. */
  since: string;
  /**
   * Milliseconds. Only when the answer begins before this device noted when changes arrive. Until then it goes by the
   * time at which they were made, so a change that arrived late can be missing.
   */
  notedFrom?: number;
}

/** `back`: it had been deleted. */
export type ChangeKind = "new" | "changed" | "deleted" | "back";

export interface ResourceChange extends Omit<ResourceSummary, "meta" | "updated"> {
  change: ChangeKind;
  /** Milliseconds. When it last changed on this device, which can be later than when somebody wrote it. */
  time: number;
  /**
   * Milliseconds. When the newest version was written, on the clock of the device that wrote it. After that device was
   * offline, this is long before `time`. Never later than `time`, and absent if the version is not here any more.
   */
  written?: number;
  /** Who changed it since then, as far as this device knows. */
  by: ChangeAuthor[];
  /** For content that an extension brought in: the extension, and its source if it has one. */
  origin?: { extension: string; source?: string };
  /** The revision from before, if there was one and it is still on this device. */
  before?: string;
  /**
   * The files that differ. Absent if a version is missing, as often happens with content from a source.
   * An answer about many resources also leaves them out for
   * such content and for what was deleted, and then `shortened` is true.
   */
  files?: FileChange[];
  /** How many more files differ. */
  moreFiles?: number;
  /** Something is left out here. An answer about this resource alone has it, and a new file can be read itself. */
  shortened?: boolean;
}

/** A text that exists nowhere else, so nobody has seen it before they see it here. */
export interface AuthoredChange extends ResourceChange {
  /** Its first sentence. Empty if there is no text. */
  begins: string;
  /** The title of the source. */
  sourceTitle: string;
}

export interface ChangeAuthor {
  /** For example `claude-code` or `desktop`. Null if only the device is known, as for a file that was edited directly. */
  actor: string | null;
  /** The name of the device, or null if this one does not know it. */
  device: string | null;
}

export interface FileChange {
  /** Relative to the directory of the resource. */
  path: string;
  change: Exclude<ChangeKind, "back">;
  /** For a new file: the name that the same content had before. */
  from?: string;
  /** Bytes now, or before it was deleted. */
  size: number;
  /**
   * How many lines were added and removed, without blank ones, and without the title of a new resource. Where a
   * long text is different in very many places, a whole part counts as replaced. Absent if it is not compared, see
   * `reason`.
   */
  added?: number;
  removed?: number;
  /**
   * The places of a text that differ. They can have fewer lines than `added` and `removed` say. Of a file in
   * `conflicts`, they show what the other side wrote.
   */
  places?: TextChange[];
  /** Why there are no lines: it is not text, a version of it is not on this device, or it is too large to compare. */
  reason?: "binary" | "missing" | "large";
}

/** One place in a text. */
export interface TextChange {
  /** The number of the first line there, in the present text. It begins with 1. */
  line: number;
  removed: string[];
  added: string[];
}

export interface ChangeCounts {
  new: number;
  changed: number;
  deleted: number;
  back: number;
  /** How many of all these have two versions, because two devices changed them differently. */
  conflicted: number;
}

/** Changed resources that an answer does not list. */
export interface UnlistedChanges extends ChangeCounts {
  /** The folder that has all of them, such as `personal/note`, whether or not an extension knows it. */
  place: string;
  /** Lists them one by one, as they were at the moment of this answer. What `changes` has from there can be among them. */
  request: { prefix: string; since: string };
}

/** What changed of one type that one source brings in, or the processors of one extension. */
export interface CollectedChanges extends ChangeCounts {
  origin: { extension: string; source?: string };
  /** Who did it, for example `desktop` for what a person deleted in the app. Absent if it is not known, or nobody did. */
  actor?: string;
  /** The type, which is also the `prefix` that lists them one by one. */
  type: string;
  /** Some of the titles, the latest first. */
  titles: string[];
}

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
  /**
   * Items that are now part of others. The version of those has to change with that. Sowuu deletes what
   * it stored for the parts, as soon as it has the others.
   */
  absorbed?: { id: string; into: string }[];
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
  /** What the user can choose for each subscription. */
  params?: Record<string, Setting>;
  /**
   * What a subscription does, for the list of sources. Each single-line sentence (up to 200 characters) names
   * shared parameters in braces, such as `"Checks {shop} every day at {at}"`, and the first one shows of which
   * all parameters have a value. For parameters whose values alone do not say enough, for example that something
   * starts by itself.
   */
  summary?: readonly string[];
  /** It starts the user's agent, which costs something. The app says so. */
  startsAgent?: boolean;
  /** If only an agent can set it up: what the user says to it, in one sentence. The app offers that instead of a form. */
  setup?: string;
  /** Seconds between checks. */
  interval: number;
  /** `own`: the user's own activity. `followed`: other people's content the user follows. */
  relation: "own" | "followed";
  /**
   * It writes something for the user that exists nowhere else, such as a weekly summary, a warning or a draft. Allowed
   * only with `relation: "own"`. The app then shows it right after what waits for the user, and `sowuu changes` lists it.
   * Leave it out for what somebody else wrote, such as mail, and for what the user can see elsewhere.
   */
  authored?: boolean;
  /**
   * A run looks at only some of its items, so its success says nothing about the others. Sowuu then names the source of
   * an item without a time, and the item has to say itself how old it is.
   */
  selective?: boolean;
  /** Resource path prefix written by this source. It must be inside the manifest's `owns`. */
  writes: string;
  /** Each subscription writes under `<writes>/<subscription id>/`. */
  perSubscription?: boolean;
  /**
   * For data that every device has for itself, such as log files. All devices collect their own, also
   * those that join later, unless the user leaves one out. The IDs must contain `ctx.device.slug`, and a
   * device without such data returns no items. Sowuu notes in the field `device` where a resource comes
   * from, and the app shows the name of that device.
   */
  perDevice?: boolean;
  /** `manual` is set when somebody asks for this check now. A source that starts an agent then does so before its time. */
  changes(call: SourceCall & { cursor: Json | undefined; manual?: boolean }): Promise<Changes>;
  /** Called only when the stored version differs. Return `null` to skip the item. */
  fetch(
    call: SourceCall & {
      id: string;
      version: string;
      stored: StoredContent | null;
      /** The user deleted it, for example with `sowuu clear`, and has not asked for it back. The source still offers it. */
      cleared: boolean;
    },
  ): Promise<SourceContent | null>;
  /** Optional wake-up signal. It carries no data, so a missed event costs only latency. */
  watch?(call: SourceCall & { notify: () => void }): void | Promise<void>;
  /** What only this device holds for a source beyond its parameters, such as a right that the person gave here. */
  local?: {
    /** One line for each thing, in plain words: the program with its full path and for which addresses, or the file. Empty: nothing. */
    describe(call: SourceCall): Promise<string[]>;
    /** Takes all of it back. The next check asks again. Also called when the source is removed. */
    forget(call: SourceCall): Promise<void>;
  };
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
  /**
   * The `revision` that was on the screen when somebody clicked. For an action that is only right for exactly what
   * the person saw, such as their consent, refuse if it is not the one of `resource`. A script has none.
   */
  seen?: string;
}

/** A change of one resource and its rules. A button in the app and a script can share it. */
export interface Action {
  input?: Fields;
  /** Possible only while the frontmatter has one of these values, for example `{ status: ["open"] }`. */
  when?: Record<string, readonly Json[]>;
  /** The server decides between devices that act at the same time, as when claiming a task. */
  exclusive?: boolean;
  /** Can run again when somebody was faster, so it must do nothing but compute the change. */
  run(call: ActionCall): ActionResult | Promise<ActionResult>;
}

/** An action that the app offers as a button. */
export interface ActionDefinition extends Action {
  title: string;
  description?: string;
}

/** How a new resource begins. A form in the app and a script can share it. */
export interface Creation {
  input?: Fields;
  run(call: { input: Values; actor: string }): ResourceContent | Promise<ResourceContent>;
}

/**
 * The date of a resource that matters more than its last change, such as when a task is due, a concert begins, or
 * an answer is of no use any more.
 */
export interface TypeDate {
  /**
   * The frontmatter field. It has a day such as `2027-01-31`, or a time such as `2027-01-31T18:00`. Both are meant where
   * the user is, on every device. A time that belongs to a place names its zone: `2027-01-31T18:00+01:00`.
   */
  field: string;
  /**
   * For what still has to be done after that date: while the frontmatter has one of these values, for example
   * `{ status: ["open"] }`, a date that has passed is shown as overdue. With other values, the date does not count
   * any more. As in `when` of an action, a field that is not set rules nothing out. Without `overdue`, a date just
   * passes, as that of a concert does.
   */
  overdue?: Record<string, readonly Json[]>;
  /**
   * Without `overdue`: which ones the date still matters for. All others are closed and come last in lists, for example
   * an answered question whose last day is still ahead. As in `overview`, an unset field does not match.
   */
  open?: OverviewCondition;
}

export type OverviewCondition =
  | Record<string, readonly Json[]>
  | readonly Record<string, readonly Json[]>[];

/** A source of the same extension that carries on with some resources of a type by itself. */
export interface SourceOfWork {
  id: string;
  /** As in `overview`, an unset field does not match unless `null` is listed. */
  when: OverviewCondition;
  /** Field with the slug of the device where the source has to run. Defaults to this device. */
  device?: string;
}

export interface TypeDefinition {
  /** Resource path prefix, for example `todo`. Resources live at `<prefix>/<random id>`. */
  id: string;
  title: string;
  /** Name for many of them, for example "Tasks". */
  plural?: string;
  description?: string;
  /** Lists show this date and are in its order: what comes next is first. Omit it for the last change. */
  date?: TypeDate;
  /**
   * Fields by which users narrow down a long list, for example `["date", "directory"]`. `date`
   * offers a period, and all others the values that occur.
   */
  filters?: string[];
  /**
   * The field that says what a resource belongs to, such as a project. The app can then show these
   * instead of one long list. `plural` names them, for example "Projects".
   */
  groupBy?: { field: string; plural: string };
  /**
   * Which of its resources the person has to see, such as a request that waits for an answer: those whose
   * frontmatter has one of these values, for example `{ status: ["open"] }`, or a list of such conditions
   * where any one matches. Unlike in `when` of an action, a field that is not set is no match, unless the
   * list has `null`: `{ answer: [null] }` are those without an answer. They are the first thing on the
   * Overview of the app, with their text and their actions, and in `sowuu status`.
   *
   * The earliest declared date comes first. Past dates still matching the type's overdue condition
   * stay on the Overview. The rest are shown as missed. Without a declared date there is no end.
   */
  overview?: OverviewCondition;
  /**
   * Resources on the Overview that are already being handled and need nothing from the person, such
   * as `{ when: { status: ["doing"] }, until: "workingUntil" }`. They stay visible on the Overview
   * without counting as waiting. As in `overview`, an unset field does not match unless `null` is
   * listed. When `until` names a frontmatter timestamp, they wait again once that moment passes.
   *
   * `source` is for what one of this extension's sources takes up by itself, such as an answer. That
   * counts as in progress only while this source, with its defaults, is able to run on the device
   * concerned. If it is off, paused, failing, or its device is away, the resource waits for an
   * agent or the extension. It counts as waiting for the person again after a day, or at its date.
   */
  inProgress?: {
    when: OverviewCondition;
    until?: string;
    source?: SourceOfWork;
  };
  /** Omit when users cannot create this type directly. */
  create?: Creation;
  actions?: Record<string, ActionDefinition>;
}

/** `path` is a resource path inside the manifest's `owns`. */
export type ProcessorOutput =
  | (ResourceContent & { path: string; deleted?: false })
  | { path: string; deleted: true };

export interface ChangedResource extends Omit<ResourceSummary, "dir"> {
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

/** `"text"` when read directly from the file; `"recognised"` when recognised from a picture, recording, or drawing. */
export type ExtractionMethod = "text" | "recognised";

/** One page or sheet of text read from a file. */
export interface ExtractedPage {
  /** From 1. A file without pages is one. */
  page: number;
  /** Shown instead of the number, for example the name of a sheet. */
  label?: string;
  method: ExtractionMethod;
  text: string;
}

/** What an extractor returns for one file. */
export type ExtractionResult =
  | { status: "ok"; pages: ExtractedPage[]; truncated?: boolean }
  | { status: "empty" }
  | { status: "unavailable"; reason: string }
  | { status: "password-protected" | "unreadable" | "too-large"; reason?: string };

export interface ExtractorCall {
  /** A copy for this call. Its name has the right end and nothing else of the real one. */
  path: string;
  /** File name with extension, for example `Scan_20261104_001.pdf`. */
  name: string;
  /** File size in bytes. */
  size: number;
  signal: AbortSignal;
}

export interface ExtractorDefinition {
  id: string;
  title: string;
  /** Lowercase file extensions with a leading dot, for example `[".pdf"]`. */
  extensions: readonly string[];
  /** How this device can read matching files. Empty when this device lacks the required tool. */
  methods?: readonly ExtractionMethod[];
  /** Bumped when reading improves, so Sowuu refreshes cached results automatically. */
  version?: string;
  extract(call: ExtractorCall): Promise<ExtractionResult>;
}

/** What all parts of an extension can use. */
export interface Context {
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
  resources: {
    /** Includes items that are gone at their source (`gone: true`). */
    list(prefix: string): Promise<ResourceSummary[]>;
    read(uri: string): Promise<Resource | null>;
    search(query: string, options?: { limit?: number }): Promise<ResourceSummary[]>;
    /** What is different on this device since an earlier answer or a day. Whoever asks keeps the `mark`. */
    changes(request?: ChangesRequest): Promise<ResourceChanges>;
  };
  /**
   * Read them while something runs, such as `changes` or an action, and not to decide what to register.
   * That is noted once, when the extension is installed.
   */
  settings: SettingsReader;
}

/** For the part that every device runs. */
export interface TypesContext extends Context {
  type(definition: TypeDefinition): void;
}

/** Sowuu chooses the time and the contents. The extension delivers the title and text. */
export interface NotifierDefinition extends Pick<SourceDefinition, "id" | "title"> {
  /** The same destination on every device. Sowuu adds `shows`. */
  params?: Fields;
  /** Who else can read messages, named in the first one before the person confirms. */
  readers(params: Values): string;
  /** Throw if the service did not take it. */
  send(call: SourceCall & { title: string; text: string }): void | Promise<void>;
}

/**
 * For the part that depends on a device. It runs only where the user chose, but what it registers is
 * noted once, when the extension is installed. So register the same on every device.
 */
export interface CollectorContext extends Context {
  /** A directory shared by this extension's collector and scripts on this device. It never syncs. */
  localDir(): Promise<string>;
  /**
   * A name for a directory of this device that means the same on all of them: the owner and name of its repository, such as
   * `acme/shop`, or the path from the home directory, such as `~/garden`. Put it in a field, and `sowuu search <folder>`
   * finds the resource. Pass the address of the repository if you know it. The directory can be gone.
   */
  folderName(directory: string, repository?: string | null): string;
  /** Credentials stay on this device and are never synced. */
  secrets: { get(name: string): Promise<string | undefined> };
  source(definition: SourceDefinition): void;
  notifier(definition: NotifierDefinition): void;
  processor(definition: ProcessorDefinition): void;
  extractor(definition: ExtractorDefinition): void;
  /**
   * An action that needs something of the device, such as a login to send an answer. It runs on the device
   * where someone starts it. `type` is one that the other part defines. It cannot be `exclusive`,
   * because Sowuu could not take back what it did outside.
   */
  action(type: string, name: string, definition: Omit<ActionDefinition, "exclusive">): void;
}

/**
 * A failed check that only an agent can repair, with its next step. It does not count as waiting
 * for the person: agents see it in `sowuu status` and routines, and after two days without a good
 * check the Overview tells the person what is old. Use only public, trusted text in the hint.
 */
export class SourceError extends Error {
  override name = "SourceError";
  readonly hint: string;
  constructor(message: string, hint: string) {
    super(message);
    this.hint = hint;
  }
}

/**
 * Throw it in a collector when this device cannot do something, although another one might: nobody is
 * logged in here, or a program is missing. The message says what the user can do about it.
 *
 * Sowuu does not treat it as a failure. It shows the message on all devices and tries again at the usual
 * interval. A source can add a next step for agents, as in `SourceError`.
 *
 * With `offer`, a source names parameters with which it could go on. The app shows them beside the present ones, and
 * the user approves them with one click. Nothing changes before that.
 */
export class Unavailable extends Error {
  override name = "Unavailable";
  readonly hint?: string;
  readonly offer?: Values;
  constructor(message?: string, hint?: string, offer?: Values) {
    super(message);
    this.hint = hint;
    this.offer = offer;
  }
}

export type TypesSetup = (ctx: TypesContext) => void | Promise<void>;
export type CollectorSetup = (ctx: CollectorContext) => void | Promise<void>;

/**
 * What can be done with content that is already there. It runs on every device, so it cannot import
 * modules of Node.js.
 */
export function defineTypes(setup: TypesSetup): TypesSetup {
  return setup;
}

/** Gets content into Sowuu, with whatever the device offers: files, programs, logins. */
export function defineCollector(setup: CollectorSetup): CollectorSetup {
  return setup;
}

// The same declarations also serve viewers, which have no Node.js types.
declare const process: { execPath: string; env: { SOWUU_CLI?: string; ComSpec?: string } };

/** In a collector or a script, use `spawn(...sowuuCommand(args))` to run this copy without a shell. */
export function sowuuCommand(args: readonly string[]): [string, string[]] {
  const cli = process.env.SOWUU_CLI;
  if (!cli) throw new Error("Start this program through Sowuu");
  return [process.execPath, [cli, ...args]];
}

/**
 * What makes `cmd.exe` start a `.cmd` or `.bat` script on Windows without parsing argument text or
 * expanding `%VAR%`. Pass `windowsVerbatimArguments: true` and merge `env` into `process.env`.
 */
export function windowsShell(
  path: string,
  args: readonly string[],
): { command: string; args: string[]; env: Record<string, string> } {
  // Extensions get the source of this function, so it uses nothing from outside it.
  if ([path, ...args].some((arg) => /["\r\n\0]/.test(arg)))
    throw new Error("A quotation mark or a line break cannot be passed to a .cmd file on Windows.");
  // A backslash at the end would take the quotation mark after it along.
  const values = [path, ...args.map((arg) => arg.replace(/\\+$/, "$&$&"))];
  const env = Object.fromEntries(values.map((value, i) => [`SOWUU_PART_${i}`, value]));
  const line = values.map((value, i) => (value ? `"%SOWUU_PART_${i}%"` : '""')).join(" ");
  return {
    command: process.env.ComSpec ?? "cmd.exe",
    args: ["/d", "/v:off", "/s", "/c", `"${line}"`],
    env,
  };
}

/**
 * The same text for all ways to write one link into the web, so that a page is found again. Null for anything else.
 * It is no address to open. Sowuu compares links with it too.
 */
export function linkKey(link: string): string | null {
  // Extensions get the source of this function, so it uses nothing from outside it.
  const tracking = /^(?:utm_\w+|fbclid|gclid|msclkid|mc_[ce]id|igshid|spm)$/i;
  const decoded = (text: string): string => {
    try {
      return decodeURIComponent(text).normalize();
    } catch {
      return text;
    }
  };
  // Encoded delimiters (`%2F`, `%26`, …) must not turn into real ones.
  const keeping = (text: string, reserved: RegExp): string =>
    decoded(text).replace(reserved, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  if (!/^https?:\/\//i.test(link) || !URL.canParse(link)) return null;
  const { host, pathname, search, hash } = new URL(link);
  const fields: string[] = [];
  for (const field of search.slice(1).split("&")) {
    const eq = field.indexOf("=");
    const name = keeping(eq < 0 ? field : field.slice(0, eq), /[&=#%]/g);
    const value = eq < 0 ? null : keeping(field.slice(eq + 1), /[&=#%]/g);
    if (!name || tracking.test(name) || (name === "from" && value?.startsWith("from_"))) continue;
    fields.push(value === null ? name : `${name}=${value}`);
  }
  const query = fields.length ? `?${fields.join("&")}` : "";
  // Some apps have all their pages behind `#/` or `#!`.
  const page = /^#(?:!|\/)/.test(hash) ? decoded(hash) : "";
  const path = pathname
    .split("/")
    .map((segment) => keeping(segment, /[/?#%]/g))
    .join("/")
    .replace(/\/+$/, "");
  return host.replace(/^www\./, "") + path + query + page;
}

/** An instant on the local clock with milliseconds and offset, such as `2027-01-02T03:45:12.345+08:00`. */
export function localIso(time: number | Date = Date.now()): string {
  // Extensions get the source of this function, so it uses nothing from outside it.
  const d = time instanceof Date ? time : new Date(time);
  const two = (n: number) => String(n).padStart(2, "0");
  const ms = String(d.getMilliseconds()).padStart(3, "0");
  const offset = -d.getTimezoneOffset();
  const sign = offset < 0 ? "-" : "+";
  const abs = Math.abs(offset);
  return `${String(d.getFullYear()).padStart(4, "0")}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}.${ms}${sign}${two(Math.floor(abs / 60))}:${two(abs % 60)}`;
}

/**
 * Turns a short context path such as `note/plan` or `personal/note/plan` into its path below the
 * context directory (`personal/note/plan`). Null for explicit paths (`/...`, `./...`, `~/...`,
 * `C:\...`), addresses with a scheme, bare names without `/`, or paths containing `..`.
 */
export function shortPath(text: string): string | null {
  // Extensions get the source of this function, so it uses nothing from outside it.
  const trimmed = text.trim();
  if (/^[\\/]|^(?:~|\.\.?|[a-z]:)(?:[\\/]|$)/i.test(trimmed)) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return null;
  const normalized = trimmed.replaceAll("\\", "/").normalize().replace(/\/+$/, "");
  if (!normalized.includes("/")) return null;
  if (normalized.split("/").some((part) => !part || part === "." || part === "..")) return null;
  return normalized === "personal" || normalized.startsWith("personal/")
    ? normalized
    : `personal/${normalized}`;
}

/** The `sowuu` field in an extension's `package.json`. */
export interface ExtensionManifest {
  title: string;
  description?: string;
  /** Version of this contract the extension was written for. */
  api: 1;
  /** File with `defineCollector`. It runs only on the devices that the user chooses. */
  collector?: string;
  /** File with `defineTypes`. It runs on every device. */
  types?: string;
  /** File with `defineUi`. Its pages open on every device. */
  ui?: string;
  /**
   * Directory with a `SKILL.md` that tells agents how to work with this content, and with scripts for
   * them. Sowuu copies it into the context directory of every device.
   */
  skill?: string;
  /**
   * Resource path prefixes of this extension. No other extension writes there. People and agents only
   * create resources there when one of its types has `create`.
   */
  owns: string[];
  /** A JSON file per language, such as `{ "zh": "zh.json" }`. Its keys are the English texts. */
  translations?: Record<string, string>;
  permissions?: { network?: string[]; secrets?: string[]; files?: string[] };
  /** What the user can set for the whole extension. A source has `params` for each subscription. */
  settings?: Record<string, Setting>;
}
