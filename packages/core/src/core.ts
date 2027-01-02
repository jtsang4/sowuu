import { about, withWrote } from "./about.ts";
import type { About, Thing, Wrote } from "./about.ts";
import { createHash, randomInt } from "node:crypto";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import { extname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  ActionResult,
  ChangesRequest,
  Resource,
  ResourceContent,
  SourceOfWork,
  Values,
} from "@sowuu/sdk";
import type { Outcome } from "@sowuu/sdk/script";
import type { Db } from "./db.ts";
import type { Config } from "./config.ts";
import { readConfig, Secrets, writeConfig } from "./config.ts";
import {
  changesSince,
  compareFile,
  markPosition,
  textOf,
  type FileDiff,
  type OverviewChanges,
} from "./changes.ts";
import { runUndo, type UndoRequest, type UndoResult } from "./undo.ts";
import type { DateValue } from "@sowuu/ui/dates";
import {
  dateAt,
  endOfTomorrow,
  inProgressUntil,
  matchesAmong,
  needsPerson,
  shownFrom,
  standingOf,
} from "./dates.ts";
import type { TypeDates } from "./dates.ts";
import { AgentNote } from "./agent-note.ts";
import type { AgentReport } from "./agent-note.ts";
import {
  isDiskFull,
  NOT_RUNNING,
  NotSetUpError,
  ONLY_MIRRORS,
  OutOfReach,
  PROBLEMS,
} from "./messages.ts";
import { byPath, changedFiles, type ChangedFile } from "./history.ts";
import type { Changes, FileChange, FileVersion, Version } from "./history.ts";
import { isWanted, wasDeletedAs } from "./model.ts";
import type { FileEntry, Revision } from "./model.ts";
import { sameJson } from "./document.ts";
import { mergeDocument } from "./merge.ts";
import {
  fold,
  addressKey,
  INDEX,
  linkPath,
  folderName,
  randomId,
  nameProblem,
  isPause,
  isResourcePath,
  isSpaceName,
  isSystemPath,
  isWithin,
  legacy,
  pathOf,
  spell,
  spellingOf,
  URI_PREFIX,
  uriOf,
  SKILLS,
} from "./names.ts";
import { Actions } from "./extensions/actions.ts";
import { methodOf } from "./search.ts";
import { filesOfSkill, pathBelow, SkillFiles } from "./extensions/skills.ts";
import type { Skill } from "./extensions/skills.ts";
import { Processors } from "./extensions/processors.ts";
import { Extractors } from "./extensions/extractors.ts";
import { checkExtension } from "./extensions/check.ts";
import type { ChangeRequest, Place } from "./extensions/perform.ts";
import { EACH, ExtensionManager, NOBODY } from "./extensions/manager.ts";
import { describeError } from "./extensions/protocol.ts";
import type { HostApi, TypeInfo } from "./extensions/protocol.ts";
import { hasFailed, Subscriptions } from "./extensions/subscriptions.ts";
import type { SubscriptionInfo } from "./extensions/subscriptions.ts";
import { barePath, COMPUTER, FRESH_ALERT, Notifications } from "./notifications.ts";
import type { Ending, NotificationRule } from "./notifications.ts";
import { DeviceReports, MINOR_NEWS } from "./reports.ts";
import { Pause } from "./pause.ts";
import type { PauseStatus } from "./pause.ts";
import type { DeviceReport, Looked, Trouble } from "./reports.ts";
import { copyName, filesOf, Store } from "./store.ts";
import type {
  CollectedItem,
  DiskPolicy,
  FieldValue,
  Filter,
  Notice,
  SearchResult,
} from "./store.ts";
import { summaryOf } from "./summary.ts";
import type { Summary } from "./summary.ts";
import { createSigningKeys, parseInvite, recoverySecret } from "./sync/crypto.ts";
import type { SigningKeys } from "./sync/crypto.ts";
import { SyncRunner } from "./sync/runner.ts";
import type { SpaceStatus } from "./sync/runner.ts";
import { Api } from "./sync/api.ts";
import { createSpace, joinSpace, membershipSchema, SpaceSync, syncStatus } from "./sync/space.ts";
import type { ConnectOptions, SpaceMembership } from "./sync/space.ts";
import { VERSION } from "./version.ts";
import { Watcher } from "./watcher.ts";
import { decodeFiles } from "./wire.ts";
import type { SentFiles } from "./wire.ts";
import { currentZone, newestFirst, setZone, zoneName } from "./zone.ts";
import type { Zone } from "./zone.ts";

export type { OverviewChanges };

export interface CoreEvents {
  /** Addresses of changed resources. */
  change: [uris: string[]];
  status: [];
  progress: [progress: { space: string; received: number; total?: number }];
}

export interface RevisionSummary extends Omit<Version, "seq">, Changes {
  deviceName: string | null;
  /** All of them, if somebody asked for that. */
  files?: { path: string; size: number }[];
  /** Comes with `files`. False when this device would have to download the content first. */
  available?: boolean;
  /** In the history of one file, what became of it. */
  file?: {
    name: string;
    change: FileVersion["change"];
    /** Its name before, or after, if it was moved away. */
    other?: string;
    size: number | null;
    /** Whether its content is on this device. */
    available: boolean;
  };
}

/** The same trouble on another device. */
export interface Elsewhere extends Trouble {
  device: string;
}

/** A device that the user can choose for something. */
export interface KnownDevice {
  id: string;
  /** Null until it has introduced itself. */
  name: string | null;
  /**
   * How addresses and the field `device` name it. It stays the same when the user changes the name. Null
   * until it has introduced itself with a Sowuu newer than 0.6.0, which also knows `perDevice` parameters.
   */
  slug: string | null;
  here: boolean;
  zone?: string | null;
}

/** A device that collects what a subscription is for. */
export interface Collector extends KnownDevice {
  /** Only until one of the others has succeeded. */
  leaving: boolean;
  /** The values that apply only there. */
  params: Values;
  /** The same for people, such as the title of a note instead of its address. */
  values: string[];
  /** What only the user can repair. */
  trouble: Trouble | null;
  /** Why it brings in nothing new at present. That includes `trouble`, and what may pass by itself. */
  stopped: Trouble | null;
  /**
   * The last contact of another device that is not running or has no connection now. A short absence makes no content
   * old, so it is not in `stopped`, but what only that device can do has to wait.
   */
  away: number | null;
}

/** A source from which nothing new arrives on any device, so that what it brought in can be old. */
export interface Outdated extends Trouble {
  /** Null when there is none any more. */
  subscription: string | null;
  title: string;
  /** What tells it apart from others with the same title. */
  values?: string[];
  /** Name of the device that says so, or null for this one and for what is the same on all. */
  device: string | null;
}

/** Where one resource came from, and what can be done about its source here. */
export interface ContentSource {
  extension: string;
  source: string;
  title: string;
  /** What tells it apart from others with the same title, such as the address of a feed. */
  values: string[];
  /** Null if it was removed, or if several are possible, as for content from Sowuu 0.9.1. */
  subscription: string | null;
  /** What stopped collection, including a pause that applies only here. */
  stopped: Outdated | null;
  /** Separate from a pause of this particular source. */
  automaticPause: PauseStatus | null;
  /** When this device saw last that it is current. Null if only another device can tell. */
  checked: number | null;
  /** When this version was stored. Without this and `checked`, only the item itself says how old it is. */
  collected: number | null;
  /** Name of the device that stored it, or null for this one and for one that is unknown. */
  collectedBy: string | null;
  running: boolean;
  /** Whether this device can check it now. */
  canCheck: boolean;
  /**
   * Where a pause takes effect. Only a device that sends no changes keeps it `here`, or can do nothing about
   * what others collect. It says nothing about how many devices are known, as a later one gets the pause too.
   */
  reach: "everywhere" | "here" | null;
}

/** Something that does not work and that only the user can repair. */
export interface Need extends Trouble {
  subject: "device" | "extension" | "subscription";
  id: string;
  title: string;
  /** What tells a source apart from others with the same title. */
  values?: string[];
  /** Name of the device where it does not work, or null for this one. */
  device: string | null;
}

/** Local files that could not be cleared on this device when removing a source. */
export interface LeftBehind {
  dir: string;
  reason?: "missing" | "off" | "failed";
  error?: string;
}

export interface ListedSubscription extends SubscriptionInfo {
  /** The values of `params` for people, such as the title of a note instead of its address. */
  values: string[];
  /** What it does, if its source says so. */
  summary: Summary | null;
  collectors: Collector[];
  /** Names of devices assigned to this subscription that are no longer present here. */
  goneDevices?: string[];
}
interface PossibleSource {
  subscription: ListedSubscription;
  /** Only those that collect the resource in question. */
  collectors: Collector[];
}

/** A resource that its type puts on the Overview. */
export interface OverviewItem extends Resource {
  kind: Revision["kind"];
  /** The date that its type names, if it matters now. Overdue means that it has passed and the thing still waits. */
  date: (DateValue & { isOverdue: boolean }) | null;
  /** The instructions for agents that say how to work with it, or null if there are none. */
  skill: string | null;
  /**
   * The last time Sowuu reminded the person (`way`: notifier title, or null for this computer).
   * `off`: muted. `now`: active "Tell me right away" rule path.
   */
  notified: NotifiedInfo | null;
  /** Somebody is at it or will be by itself, so it stays visible without counting as waiting. */
  inProgress?: boolean;
  left?: Left | null;
}

export interface NotifiedInfo {
  way: string | null;
  at: number;
  error: string | null;
  off: boolean;
  now?: string;
}

/** The person has done their part, and nobody has gone on from there. */
export interface Left {
  /** When it changed last. */
  since: number;
  /** Nobody did for a day, or until its end. Only then it counts as waiting again. */
  isLate: boolean;
  /** Title of the extension that has to go on, or null if any agent can, with the skill. */
  by: string | null;
  /** Why it does not go on by itself. Null if it could. */
  why: "off" | "paused" | "away" | "failed" | null;
  /** Name of the device where it has to go on, or null for this one. */
  device: string | null;
}

/** Something that is open and due soon or past its date, and not on the Overview as a card. */
export interface OverdueItem extends Pick<Resource, "uri" | "dir" | "type" | "title" | "revision"> {
  date: DateValue;
  /** The list that has it, where what is overdue comes first. */
  place: string;
  /** True when past its date; false when due today or tomorrow. */
  isOverdue?: boolean;
}

/** What `tryNotifier` takes, as for a source. `replace`: the one that it changes, whose other values it keeps. */
type NewNotifier = Pick<
  Parameters<Subscriptions["add"]>[0],
  "extension" | "source" | "params" | "devices"
> & { replace?: string };

/** What a list or a search looks for. */
export interface Matching {
  prefix?: string;
  query?: string;
  /** The first and the last day of a period, as local dates such as `2027-01-31`. One is enough. */
  from?: string;
  to?: string;
  /** Values of fields in the frontmatter. An empty one finds resources without the field. */
  where?: Record<string, string>;
}
export interface Filters {
  readOnly?: boolean;
  hasPeriod: boolean;
  fields: { field: string; values: FieldValue[] }[];
  /** What the resources belong to, the latest first. The value is empty for those that belong to nothing. */
  groups: { field: string; plural: string; values: FieldValue[] } | null;
}
/** What a type names for a period. All other names are fields. */
const PERIOD = "date";

export interface DeletedRequest {
  prefix?: string;
  /** Words in the title. */
  query?: string;
}

function filterOf({ from, to, ...rest }: Matching): Filter {
  if (!from && !to) return rest;
  const end = to ? startOf(to) : null;
  end?.setDate(end.getDate() + 1);
  return { ...rest, between: [from ? startOf(from).getTime() : 0, end?.getTime() ?? Infinity] };
}

/** Whether a device collects what is at this address. For data of each device, the address contains it. */
function collectsAt({ devices }: SubscriptionInfo, { slug }: Collector, path: string): boolean {
  return devices !== "all" || slug === null || path.split("/").includes(slug);
}

function startOf(day: string): Date {
  const date = new Date(`${day}T00:00`);
  // `Date` makes 2027-03-02 of 2027-02-30.
  if (!/^\d{4}-\d\d-\d\d$/.test(day) || date.getDate() !== Number(day.slice(-2))) {
    throw new Error(`Write a date like 2027-01-31, not "${day}"`);
  }
  return date;
}

/** The date that decides whether it still waits. What its type calls closed has none. */
function overviewDate({ date }: TypeInfo, meta: Values, now: number): OverviewItem["date"] {
  const standing = date && standingOf(meta, date, now);
  if (!standing || !("date" in standing)) return null;
  return { ...standing.date, isOverdue: standing.state === "overdue" };
}

/** What sources brought in, by prefix or by subscription. */
export type CollectedRequest = { prefix: string } | { subscription: string };

/** What would go if it was cleared, for the question before that. */
export interface Collected {
  count: number;
  bytes: number;
  /** How many of them no longer exist at their source, as far as it says so. Nothing brings them back. */
  gone: number;
  /** Who still collects it, so that it would return at once: each source, and the names of devices. */
  collectedBy: { title: string; values: string[]; devices: string[] }[];
  /** This device sends no changes, so the others keep it. */
  onlyHere: boolean;
}

/** What became of deleted resources that the user wanted back. */
export interface Undeleted {
  /** They are here again. */
  restored: number;
  /** They return when their source is collected, or from another device, if one of them still has them. */
  waiting: number;
  /** Their content is not on this device, and no source has it. */
  lost: number;
}

/** How much space everything takes, in bytes. */
export interface Storage {
  /** The files in the context directory. */
  files: number;
  /** The content of all versions that this device keeps. */
  history: number;
  /** The search index and what Sowuu knows about each resource. */
  database: number;
  /** Null without a connection, or if the server is too old to say it. */
  servers: { server: string; usage: { used: number; leaving: number } | null }[];
}

/** What the agents on one device know about the user. */
export interface KnowingDevice extends KnownDevice {
  /** The user agreed to it there. */
  on: boolean;
  /**
   * `older`: its agents have an earlier text, or not what the user decided, until it gets the change.
   * `unknown`: it has said nothing, for example because its Sowuu is too old.
   */
  state: "current" | "older" | "unknown";
  agents: ({ id: string } & AgentReport)[];
}
export interface KnowingAgents {
  page: ReturnType<AgentNote["describe"]>;
  /** The approved body of the page when active on this device, or null. */
  agreed: string | null;
  /** Also on devices that join later. */
  everywhere: boolean;
  /** This one first. */
  devices: KnowingDevice[];
}

export interface CoreOptions {
  /** Where agents have their own files. Tests must never use the real one. */
  userHome?: string;
  /** Where the extensions that come with Sowuu are. */
  builtinDir?: string;
  /** Another process has the store. This one answers from it, without changing anything. */
  reader?: { db: Db; known: Known; isEnded: boolean };
  /** Environment for npm and Git, if not that of this process. */
  env?: () => NodeJS.ProcessEnv;
  /** How long commands wait for extensions that are still starting. */
  startTimeout?: number;
}

/** What only the background process knows. It stores this for a process that cannot ask it. */
export type Known = ReturnType<Core["known"]>;
export const KNOWN = "known";

const READ_ONLY = "This content comes from an extension and is read-only. Write a note instead.";
/** How many of the files that a version changed `history` names. */
const NAMED = 20;
/** After so much, in characters or in ms, a comparison of a resource only names the other files. */
const MOST_COMPARED = 400_000;
const LONGEST_COMPARISON = 2000;
const SPACE_SECRET = "space:";
const SIGNING_SECRET = "signing";
const LONGEST_GOODBYE = 5000;
/** A device that runs asks the server every five minutes, so three of its visits are missing. */
const AWAY = 15 * 60_000;
/** What the person has answered is quiet for so long. Then somebody has to hear that nobody went on. */
const FRESH = 24 * 3600_000;

export { NotSetUpError } from "./messages.ts";

/** The path of something that people and agents may change. Settings have methods of their own. */
function contentPath(uri: string): string {
  const path = pathOf(uri);
  if (isSystemPath(path)) throw new Error("Extensions and settings cannot be changed as content.");
  return path;
}

/** What the process of a script can ask for. */
export interface ScriptApi extends Pick<
  HostApi,
  "localDir" | "secret" | "setting" | "list" | "read" | "search" | "changesSince"
> {
  create(call: {
    type: string;
    content: Omit<ResourceContent, "files"> & { files?: SentFiles };
    actor: string;
  }): Outcome;
  write(call: { uri: string; files: SentFiles; actor: string }): { uri: string; dir: string };
  latest: Place["latest"];
  change(
    call: Omit<ChangeRequest, "result"> & {
      result: Omit<ActionResult, "files"> & { files?: SentFiles };
    },
  ): ReturnType<Place["change"]>;
  reminds(call: { uri: string }): boolean;
}

/** One device's complete Sowuu, without any user interface. */
export class Core {
  readonly home: string;
  readonly store: Store;
  readonly secrets: Secrets;
  readonly extensions: ExtensionManager;
  readonly subscriptions: Subscriptions;
  readonly actions: Actions;
  readonly processors: Processors;
  readonly extractors: Extractors;
  loginShellFailed = false;
  readonly #skills: SkillFiles;
  readonly #reports: DeviceReports;
  readonly #pause: Pause;
  readonly #agentNote: AgentNote;
  readonly #notifications: Notifications;
  readonly events = new EventEmitter<CoreEvents>();
  readonly #lock: DatabaseSync | undefined;
  readonly #known: Known | undefined;
  /** The background process that this one answers for does not run any more. */
  readonly #isEnded: boolean;
  #recording: NodeJS.Timeout | undefined;
  #lastKnown?: string;
  readonly #watcher: Watcher;
  readonly #spaces = new Map<string, SyncRunner>();
  readonly #connecting = new Set<string>();
  #state: "starting" | "running" | "stopping" = "starting";
  #firstScan?: Promise<void>;
  #config: Config;
  #maintenance: NodeJS.Timeout | undefined;
  #telling: NodeJS.Timeout | undefined;
  #sending = false;
  #away = new Set<string>();
  #hadNewerFormat = false;
  #dates: TypeDates | undefined;
  /** Of this device itself. */
  #ownZone: string | undefined;
  #zone = "";
  #verifiedLooked?: { move: number; key: string; ok: boolean };
  #pendingLooked?: { upto: number; time: number };

  constructor(home: string, options: CoreOptions = {}) {
    const config = readConfig(home);
    if (!config) throw new NotSetUpError();
    this.home = home;
    this.#config = config;
    const known = options.reader?.known;
    this.#known = known;
    this.#isEnded = options.reader?.isEnded ?? false;
    if (!known) this.#lock = lockHome(home);
    this.secrets = new Secrets(home);
    this.store = new Store({
      root: config.root,
      home,
      device: config.device,
      policy: config.policy,
      reader: options.reader?.db,
      isReserved: (path) => this.#isReserved(path),
      skillFor: (path) => this.#skills.for(path),
      dateFor: (prefix) => dateAt(this.dates(), prefix),
    });
    this.#skills = new SkillFiles(this.store);
    this.extensions = new ExtensionManager({
      store: this.store,
      dir: join(home, "extensions"),
      host: (extension) => this.#hostFor(extension),
      onCollect: (running) => this.#agentNote.working(process.pid, running),
      onChange: () => {
        if (known) return;
        this.#skills.update(this.extensions.skills());
        this.#rememberDates();
        this.subscriptions.reconcile();
        this.processors.kick();
        this.extractors.kick();
        this.events.emit("status");
      },
      ...options,
      known: known?.extensions,
    });
    this.subscriptions = new Subscriptions(this.store, this.extensions, () =>
      this.events.emit("status"),
    );
    this.actions = new Actions(this.store, this.extensions, {
      catchUp: (path) => this.#catchUp(path),
      first: (path, write, isOffline) => this.#first(path, write, isOffline),
    });
    this.processors = new Processors(this.store, this.extensions);
    this.extractors = new Extractors(this.store, this.extensions);
    this.#pause = new Pause(
      this.store,
      this.subscriptions,
      this.processors,
      this.extractors,
      this.extensions,
      () => this.events.emit("status"),
    );
    this.#reports = new DeviceReports(
      this.store,
      () => this.#report(),
      () => [...this.#spaces.values()].some((runner) => runner.space.sends),
    );
    this.#agentNote = new AgentNote(this.store, () => this.events.emit("status"), options.userHome);
    this.#notifications = new Notifications(
      this.store,
      () => this.#endings(),
      () => [...this.#others().values()].flatMap(({ notified }) => (notified ? [notified] : [])),
      () => {
        this.#reports.touch(0);
        this.events.emit("status");
      },
    );
    this.events.on("status", () => this.#reports.touch());
    this.#watcher = new Watcher(this.store, () => this.#skills.restore());
    if (known) {
      void this.extensions.reconcile();
      return;
    }
    for (const event of ["status", "change"] as const) this.events.on(event, () => this.#record());
    this.store.events.on("change", (paths) => {
      const control = paths.some(isPause);
      if (control && this.#state !== "stopping") {
        this.#pause.update(this.#spaces.get("personal")?.status().state === "syncing");
        this.events.emit("status");
      }
      this.events.emit("change", paths.map(uriOf));
      this.subscriptions.offerAgain();
      if (paths.some((p) => this.extensions.ownsSetting(p))) void this.extensions.reconcile();
      else if (paths.some((p) => this.subscriptions.ownsSetting(p))) this.subscriptions.reconcile();
      this.processors.kick();
      this.extractors.kick();
      if (paths.some((p) => this.#reports.owns(p))) {
        this.#followZone();
        if (paths.some((p) => this.#reports.owns(p) && !p.endsWith(`/${this.store.device.id}`))) {
          this.events.emit("status");
        }
      }
      if (this.#agentNote.concerns(paths)) {
        this.#agentNote.look();
        this.events.emit("status");
      }
      if (!this.#hadNewerFormat && paths.some((p) => !isSystemPath(p) && !legacy(p))) {
        this.#hadNewerFormat = true;
        this.events.emit("status");
      }
      if (this.#state !== "running") return;
      // A new revision from an absent device can mean it returned between checks.
      const space = this.#spaces.get("personal")?.space;
      if (
        space &&
        this.#away.size &&
        paths.some((p) => this.#away.has(this.store.head(p)?.device ?? ""))
      ) {
        this.#away.clear();
        void this.#checkContacts(space);
      }
      for (const runner of this.#spaces.values()) {
        if (control && runner.space.membership.name === "personal") runner.kick(0);
        else if (runner.space.sends && this.store.unsent(runner.space.membership.name).length > 0) {
          runner.kick();
        }
      }
    });
    this.store.events.on("notice", () => this.events.emit("status"));
    this.store.events.on("problems", () => this.events.emit("status"));
    this.store.events.on("reset", (space) => {
      if (space !== "personal") return;
      this.#verifiedLooked = undefined;
      this.#pendingLooked = undefined;
      this.#reports.refresh();
    });
    // The daemon serves requests while the first scan is still running.
    for (const name of this.secrets.names(SPACE_SECRET)) {
      const secret = this.secrets.get(SPACE_SECRET + name) as string;
      this.#connect(membershipSchema.parse(JSON.parse(secret)));
    }
    if (this.#spaces.has("personal")) this.#pause.waitForSync();
    else this.#pause.update();
  }

  async start(): Promise<void> {
    if (this.#firstScan || this.#state === "stopping") return;
    this.#ownZone = this.#zone = currentZone();
    this.#followZone();
    void this.extensions.reconcile();
    this.#firstScan = this.#watcher.start();
    await this.#firstScan;
    if (this.#state !== "starting") return;
    this.#state = "running";
    this.#agentNote.start();
    this.extractors.kick();
    this.events.emit("status");
    for (const runner of this.#spaces.values()) runner.start();
    this.#maintenance = setInterval(() => this.#collect(), 10 * 60_000).unref();
    this.#telling = setInterval(() => void this.tell(), 60_000).unref();
  }

  #collect(): void {
    if (
      this.store.scanning ||
      this.subscriptions.busy ||
      this.processors.busy ||
      this.extractors.busy ||
      [...this.#spaces.values()].some((r) => r.busy)
    )
      return;
    try {
      const now = Date.now();
      const last = this.store.db.kv<number>("lastCollection") ?? 0;
      const isRecent = last <= now && now - last < 24 * 3600_000;
      // After something large was cleared, its space is wanted. What was not sent yet still needs it.
      const isSent = [...this.#spaces.values()].every((r) => r.space.status().unsent === 0);
      if (isRecent && !(this.store.shouldCompact && isSent)) return;
      this.store.collectGarbage();
      this.store.db.setKv("lastCollection", now);
    } catch (error) {
      console.error("Could not clean up local storage", error);
    }
  }

  async stop(): Promise<void> {
    clearTimeout(this.#recording);
    this.#state = "stopping";
    await this.#pause.settled();
    const watching = this.#watcher.stop();
    clearInterval(this.#maintenance);
    clearInterval(this.#telling);
    this.#reports.stop();
    await this.subscriptions.stop();
    const processing = this.processors.stop();
    const extracting = this.extractors.stop();
    await this.extensions.stop();
    await Promise.all([processing, extracting]);
    await watching;
    this.#agentNote.look();
    this.#agentNote.stop();
    await Promise.all([...this.#spaces.values()].map((runner) => runner.stop()));
    this.#recordNow();
    this.store.close();
    this.#lock?.close();
  }

  /** Places that only a source or a processor may fill: no type there can be created by people. */
  #isReserved(path: string): boolean {
    const bare = path.split("/").slice(1).join("/");
    return this.extensions.ready().some(({ package: { manifest }, contributions }) => {
      const { sources, types } = contributions;
      if (sources.some((s) => !s.notifies && isWithin(bare, s.writes))) return true;
      const owned = manifest.owns.some((o) => isWithin(addressKey(bare), addressKey(o)));
      return owned && !types.some((type) => type.create && isWithin(bare, type.id));
    });
  }

  #hostFor(extension: string): Omit<HostApi, "setting"> {
    return {
      log: (message) => console.log(`${new Date().toISOString()} [${extension}] ${message}`),
      notify: (token) => this.subscriptions.notify(token),
      localDir: () => {
        const dir = join(fs.realpathSync.native(this.home), "extension-data", extension);
        if (!this.#known) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        else if (!fs.existsSync(dir)) throw new OutOfReach();
        const path = fs.realpathSync.native(dir);
        if (
          path !== dir ||
          path === fs.realpathSync.native(this.store.root) ||
          pathBelow(this.store.root, path)
        )
          throw new Error("Local extension data must be outside the context directory");
        return path;
      },
      secret: (name) => this.secrets.get(`extension:${extension}:${name}`),
      list: (prefix) => this.store.list(prefix),
      read: (uri) => this.store.read(uri),
      search: ({ query, limit }) => this.store.search(query, { limit }),
      changesSince: (request) => this.changes(request),
    };
  }

  /** Gets what the server has, before an exclusive action. Returns false without a connection. */
  async #catchUp(path: string): Promise<boolean> {
    const runner = this.#runnerFor(path);
    if (!runner) return true;
    await this.#readyForSync();
    if (!runner.space.sends) {
      throw new Error("This device only receives changes, so other devices would not see this.");
    }
    return runner.exclusively(() =>
      runner.space.sync().then(
        () => true,
        () => false,
      ),
    );
  }

  async #first(path: string, write: () => string | null | undefined, isOffline: boolean) {
    const runner = this.#runnerFor(path);
    if (!runner) {
      // Disconnecting leaves the other devices with their own copies of previously synced resources.
      const row = this.store.row(path);
      if (write() === undefined) return "outdated";
      return row?.server || row?.inflight ? "tentative" : "saved";
    }
    return runner.exclusively(async () => {
      const revision = write();
      if (revision === undefined) return "outdated";
      if (isOffline) return "tentative";
      try {
        return (await runner.space.sendFirst(path, revision)) ? "saved" : "outdated";
      } catch {
        return "tentative";
      }
    });
  }

  #runnerFor(path: string): SyncRunner | undefined {
    return [...this.#spaces.values()].find((r) => isWithin(path, r.space.membership.name));
  }

  /** Not for each event, because it takes longer the more there is. */
  #record(): void {
    if (this.#state === "stopping") return;
    this.#recording ??= setTimeout(() => this.#recordNow(), 200);
  }

  #recordNow(): void {
    clearTimeout(this.#recording);
    this.#recording = undefined;
    try {
      this.store.nameMove();
      const known = this.known();
      const text = JSON.stringify(known);
      if (this.#lastKnown === text) return;
      this.store.db.setKv(KNOWN, known);
      this.#lastKnown = text;
      this.#reports.noteFull(false);
    } catch (error) {
      if (isDiskFull(error)) this.#reports.noteFull(true);
      console.error("Could not save Sowuu's status", error);
    }
  }

  known() {
    return {
      status: this.#deviceStatus(),
      connections: [...this.#spaces.values()].map((runner) => runner.connection()),
      listExtensions: this.listExtensions(),
      agents: this.agents(),
      subscriptions: this.listSubscriptions(),
      starting: this.#isStarting(),
      indexing: this.store.indexing,
      extensions: this.extensions.known(),
    };
  }

  #isStarting(): boolean {
    return (
      this.#state === "starting" || this.extensions.list().some(({ state }) => state === "starting")
    );
  }

  // Overview

  /** Whether a pause would stop anything, on whichever device. */
  #runsByItself(): boolean {
    return (
      ((this.actions
        .onOverview()
        .some(({ item, type }) => Boolean(type.date && item.meta[type.date.field])) ||
        this.#notifications.rules().some(({ on, now }) => on && now)) &&
        (this.#notifyHereOn() || this.#others().size > 0)) ||
      this.extensions.hasProcessors((device) => this.#present(device)) ||
      this.extractors.busy ||
      this.listSubscriptions().some(
        ({ enabled, extension, collectors }) =>
          enabled &&
          this.extensions.whyNot(extension) !== "off" &&
          collectors.some((c) =>
            c.here
              ? this.extensions.whyNot(extension) !== "missing"
              : c.stopped?.kind !== "missing",
          ),
      )
    );
  }

  #pauseStatus() {
    return this.#pause.status(this.#others(), this.#spaces.get("personal")?.space.members());
  }

  async pause() {
    await this.#pause.pause();
    return this.#sharePause();
  }

  async resume() {
    await this.#pause.resume();
    return this.#sharePause();
  }

  /** Send before answering when the server is reachable. Offline, the durable request waits for sync. */
  async #sharePause() {
    this.events.emit("status");
    const runner = this.#spaces.get("personal");
    if (runner && this.#state === "running") {
      const limit = new Promise((resolve) => setTimeout(resolve, 1000).unref());
      await Promise.race([runner.now().catch(() => {}), limit]);
    }
    return this.#pauseStatus();
  }

  #spaceHasOthers(name: string, space: string): boolean {
    const self = this.store.device.id;
    const others = name === "personal" ? this.#others() : new Map<string, DeviceReport>();
    if ([...others.values()].some((r) => !r.left)) return true;
    const members = this.store.db.kv<{ id: string }[]>(`sync:${space}:members`) ?? [];
    return members.some((m) => m.id !== self && !others.get(m.id)?.left);
  }

  status() {
    const status = this.#known?.status ?? this.#deviceStatus();
    const spaces: SpaceStatus[] = this.#known
      ? this.#known.connections.map((connection) => {
          const { name } = connection;
          const space = this.store.db.kv<string>(`space:${name}`)!;
          const lastSync =
            connection.lastSync ?? this.store.db.kv<number>(`sync:${space}:lastSync`) ?? null;
          return {
            ...connection,
            lastSync,
            ...syncStatus(this.store, name, space, !status.receiveOnly),
            hasOthers: this.#spaceHasOthers(name, space),
          };
        })
      : [...this.#spaces.values()].map((runner) => ({
          ...runner.status(),
          hasOthers: this.#spaceHasOthers(
            runner.space.membership.name,
            runner.space.membership.space,
          ),
        }));
    return {
      ...status,
      resources: this.store.count(),
      conflicts: this.store.conflicted(),
      notices: this.store.notices().map((n) => {
        const title = n.path ? this.store.row(n.path)?.title : undefined;
        return { ...n, ...(title && { title }) };
      }),
      savedEdits: this.store.savedEdits(),
      spaces,
    };
  }

  #deviceStatus() {
    return {
      version: VERSION,
      pid: process.pid,
      root: this.store.root,
      device: this.store.device,
      zone: this.#latestZone() ?? null,
      looked: this.#otherLooked(),
      policy: this.store.policy,
      receiveOnly: this.#config.receiveOnly,
      devices: this.#devices(),
      olderFormat: this.#olderFormatDevices(),
      ...this.#needs(),
      paused: this.store.paused() ?? null,
      automaticPause: this.#pauseStatus(),
      runsByItself: this.#runsByItself(),
      extracting: this.extractors.progress,
      problems: this.store.problems(),
    };
  }

  dismissNotice({ id }: { id: Notice["id"] }): void {
    this.store.dismissNotice(id);
    this.events.emit("status");
  }

  // Resources

  list({
    limit = 200,
    ...request
  }: Matching & { limit?: number; authored?: boolean; includeGone?: boolean }) {
    const { prefix, query: _, ...filter } = filterOf(request);
    return this.store.list(prefix, { limit, ...filter });
  }

  /** Every address that a list or a search would find without a limit, to do something with all of them. */
  addresses(request: Matching): string[] {
    return this.store.addresses(filterOf(request));
  }

  countOf(request: Matching): number {
    return this.store.countOf(filterOf(request));
  }

  /**
   * How a list can be narrowed down, as its type says: by a period, and by the values of fields. A field
   * where all have the same value is not there.
   */
  filters(request: Matching): Filters {
    const { where = {}, ...filter } = filterOf(request);
    const prefix = filter.prefix ?? "";
    const types = this.actions
      .types()
      .filter(({ id }) =>
        [prefix, prefix.split("/").slice(1).join("/")].some((p) => p !== "" && isWithin(p, id)),
      );
    const names = types.flatMap(({ filters = [] }) => filters);
    // The other choices narrow down what a field offers, and its own does not.
    const without = (field: string) => {
      const { [field]: _, ...others } = where;
      return { ...filter, where: others };
    };
    const groupsOf = ({ field, plural }: NonNullable<TypeInfo["groupBy"]>) => {
      const all = without(field);
      const none = this.store.latestOf({ ...all, where: { ...all.where, [field]: "" } });
      const values = this.store.valuesOf(field, all, 10_000);
      if (none) values.push({ value: "", ...none });
      return { field, plural, values: values.toSorted((a, b) => b.latest - a.latest) };
    };
    const groupBy = types.find((type) => type.groupBy)?.groupBy;
    return {
      ...(this.#isReserved(prefix || "personal/note") && { readOnly: true }),
      hasPeriod: names.includes(PERIOD),
      fields: names.flatMap((field) => {
        if (field === PERIOD) return [];
        const values = this.store.valuesOf(field, without(field));
        return values.length > 1 || where[field] !== undefined ? [{ field, values }] : [];
      }),
      groups: groupBy ? groupsOf(groupBy) : null,
    };
  }

  groups() {
    return this.store.groups();
  }

  /**
   * What the person has to see: the resources that belong here as their types say, what ends first, then the oldest.
   * What others have to go on with comes after what needs the person, and does not count as `waiting` for a day.
   * What has ended is apart, the latest first. During the first scan or while an extension starts,
   * things can still be missing. With `complete`, wait for both.
   */
  async overview({ limit = 20, complete = false }: { limit?: number; complete?: boolean } = {}) {
    if (complete) await Promise.all([this.#firstScan, this.extensions.started()]);
    const now = Date.now();
    const found = this.#onOverview(now);
    const byEnd = ({ date }: Pick<OverviewItem, "date">) => date?.end ?? Infinity;
    const missed = (item: (typeof found)[number]) =>
      !item.inProgress && !item.left && byEnd(item) <= now && !item.date?.isOverdue;
    /** What needs the person, then what nobody goes on with by itself, then what is being done. */
    const turn = (item: (typeof found)[number]) => (needsPerson(item) ? 0 : item.left ? 1 : 2);
    const open = found
      .filter((item) => !missed(item))
      .sort((a, b) => turn(a) - turn(b) || byEnd(a) - byEnd(b) || a.updated - b.updated);
    const ended = found.filter(missed).sort((a, b) => byEnd(b) - byEnd(a));
    const reports = this.#notifications.reports();
    const rules = this.#notifications.rules();
    const names = new Map(this.subscriptions.list().map(({ id, title }) => [id, title]));
    const withText = (items: typeof found) => ({
      count: items.length,
      items: items.slice(0, limit).flatMap(({ uri, date, inProgress, left }): OverviewItem[] => {
        const resource = this.store.read(uri);
        if (!resource) return [];
        const path = pathOf(uri);
        const skill = this.#skills.for(path);
        const file = skill === undefined ? null : this.store.placeOf(`${SKILLS}/${skill}/SKILL.md`);
        const notified = this.#notifiedOf(uri, date?.end, reports, rules, names);
        return [
          {
            ...resource,
            kind: this.store.row(path)!.kind,
            date,
            skill: file,
            notified,
            ...(inProgress && { inProgress: true }),
            ...(left && { left: { ...left, by: file ? null : left.by } }),
          },
        ];
      }),
    });
    const shown = new Set(found.map(({ uri }) => uri));
    const { late, ahead, next } = this.actions.overdue(now);
    const soonLimit = endOfTomorrow(now);
    const dueSoon = ahead.filter(
      ({ item, date }) =>
        !shown.has(item.uri) && (date.hasTime ? date.end < soonLimit : date.end <= soonLimit),
    );
    const lateOnly = late.filter(({ item }) => !shown.has(item.uri));
    const overdue = [...dueSoon, ...lateOnly].map(
      ({ item: { uri, dir, type, title, revision }, type: { id }, date }): OverdueItem => {
        const place = `${pathOf(uri).split("/")[0]}/${id}`;
        return { uri, dir, type, title, revision, date, place, isOverdue: date.end <= now };
      },
    );
    const soonest = Math.min(
      ...(open.flatMap(({ date, until, inProgress }) =>
        [inProgress ? null : date?.end, until].filter((time) => !!time && time > now),
      ) as number[]),
      next,
    );
    return {
      open: {
        ...withText(open),
        waiting: open.filter(needsPerson).length,
        revisions: open.map(({ revision }) => revision),
      },
      ended: {
        ...withText(ended),
        deadlines: ended.map(({ revision, date }) => ({ revision, end: date!.end })),
      },
      overdue: {
        count: overdue.length,
        upcoming: dueSoon.length,
        items: overdue.slice(0, limit),
        places: [...Map.groupBy(overdue, ({ place }) => place)].map(([place, { length }]) => {
          return { place, count: length };
        }),
      },
      off: this.#behindOff(now),
      next: soonest === Infinity ? null : soonest,
      starting: this.#known?.starting ?? this.#isStarting(),
    };
  }

  /** Extensions that are off while something of theirs would wait for the person or is overdue. */
  #behindOff(now: number) {
    const waiting = this.actions.behindOff().filter(({ item, type }) => {
      const date = overviewDate(type, item.meta, now);
      return !item.conflicted && !(date && !date.isOverdue && date.end <= now);
    });
    const shown = new Set(waiting.map(({ item }) => item.uri));
    const late = this.actions.overdueBehindOff(now).filter(({ item }) => !shown.has(item.uri));
    const titles = new Map(this.extensions.list().map(({ id, title }) => [id, title]));
    const byOpen = Map.groupBy(waiting, ({ type }) => type.extension);
    const byLate = Map.groupBy(late, ({ type }) => type.extension);
    return [...new Set([...byOpen.keys(), ...byLate.keys()])].map((id) => {
      const open = byOpen.get(id);
      const items = open ?? byLate.get(id)!;
      return {
        id,
        title: titles.get(id)!,
        kind: (open ? "open" : "overdue") as "open" | "overdue",
        count: items.length,
        titles: items.slice(0, 3).map(({ item }) => item.title),
      };
    });
  }

  #onOverview(now: number) {
    let subscriptions: ListedSubscription[] | undefined;
    // The conflict already asks the person to compare both versions.
    return this.actions
      .onOverview()
      .filter(({ item }) => !item.conflicted)
      .map(({ item, type }) => {
        const { meta } = item;
        const date = overviewDate(type, meta, now);
        const source = type.inProgress?.source;
        if (!source || !matchesAmong(meta, source.when)) {
          const until = inProgressUntil(meta, type.inProgress, now);
          return { ...item, date, until, inProgress: until !== null, left: null };
        }
        subscriptions ??= this.listSubscriptions();
        const why = this.#whyLeft(meta, type.extension, source, subscriptions);
        const since = this.store.revision(item.revision)!.time;
        const until = Math.min(since + FRESH, date?.end ?? Infinity);
        const isLate = until <= now;
        if (!why && !isLate) return { ...item, date, until, inProgress: true, left: null };
        const { title } = this.extensions.list().find(({ id }) => id === type.extension)!;
        const slug = source.device && meta[source.device];
        const device = this.#devices().find((d) => (source.device ? d.slug === slug : d.here));
        const name = device?.here ? null : (device?.name ?? String(slug));
        const left: Left = { since, isLate, by: title, why, device: name };
        return { ...item, date, until, inProgress: false, left };
      });
  }

  /** Why a source of this extension does not run by itself where the resource needs it, or null if it does. */
  #whyLeft(
    meta: Values,
    extension: string,
    { id, device }: SourceOfWork,
    subscriptions: ListedSubscription[],
  ): Left["why"] {
    const fields = this.subscriptions.fieldsOf({ extension, source: id });
    const subscription = subscriptions.find(
      ({ params, ...s }) =>
        s.extension === extension &&
        s.source === id &&
        // The app offers the source with its defaults. With other values, it can be for something else.
        Object.entries(fields).every(
          ([name, field]) => field.perDevice || sameJson(params[name], field.default),
        ),
    );
    const collector = subscription?.collectors.find(({ slug, here }) =>
      device ? slug === meta[device] : here,
    );
    if (!collector || collector.leaving) return "off";
    if (!subscription?.enabled || this.#pauseStatus()) return "paused";
    const { stopped, trouble, away, here } = collector;
    if (away || stopped?.kind === "unseen" || (here && this.#isEnded)) return "away";
    // One failure often passes by itself, and it is tried again.
    return trouble || (stopped && stopped.kind !== "error") ? "failed" : null;
  }

  #notifiedOf(
    uri: string,
    end?: number,
    reports = this.#notifications.reports(),
    rules = this.#notifications.rules(),
    names = new Map(this.subscriptions.list().map((s) => [s.id, s.title])),
  ): NotifiedInfo | null {
    const said = [...this.#notifications.about({ uri, end }, reports).said];
    const [id, last] = said.sort(([, a], [, b]) => b.at - a.at)[0] ?? [];
    if (!last) return null;
    const bare = barePath(uri);
    const now = this.#notifications.immediateOf(bare, rules)?.path;
    const way = id === COMPUTER ? null : (names.get(id!) ?? "Notification service");
    const off = !this.#notifications.isOn(bare, rules);
    return { way, at: last.at, error: last.error ?? null, off, ...(now && { now }) };
  }

  #endings(): Ending[] {
    const now = Date.now();
    const rules = this.#notifications.rules();
    const overview = this.#onOverview(now);
    const byUri = new Map(overview.map((item) => [item.uri, item]));
    const items = new Map<string, Ending>();
    const fresh = (uri: string, rule?: NotificationRule) => {
      const path = pathOf(uri);
      const head = rule && this.store.head(path);
      if (!head || head.deleted || head.actor === "desktop") return null;
      const single = rule.path === barePath(uri);
      const rev = (single ? head : (this.store.history(path).at(-1) ?? head)).time;
      const moved = this.store.movedAt(path, single);
      const at = moved === null ? rev : Math.min(rev, moved);
      return at > (rule.since ?? 0) && now - at < FRESH_ALERT ? at : null;
    };
    for (const { date, ...item } of overview) {
      if (!needsPerson(item) || !date || date.end <= now) continue;
      const rule = this.#notifications.immediateOf(barePath(item.uri), rules);
      const immediate = fresh(item.uri, rule) !== null ? rule!.path : undefined;
      items.set(item.uri, { ...item, date, end: date.end, ...(immediate && { immediate }) });
    }
    for (const { item, date } of this.actions.overdue(now).ahead) {
      if (items.has(item.uri) || byUri.has(item.uri)) continue;
      const rule = this.#notifications.immediateOf(barePath(item.uri), rules);
      const immediate = fresh(item.uri, rule) !== null ? rule!.path : undefined;
      items.set(item.uri, {
        ...item,
        date,
        end: date.end,
        ...(!immediate && { seenAfter: shownFrom(date) }),
        ...(immediate && { immediate }),
      });
    }
    const overviews = this.actions.types().filter((t) => t.overview);
    for (const rule of rules.filter((r) => r.on && r.now)) {
      for (const item of this.store.list(`personal/${rule.path}`)) {
        const bare = barePath(item.uri);
        if (item.conflicted || items.has(item.uri)) continue;
        if (this.#notifications.immediateOf(bare, rules)?.path !== rule.path) continue;
        const at = fresh(item.uri, rule);
        const shown = byUri.get(item.uri);
        const wait = overviews.some(({ id }) => isWithin(item.type, id));
        const ok =
          !wait ||
          (shown &&
            needsPerson(shown) &&
            !(shown.date && !shown.date.isOverdue && shown.date.end <= now));
        if (at !== null && ok)
          items.set(item.uri, { ...item, end: at + FRESH_ALERT, immediate: rule.path });
      }
    }
    return [...items.values()].sort(
      (a, b) => (a.date?.end ?? Infinity) - (b.date?.end ?? Infinity) || a.updated - b.updated,
    );
  }

  #willRemind(uri: string): boolean {
    if (this.subscriptions.isPaused) return false;
    if (!this.#notifications.isOn(barePath(uri))) return false;
    const now = Date.now();
    return this.#endings().some((item) => item.uri === uri && item.date && item.end > now);
  }

  /** Whether this device knows what was seen and said elsewhere. After its sleep, it has to ask first. */
  #mayNotify(): boolean {
    if (this.#state !== "running" || this.subscriptions.isPaused) return false;
    const runner = this.#spaces.get("personal");
    if (!runner) return true;
    const { state, lastSync } = runner.status();
    if (state === "offline") return true;
    if (state === "syncing") return false;
    if (lastSync && Math.abs(Date.now() - lastSync) < 6 * 60_000) return true;
    runner.kick(0);
    return false;
  }

  #notifyHereOn(): boolean {
    return this.store.db.kv<boolean>("notifyHere") !== false;
  }

  /** Turns desktop reminders on or off on this computer only. */
  setNotifyHere({ on }: { on: boolean }): void {
    this.store.db.setKv("notifyHere", on ? undefined : false);
    this.events.emit("status");
  }

  /** Only the versions that were on screen can be seen, dismissed or refused. */
  notifyHere({ inUse }: { inUse: boolean }) {
    const on = this.#notifyHereOn();
    const pending = this.#notifications.pending();
    const due =
      inUse && on && !this.#sending && this.#mayNotify()
        ? this.#notifications.due(COMPUTER, pending)
        : [];
    const show = due.length
      ? {
          ...this.#notifications.compose(due, this.#language, "all"),
          uris: due.map((item) => item.uri),
          revisions: due.map((item) => item.revision),
        }
      : null;
    this.#notifications.said(due, COMPUTER);
    const waiting = on ? pending.waiting.map(({ revision }) => revision) : [];
    return { show, waiting };
  }

  notifyFailed({ revisions }: { revisions: string[] }): void {
    const items = this.#endings().filter((item) => revisions.includes(item.revision));
    this.#notifications.said(items, COMPUTER, "Check notification permissions on the computer.");
  }

  #nextMessage() {
    const ways = this.listSubscriptions()
      .filter(({ notifies, enabled }) => notifies && enabled)
      .flatMap(({ id, params, collectors }) =>
        collectors.filter((c) => !c.leaving).map(({ here }) => ({ id, here, shows: params.shows })),
      );
    if (!ways.some((way) => way.here)) return;
    const pending = this.#notifications.pending();
    for (const [place, { id, here, shows }] of ways.entries()) {
      if (!here) continue;
      const due = this.#notifications.due(id, pending, { place, of: ways.length });
      if (due.length) return { id, due, shows };
    }
  }

  /** Catch up before sending anything outside, even when the last sync was recent. */
  async tell(): Promise<void> {
    if (this.#sending || !this.#mayNotify()) return;
    let next = this.#nextMessage();
    if (!next) return;
    this.#sending = true;
    try {
      const runner = this.#spaces.get("personal");
      if (runner) {
        await runner.now().catch(() => {});
        if (!this.#mayNotify() || runner.status().state !== "idle") return;
        next = this.#nextMessage();
      }
      if (next) await this.#send(next.id, next.due, next.shows);
    } finally {
      this.#sending = false;
    }
  }

  async #send(id: string, due: Ending[], shows: unknown) {
    const cancel = new AbortController();
    const check = () => {
      const current = this.#nextMessage();
      if (
        current?.id !== id ||
        due.some(
          (item) => !current.due.some((c) => c.revision === item.revision && c.end === item.end),
        )
      )
        cancel.abort();
    };
    this.events.on("change", check);
    this.events.on("status", check);
    const now = Date.now();
    const until = Math.min(due[0]!.end, new Date(now).setHours(22, 0, 0, 0));
    const timer = setTimeout(() => cancel.abort(), until - now);
    try {
      const message = this.#notifications.compose(due, this.#language, shows);
      const error = await this.subscriptions.send(id, message, cancel.signal);
      if (error !== undefined) this.#notifications.said(due, id, error ?? undefined);
    } finally {
      this.events.off("change", check);
      this.events.off("status", check);
      clearTimeout(timer);
    }
  }

  #tryingNotifier():
    | { request: NewNotifier; digest: string; left: number; tried: string; at: number }
    | undefined {
    const trying = this.store.db.kv<{
      request: NewNotifier;
      digest?: string;
      left: number;
      tried: string;
      at?: number;
    }>("tryingNotifier");
    if (!trying) return undefined;
    if (!trying.digest || typeof trying.at !== "number" || Date.now() - trying.at > 86_400_000) {
      if (!this.#known) this.store.db.setKv("tryingNotifier", undefined);
      return undefined;
    }
    return { ...trying, digest: trying.digest, at: trying.at };
  }

  /**
   * Sends a first message with a number. Only whoever reads it can tell that it arrives, and that it may show what it
   * shows there. So nothing is on before they have given the number to `confirmNotifier`.
   */
  async tryNotifier(asked: NewNotifier): Promise<{ readers: string }> {
    const before = this.subscriptions.list().find(({ id }) => id === asked.replace);
    if (asked.replace && !before) throw new Error("No such entry");
    const request = {
      ...asked,
      ...(before && {
        params: { ...before.params, ...asked.params },
        devices: asked.devices ?? (before.devices as string[]),
      }),
    };
    this.#assertKnown(request.devices ?? []);
    if (!this.extensions.get(request.extension)) await this.extensions.started();
    const number = String(randomInt(1000, 10_000));
    const { readers, tried } = await this.subscriptions.try(request, ({ shows }, readers) =>
      this.#notifications.example(shows, this.#language, readers, number),
    );
    const digest = createHash("sha256").update(`${tried}:${number}`).digest("hex");
    this.store.db.setKv("tryingNotifier", { request, tried, digest, left: 3, at: Date.now() });
    this.events.emit("status");
    return { readers };
  }

  /** `replaced` is the ID of the one that this took the place of. */
  confirmNotifier({ number }: { number: string }): ListedSubscription & { replaced?: string } {
    const trying = this.#tryingNotifier();
    if (!trying) throw new Error("No message waits for its number. Add it again.");
    const digest = createHash("sha256").update(`${trying.tried}:${number.trim()}`).digest("hex");
    if (digest !== trying.digest) {
      const left = trying.left - 1;
      this.store.db.setKv("tryingNotifier", left <= 0 ? undefined : { ...trying, left });
      if (left <= 0) this.events.emit("status");
      throw new Error("That is not the number in the message.");
    }
    const { replace, devices = [] } = trying.request;
    this.#assertKnown(devices);
    const added = this.subscriptions.add(trying.request, trying.tried);
    this.store.db.setKv("tryingNotifier", undefined);
    this.events.emit("status");
    // Only now, so that the old one works until the new one does.
    if (!replace || replace === added.id) return this.#listed(added);
    this.subscriptions.remove(replace);
    return { ...this.#listed(added), replaced: replace };
  }

  /** The person has these in front of them, or interacted with the Overview up to `mark`. */
  seen({ revisions = [], mark }: { revisions?: string[]; mark?: string }): { seq: number | null } {
    if (revisions.length) this.#notifications.see(revisions);
    return { seq: mark ? this.#noteLooked(mark) : null };
  }

  #noteLooked(mark: string): number | null {
    const upto = markPosition(this.store, mark);
    if (upto === null) return null;
    return this.#recordLooked(upto, Date.now());
  }

  #recordLooked(upto: number, now: number): number | null {
    const runner = this.#spaces.get("personal");
    if (!runner) return null;
    const place = runner.space.syncedPlace(upto);
    if (!runner.space.sends) return place?.seq ?? null;
    if (this.#hasUnsyncedUpTo(upto, place?.seq ?? 0)) {
      // The person already saw these moves; finish recording once sync assigns their server numbers.
      if (!this.#pendingLooked || upto >= this.#pendingLooked.upto) {
        this.#pendingLooked = { upto, time: now };
      }
    } else if (this.#pendingLooked && this.#pendingLooked.upto <= upto) {
      this.#pendingLooked = undefined;
    }
    if (!place) return null;
    const saved = this.store.db.kv<Looked>("looked");
    const prev = saved && this.#hasPlace(saved.seq, saved.mark) ? saved : undefined;
    if (prev && place.seq <= prev.seq && prev.time <= now && now - prev.time < MINOR_NEWS) {
      return place.seq;
    }
    const chosen = prev && prev.seq > place.seq ? { seq: prev.seq, mark: prev.mark } : place;
    this.store.db.setKv("looked", { time: now, ...chosen } satisfies Looked);
    this.#reports.touch();
    return place.seq;
  }

  #hasUnsyncedUpTo(upto: number, coveredSeq: number): boolean {
    return (
      this.store.db.get(
        "SELECT 1 FROM moves WHERE position <= ? AND instr(path, 'personal/') = 1 AND (seq IS NULL OR mark IS NULL OR seq > ?) LIMIT 1",
        upto,
        coveredSeq,
      ) !== undefined
    );
  }

  #flushLooked(): void {
    const pending = this.#pendingLooked;
    if (!pending) return;
    this.#recordLooked(pending.upto, pending.time);
  }

  /** Whether `(seq, mark)` belongs to this space's current server history. */
  #hasPlace(seq: number, mark: string): boolean {
    const space = this.store.db.kv<string>("space:personal");
    if (!space) return false;
    const pos = this.store.db.kv<{ seq: number; newest?: { seq: number } }>(
      `sync:${space}:position`,
    );
    if (!pos || seq > Math.max(pos.seq, pos.newest?.seq ?? 0)) return false;
    const move = this.store.lastMove();
    const key = `${space}:${seq}:${mark}`;
    if (this.#verifiedLooked?.move === move && this.#verifiedLooked.key === key) {
      return this.#verifiedLooked.ok;
    }
    const ok =
      this.store.db.get(
        "SELECT 1 FROM moves WHERE seq = ? AND mark = ? AND instr(path, 'personal/') = 1 LIMIT 1",
        seq,
        mark,
      ) !== undefined;
    this.#verifiedLooked = { move, key, ok };
    return ok;
  }

  notifications() {
    const trying = this.#tryingNotifier();
    return {
      rules: this.#notifications.rules(),
      automaticPause: this.#pauseStatus(),
      here: this.#notifyHereOn(),
      pending: trying ? `${trying.request.extension}/${trying.request.source}` : null,
    };
  }

  /** `target` is a resource, or a type and all below it. Returns what that is. */
  notify(req: { target: string; on: boolean; now?: boolean; why?: string }): string {
    const { target, on, now, why } = req;
    const bare = (target.startsWith(URI_PREFIX) ? pathOf(target) : target)
      .normalize()
      .replace(/^personal\//, "")
      .replace(/\/+$/, "");
    const isDir = !bare.split("/").some((s) => !s || s === "." || s === "..");
    const exists =
      this.actions.types().some(({ id }) => isWithin(id, bare) || isWithin(bare, id)) ||
      this.store.countOf({ prefix: `personal/${bare}` }) > 0 ||
      this.#notifications.rules().some(({ path }) => path === bare) ||
      (isDir && fs.existsSync(this.store.placeOf(`personal/${bare}`)));
    if (!bare || !exists) throw new Error(`There is no type and nothing else at "${target}"`);
    this.#notifications.decide(bare, on, now === undefined ? undefined : { now, why });
    this.events.emit("status");
    return bare;
  }

  /** `wrote`: how many characters of what the user wrote come with what they used all the words in. */
  search({
    limit,
    fileLimit,
    wrote = 0,
    ...request
  }: Matching & {
    query: string;
    limit?: number;
    fileLimit?: number;
    wrote?: number;
  }): (SearchResult & {
    wrote?: (Wrote & { more?: number })[];
  })[] {
    const { query = "", ...filter } = filterOf(request);
    const found = this.store.search(query, { limit, fileLimit, ...filter });
    return wrote > 0 ? withWrote(this.store, found, query, wrote) : found;
  }

  /** What belongs to something, and first of all what the user wrote about it. `query` narrows it. */
  about({
    things,
    size,
    limit,
    ...request
  }: Matching & { things: Thing[]; size?: number; limit?: number }): About {
    return about(this.store, things, filterOf(request), { size, limit });
  }

  unsearched({
    limit,
    actionable,
    ...request
  }: Omit<Matching, "query"> & { limit?: number; actionable?: boolean }) {
    const filter = filterOf(request);
    return {
      files: this.store
        .unsearched(filter, limit, actionable)
        .map(({ path, ...item }) => ({ ...item, path, ...this.#whyUnread(path, item.reason) })),
      ...this.store.countUnsearched(filter, actionable),
      indexing: this.#known?.indexing ?? this.store.indexing,
      extracting: this.#known ? this.#known.status.extracting : this.extractors.progress,
    };
  }

  #previewOf(head: Revision) {
    const { omitted, ...preview } = this.store.preview(head);
    return {
      ...preview,
      omitted: omitted.map(({ file, reason }) => ({ file, ...this.#whyUnread(file, reason) })),
    };
  }

  /** The index knows only that a file is no text. `elsewhere` names a device that can read it when this one cannot. */
  #whyUnread(file: string, reason: string): { reason: string; elsewhere?: string } {
    if (reason === "binary") reason = this.extractors.whyUnread(file);
    if (reason !== "binary" && reason !== "unavailable") return { reason };
    const end = extname(file).toLowerCase();
    const able = [...this.#others().values()].find((r) => !r.left && r.extract?.[end]?.length);
    return { reason, ...(able && { elsewhere: able.name }) };
  }

  /** What is different on this device since an earlier answer or a day. */
  changes(request: ChangesRequest & { overview?: OverviewChanges } = {}) {
    const overview = request.overview
      ? {
          ...request.overview,
          shown: [...request.overview.shown, ...this.#revisionsAwaitingApproval()],
        }
      : undefined;
    return changesSince(
      this.store,
      overview ? { ...request, overview } : request,
      this.#deviceNames(),
      (origin) => this.subscriptions.authoredBy(origin),
      request.overview && this.actions.settled(),
      request.overview?.lastVisit ? this.#otherLooked()?.seq : undefined,
    );
  }

  /** Revisions of resources referenced by a subscription that is currently waiting for approval. */
  #revisionsAwaitingApproval(): string[] {
    const revisions: string[] = [];
    for (const sub of this.listSubscriptions()) {
      if (!sub.enabled) continue;
      const hasOffer = sub.collectors.some(
        ({ leaving, trouble }) =>
          !leaving && trouble?.offer && Object.keys(trouble.offer).length > 0,
      );
      if (!hasOffer) continue;
      for (const [name, field] of Object.entries(this.subscriptions.fieldsOf(sub))) {
        if (field.type !== "resource") continue;
        const value = sub.params[name];
        if (typeof value !== "string" || !value.startsWith(URI_PREFIX)) continue;
        const head = this.store.row(pathOf(value))?.head;
        if (head) revisions.push(head);
      }
    }
    return revisions;
  }

  #deviceNames() {
    const { id, name } = this.store.device;
    const others = this.#others();
    return (device: string) => (device === id ? name : (others.get(device)?.name ?? null));
  }

  read({ uri, preview }: { uri: string; preview?: boolean }) {
    const path = pathOf(uri);
    this.#lookFor(path);
    const resource = this.store.read(uri);
    if (!resource) return null;
    const head = this.store.head(path) as Revision;
    const missing = this.store.unshown(head);
    const onDisk = missing.size > 0 && this.store.row(path)?.disk != null;
    const notified = this.#notifiedOf(uri, undefined);
    return {
      ...resource,
      ...(preview && { preview: this.#previewOf(head) }),
      ...(notified && { notified }),
      kind: head.kind,
      actor:
        (head.actor && head.actor !== "cli" ? head.actor : null) ??
        (this.#agentNote.isByAgent(path) ? "agents" : head.actor),
      origin: head.origin ?? null,
      conflicts: head.conflicts.map((c) => {
        const unshown = missing.get(c.id) ?? [];
        return {
          id: c.id,
          device: c.device,
          time: this.store.revision(c.id)?.time ?? null,
          dir: `${resource.dir}/conflicts/${copyName(c)}`,
          files: c.files.map((f) => f.path),
          unshown: unshown.map((f) => f.path),
          needsDownload: onDisk && unshown.some((f) => this.store.blobs.missing(f).length > 0),
        };
      }),
      backlinks: this.store.backlinks(path),
    };
  }

  /**
   * The sources of these resources from which nothing new arrives at present. One that still works on any
   * device is not among them.
   */
  outdated({ uris }: { uris: string[] }): {
    sources: Outdated[];
    automaticPause: PauseStatus | null;
  } {
    const all = this.listSubscriptions();
    const found = new Map<string, Outdated | null>();
    for (const item of this.store.origins(uris.map(pathOf))) {
      const { extension, source } = item.origin;
      if (!source) continue;
      const possible = this.#sourcesOf(item, all);
      const parts = possible.map(({ subscription: { id }, collectors }) => [
        id,
        ...collectors.map((c) => c.id),
      ]);
      const key = JSON.stringify([extension, source, parts]);
      if (!found.has(key)) found.set(key, this.#outdated({ extension, source }, possible));
    }
    const sources = [...found.values()].filter((item) => item !== null);
    return { sources, automaticPause: found.size ? this.#pauseStatus() : null };
  }

  sourceOf({ uri }: { uri: string }): ContentSource | null {
    const path = pathOf(uri);
    const [item] = this.store.origins([path]);
    const { extension, source } = item?.origin ?? {};
    if (!item || !extension || !source) return null;
    const possible = this.#sourcesOf(item, this.listSubscriptions());
    const { subscription, collectors = [] } = (possible.length === 1 && possible[0]) || {};
    const here = collectors.find((c) => c.here);
    const { time, device } = this.store.head(path)!;
    const stopped = this.#outdated({ extension, source }, possible);
    const isSelective = this.subscriptions.isSelective({ extension, source });
    const noCheckTime =
      isSelective ||
      stopped?.kind === "missing" ||
      Boolean(here && subscription?.blocked === "missing");
    return {
      extension,
      source,
      title: this.subscriptions.titleOf({ extension, source }),
      values: subscription?.values ?? [],
      subscription: subscription?.id ?? null,
      stopped: noCheckTime && stopped ? { ...stopped, since: undefined } : stopped,
      automaticPause: this.#pauseStatus(),
      checked:
        here && !here.stopped && !noCheckTime ? (subscription?.state.lastSuccess ?? null) : null,
      collected: noCheckTime ? null : time,
      collectedBy: this.#others().get(device)?.name ?? null,
      running: Boolean(here && subscription?.state.running),
      canCheck: Boolean(here && subscription?.enabled && !subscription.blocked),
      reach: !subscription ? null : !this.#config.receiveOnly ? "everywhere" : here ? "here" : null,
    };
  }

  /** The subscriptions that can have brought in a resource, each with the devices that do it for them. */
  #sourcesOf(
    { path, origin, device }: ReturnType<Store["origins"]>[number],
    all: ListedSubscription[],
  ): PossibleSource[] {
    const possible = all.filter(
      (s) =>
        s.extension === origin.extension &&
        s.source === origin.source &&
        (!origin.subscription ||
          s.id === origin.subscription ||
          s.twins.includes(origin.subscription)),
    );
    return possible.map((s) => ({
      subscription: s,
      collectors: s.collectors.filter((c) =>
        s.devices === "all" && device ? c.slug === device : collectsAt(s, c, path),
      ),
    }));
  }

  /** Why none of them brings in anything new, or null if one does. */
  #outdated(
    of: Pick<ContentSource, "extension" | "source">,
    possible: PossibleSource[],
  ): Outdated | null {
    const stops = possible.flatMap(({ subscription, collectors }) => {
      const { id, title, values, enabled } = subscription;
      const about = { subscription: id, title, values };
      if (!enabled && this.#config.receiveOnly && collectors.some((c) => c.here)) {
        // Other devices can still send newer content than the last successful check here.
        const message = "Paused on this device";
        return [{ ...about, device: null, kind: "paused", message } satisfies Outdated];
      }
      if (collectors.length === 0) {
        const kind = enabled ? "nobody" : "paused";
        const gone = enabled ? subscription.goneDevices : undefined;
        const message = gone?.length
          ? gone.length === 1
            ? `${gone[0]} is gone`
            : `${gone.join(", ")} are gone`
          : undefined;
        return [{ ...about, device: null, kind, ...(message && { message }) } satisfies Outdated];
      }
      return collectors.map(({ name, here, stopped }): Outdated | null => {
        const device = here ? null : name;
        if (enabled) return stopped && { ...about, device, ...stopped };
        // The pause applies everywhere. The last successful check belongs to one device.
        return stopped?.since === undefined
          ? { ...about, kind: "paused", device: null }
          : { ...about, kind: "paused", device, since: stopped.since };
      });
    });
    if (stops.length === 0) {
      const title = this.subscriptions.titleOf(of);
      return { subscription: null, title, device: null, kind: "removed" };
    }
    if (stops.includes(null)) return null;
    return stops.reduce((a, b) => (b && (a?.since ?? 0) >= (b.since ?? 0) ? a : b));
  }

  /**
   * What a path in the context directory means: a resource, or a file in one, also if it was deleted. Null if
   * nothing was ever there.
   */
  locate({ path }: { path: string }): { uri: string; file: string | null } | null {
    // macOS can hand over names in another form.
    const asked = path.normalize();
    const segments = asked.split("/");
    // The longest one, because earlier versions of Sowuu could have a resource inside another.
    const places = segments
      .map((_, i) => segments.slice(0, segments.length - i).join("/"))
      .filter((place) => isResourcePath(place));
    const find = () => places.find((place) => this.store.row(place));
    let found = find();
    if (!found) {
      for (const place of places) this.#lookFor(place);
      found = find();
    }
    if (!found) return null;
    return { uri: uriOf(found), file: asked.slice(found.length + 1) || null };
  }

  /** Newest first. Only `files` asks for the full list of files in each version. */
  async history({
    uri,
    file,
    limit,
    files,
  }: {
    uri: string;
    file?: string;
    limit?: number;
    files?: boolean;
  }): Promise<RevisionSummary[]> {
    const path = pathOf(uri);
    await this.#lookAtVersions(path);
    const { versions } = this.store;
    const nameOf = this.#deviceNames();
    const summary = ({ id, time, device, actor, deleted, parent, merged, count }: Version) => ({
      id,
      time,
      device,
      deviceName: nameOf(device),
      actor,
      deleted,
      parent,
      merged,
      count,
    });
    if (file !== undefined) {
      const steps = this.#stepsOf(path, file);
      return steps.slice(0, limit).map((step) => ({
        ...summary(step),
        changed: 1,
        changes: [],
        all: null,
        file: {
          name: step.file,
          change: step.change,
          ...(step.other !== undefined && { other: step.other }),
          size: step.entry?.size ?? null,
          available: step.entry !== null && this.store.blobs.missing(step.entry).length === 0,
        },
      }));
    }
    const isHere = new Map<string, boolean>();
    const has = (entry: FileEntry) => {
      const known = isHere.get(entry.hash) ?? this.store.blobs.missing(entry).length === 0;
      isHere.set(entry.hash, known);
      return known;
    };
    return versions.versions(path, limit).map((version) => {
      const all = files ? (this.store.revision(version.id)?.files ?? []) : null;
      return {
        ...summary(version),
        ...versions.changes(path, version, files ? -1 : NAMED),
        ...(all && {
          files: all.map(({ path: name, size }) => ({ path: name, size })),
          available: all.every(has),
        }),
      };
    });
  }

  /** What is known about one `version` stays true, so nobody has to go through thousands of files for it. */
  async #lookAtVersions(path: string, version?: string): Promise<void> {
    if (version === undefined && !isSystemPath(path)) this.store.lookAt(path);
    await this.store.versions.complete(path);
  }

  #stepsOf(path: string, file: string): FileVersion[] {
    const name = this.store.versions.nameOf(path, file);
    if (name === null) {
      const isDir = this.store
        .head(path)
        ?.files.some((f) => fold(f.path).startsWith(`${fold(file)}/`));
      const isOrWas = isDir ? "is" : this.store.versions.hasDir(path, file) && "was";
      throw new Error(
        isOrWas
          ? `${file} ${isOrWas} a directory in ${this.store.placeOf(path)}. Name one file, or the whole resource`
          : `There never was a file ${file} in ${this.store.placeOf(path)}`,
      );
    }
    return this.store.versions.ofFile(path, name);
  }

  /**
   * One file, now or in a version. Without a version, `gone` tells about a file that was there once. Null if
   * there is none.
   */
  async readFile({ uri, file, revision }: { uri: string; file: string; revision?: string }) {
    const path = contentPath(uri);
    if (revision === undefined) this.store.lookAt(path);
    const row = this.store.row(path);
    const head = row && this.store.revision(row.head);
    if (!row || !head) return null;
    const base = {
      uri: uriOf(path),
      dir: this.store.placeOf(path),
      kind: head.kind,
      ...(head.origin?.goneUpstream && { goneUpstream: true }),
      revision: revision ?? head.id,
    };
    // Reading today's file needs only today's list, even before the first request for history.
    const current = filesOf(head);
    const folded = fold(file);
    const here = current.find(([name]) => fold(name) === folded);
    let name = here?.[0] ?? file;
    let entry = here?.[1];
    if (revision !== undefined || !entry) {
      const { versions } = this.store;
      await versions.complete(path);
      const known = versions.nameOf(path, file);
      if (!known) return null;
      const steps = versions.ofFile(path, known);
      const at = revision && versions.fileIn(path, steps, revision);
      if (!at) {
        const last = steps.find((s) => s.entry);
        return {
          ...base,
          file: known,
          size: null,
          gone: last && {
            revision: last.id,
            time: steps[0]!.time,
            ...(steps[0]?.other !== undefined && { to: steps[0].other }),
          },
        };
      }
      ({ file: name, entry } = at);
    }
    const content = textOf(this.store.blobs, entry);
    // Photos and scans are larger than any text that is worth printing.
    const why = "why" in content ? content.why : undefined;
    const found =
      why &&
      ((why !== "missing" && !this.#known && (await this.extractors.readNow(entry))) ||
        this.store.extractedOf(entry.hash));
    const { reason: status, ...elsewhere } = this.#whyUnread(name, found ? found.status : "binary");
    return {
      ...base,
      file: name,
      size: entry.size,
      hash: entry.hash,
      ...content,
      /** The text of a file that is none, from an extension. */
      ...((found || (why && why !== "missing")) && {
        extracted: {
          status,
          ...(found && {
            pages: found.pages,
            truncated: found.truncated,
            ...(found.reason && { reason: found.reason }),
            ...(found.pages.length > 0 && { method: methodOf(found.pages) }),
          }),
          ...elsewhere,
        },
      }),
      /** Whether exactly this is on the disk, under this name. */
      onDisk:
        row.disk === head.id &&
        here?.[0] === name &&
        here[1].hash === entry.hash &&
        !(JSON.parse(row.skipped) as string[]).includes(name),
      /** The same file in the other versions of a conflict, in the directory of the resource. */
      conflicts: head.conflicts
        .filter((c) => c.files.some((f) => f.path === name))
        .map((c) => ({ device: c.device, file: `conflicts/${copyName(c)}/${name}` })),
    };
  }

  /**
   * What differs between two versions, in a resource or in one file. Without `to`, it is the present. Without
   * `from`, it is the version before, so that the answer is what `to` changed. Texts come with the first files
   * only, because there can be thousands.
   */
  async compare({
    uri,
    file,
    from,
    to,
  }: {
    uri: string;
    file?: string;
    from?: string;
    to?: string;
  }) {
    const path = pathOf(uri);
    await this.#lookAtVersions(path, to);
    const { versions, blobs } = this.store;
    const now = to ?? this.store.row(path)?.head;
    if (now === undefined) throw new Error("No such resource");
    const side = (version: Version | null | undefined, available: boolean) =>
      version ? { id: version.id, time: version.time, available } : null;
    const isHere = (entry: FileEntry) => blobs.missing(entry).length === 0;
    if (file !== undefined) {
      const steps = this.#stepsOf(path, file);
      // Without a version, it is about the last change of the file, not of the resource.
      const last = from === undefined && to === undefined ? steps[0]!.id : now;
      const at = steps.findIndex((s) => s.id === last);
      const first =
        from ??
        versions.baseOf(last) ??
        (at >= 0 ? steps[at + 1]?.id : versions.before(path, versions.version(path, last))?.id);
      const [old, next] = [first, last].map((id) => id && versions.fileIn(path, steps, id));
      const moved = steps[at]?.change === "moved" && steps[at].entry === null && steps[at].other;
      // Seen from its old name, it is still there.
      const gone = moved
        ? this.store.revision(last)?.files.find((f) => f.path === moved)
        : undefined;
      const [a, b] = [old ? old.entry : undefined, next ? next.entry : gone];
      const name = b?.path ?? a?.path ?? file;
      const change: FileChange = !b
        ? { file: name, change: "deleted" }
        : !a
          ? { file: name, change: "added" }
          : a.path === name
            ? { file: name, change: "changed" }
            : { file: name, change: "moved", from: a.path };
      const isSame = a?.hash === b?.hash && change.change !== "moved";
      return {
        from: side(first ? versions.version(path, first) : null, a !== undefined && isHere(a)),
        to: side(versions.version(path, last), b !== undefined && isHere(b)),
        files: isSame ? [] : [compareFile(blobs, change, a, b)],
      };
    }
    let length = 0;
    let time = 0;
    const compared = async (changes: ChangedFile[]): Promise<FileDiff[]> => {
      const files: FileDiff[] = [];
      for (const { before: a, after: b, ...change } of changes) {
        const named: FileDiff = { ...change, sizes: [a?.size ?? null, b?.size ?? null] };
        const left = LONGEST_COMPARISON - time;
        if (length > MOST_COMPARED || left <= 0) {
          files.push(named);
          continue;
        }
        const started = performance.now();
        const diff = compareFile(blobs, change, a, b);
        time += performance.now() - started;
        // A file without text needs some room too.
        const own = (diff.hunks ?? []).flatMap((h) => h.lines).reduce((n, l) => n + l.length, 100);
        length += Math.min(own, MOST_COMPARED);
        files.push(own > MOST_COMPARED ? { ...named, why: "large" } : diff);
        await new Promise((resolve) => setImmediate(resolve));
      }
      return files;
    };
    const filesOf = (version: Version | null) =>
      (version && this.store.revision(version.id)?.files) ?? [];
    if (from === undefined) {
      const version = to === undefined ? versions.lastChange(path) : versions.version(path, to);
      if (!version) return { from: null, to: null, files: [] };
      return {
        from: side(versions.before(path, version), true),
        to: side(version, filesOf(version).every(isHere)),
        files: await compared(versions.entries(path, version)),
      };
    }
    const [before, after] = [from, now].map((id) => versions.version(path, id));
    const [old, next] = [filesOf(before!), filesOf(after!)];
    return {
      from: side(before, old.every(isHere)),
      to: side(after, next.every(isHere)),
      files: await compared(changedFiles(byPath(old), byPath(next))),
    };
  }

  /** Whoever has just written the file asks before the watcher has seen it. */
  #lookFor(path: string): void {
    const isKnown = this.store.row(path)?.deleted === 0;
    if (isKnown || !isResourcePath(path) || isSystemPath(path)) return;
    if (!this.#known) this.store.refresh(path);
    else if (fs.existsSync(join(this.store.dirOf(path), INDEX))) {
      const place = this.store.placeOf(path);
      throw new Error(`Sowuu has not taken in ${place} yet. Read its files directly`);
    }
  }

  /** Text of one file in one revision. */
  readRevision({ uri, revision, file = INDEX }: { uri: string; revision: string; file?: string }) {
    const found = this.store.revision(revision);
    if (found?.path !== pathOf(uri)) throw new Error("No such revision");
    const entry = found.files.find((f) => f.path === file);
    return entry ? (this.store.blobs.read(entry)?.toString("utf8") ?? null) : null;
  }

  /** Text of one file in the version that lost a conflict. */
  readConflict({ uri, conflict, file }: { uri: string; conflict: string; file: string }) {
    const copy = this.store.head(pathOf(uri))?.conflicts.find((c) => c.id === conflict);
    const entry = copy?.files.find((f) => f.path === file);
    return entry ? (this.store.blobs.read(entry)?.toString("utf8") ?? null) : null;
  }

  restore({
    uri,
    revision,
    actor,
    base,
  }: {
    uri: string;
    revision: string;
    actor?: string;
    base?: string;
  }): void {
    const path = contentPath(uri);
    this.store.restore(path, revision, actor ?? null, base ?? this.store.row(path)?.head);
  }

  previewUndo(request: Omit<UndoRequest, "dryRun" | "actor">): Promise<UndoResult> {
    return this.#undo({ ...request, dryRun: true });
  }

  undo(request: UndoRequest): Promise<UndoResult> {
    if (!request.dryRun && this.store.policy.mirror) throw new Error(ONLY_MIRRORS);
    return this.#undo(request);
  }

  #undo(request: UndoRequest): Promise<UndoResult> {
    const slugs = new Map(this.#devices().map((d) => [d.id, d.slug]));
    const slugOf = (id: string) =>
      id === this.store.device.id ? this.store.device.slug : (slugs.get(id) ?? id);
    return runUndo(this.store, request, this.#deviceNames(), slugOf, (paths, work) =>
      this.#eachPath(paths, work),
    );
  }

  /** Brings back one file from a version, under the name given. Nothing else changes. */
  async restoreFile({
    uri,
    file,
    revision,
    actor,
    base,
  }: {
    uri: string;
    file: string;
    revision: string;
    actor?: string;
    base?: string;
  }): Promise<{ file: string; was: string; time: number; changed: boolean }> {
    const path = contentPath(uri);
    if (this.store.policy.mirror) throw new Error(ONLY_MIRRORS);
    const seen = base ?? this.store.row(path)?.head;
    await this.#lookAtVersions(path);
    const head = this.store.head(path);
    if (!head || head.deleted) throw new Error("The resource is deleted. Bring it back first.");
    if (head.kind !== "authored") throw new Error(READ_ONLY);
    const { versions } = this.store;
    const steps = this.#stepsOf(path, file);
    const latest = steps[0]!;
    if (!seen || (seen !== head.id && latest.seq > versions.version(path, seen).seq)) {
      throw new Error(PROBLEMS.stale);
    }
    const old = versions.fileIn(path, steps, revision);
    if (!old) throw new Error(`${file} is not in this version`);
    const { seq, time } = versions.version(path, revision);
    if (latest.change === "moved" && !latest.entry) throw new Error(PROBLEMS.moved);
    // A move continues one history. A new occupant of the same path starts another.
    for (const step of steps) {
      if (step.seq <= seq) break;
      if (step.change === "added" || (step !== latest && !step.entry && !step.deleted)) {
        throw new Error(PROBLEMS.reused);
      }
    }
    const spelling = spellingOf(head.files.map((f) => f.path));
    const name = spell(latest.file, (key, segment) => spelling.get(key) ?? segment);
    if (this.store.blobs.missing(old.entry).length) {
      await this.#readyForSync();
      const runner = this.#runnerFor(path);
      if (runner)
        await runner.exclusively(async () => {
          const { newer, lacking } = await runner.space.fetchContent(head, [old.entry]);
          if (newer) throw new Error(PROBLEMS.newer);
          if (lacking.length) throw new Error(PROBLEMS.unavailable);
        });
    }
    const next = this.store.restoreFile(path, name, old.entry, revision, actor ?? null, head);
    return { file: name, was: old.file, time, changed: next.id !== head.id };
  }

  /**
   * Creates or replaces files of a resource the user writes. Other files stay as they are. With
   * `base`, the revision the text was written on, changes made since then are kept or refused.
   */
  write({
    uri,
    files,
    base,
    actor,
  }: {
    uri: string;
    files: SentFiles;
    base?: string | null;
    actor?: string;
  }) {
    const path = contentPath(uri);
    if (this.store.policy.mirror) throw new Error(ONLY_MIRRORS);
    const revision = this.store.put(
      path,
      (head) => {
        if (base === null && head && !head.deleted)
          throw new Error("The page has changed again. Look at it first");
        if (head && !head.deleted && head.kind !== "authored") {
          throw new Error(READ_ONLY);
        }
        const started = base ? this.store.revision(base) : null;
        // Whoever continues a text that was deleted meanwhile keeps its attachments too.
        const current = head?.deleted && started?.path === path ? started : head;
        const written = decodeFiles(files);
        const mine = files[INDEX];
        if (base && typeof mine === "string" && head && !head.deleted && head.id !== base) {
          const versions = [base, head.id].map((id) => this.readRevision({ uri, revision: id }));
          const [from, theirs] = versions;
          const merged = from == null || theirs == null ? null : mergeDocument(from, mine, theirs);
          if (merged === null) throw new Error("It changed meanwhile, in the same lines");
          written[INDEX] = merged;
        }
        return {
          ...Object.fromEntries((current?.files ?? []).map((f) => [f.path, f])),
          ...written,
        };
      },
      { actor: actor ?? null },
    );
    return { uri: uriOf(path), dir: this.store.placeOf(path), revision: revision.id };
  }

  /** Returns the version from before, for `restore`. */
  remove({ uri, actor }: { uri: string; actor?: string }): { revision: string | null } {
    return { revision: this.store.delete(contentPath(uri), actor ?? null)?.parent ?? null };
  }

  /**
   * Deletes many at once. No source brings them back. Returns the addresses of those that were still
   * there, for undoing it.
   */
  async removeAll({
    uris,
    actor,
  }: {
    uris: string[];
    actor?: string;
  }): Promise<{ uris: string[] }> {
    const removed: string[] = [];
    await this.#eachPath(uris.map(contentPath), (path) => {
      if (this.store.delete(path, actor ?? null)) removed.push(uriOf(path));
    });
    return { uris: removed };
  }

  /** What the user deleted. `waiting` counts what returns when its source is collected again. */
  deleted({ limit = 200, ...filter }: DeletedRequest & { limit?: number } = {}) {
    return this.store.deleted({ limit, ...filter });
  }

  /** The addresses of all that `deleted` would list without a limit. */
  deletedAddresses(filter: DeletedRequest = {}): string[] {
    return this.store.deletedPaths(filter, true).map(uriOf);
  }

  /** Brings back deleted resources: those with these addresses, and all that were deleted below them. */
  async undelete({ uris, actor }: { uris: string[]; actor?: string }): Promise<Undeleted> {
    const result: Undeleted = { restored: 0, waiting: 0, lost: 0 };
    const paths = new Set(
      uris.map(contentPath).flatMap((path) => {
        const row = this.store.row(path);
        return row ? (row.deleted ? [path] : []) : this.store.deletedPaths({ prefix: path });
      }),
    );
    await this.#eachPath([...paths], (path) => {
      const head = this.store.head(path)!;
      // Another device may still have it. A source certainly can.
      const canReturn = head.kind === "synced" || this.#hasOtherDevices();
      const here = this.store.lastContent(path);
      // This device can have been away before the last change. Whoever asks once more gets what is here.
      const isOlder = here !== null && wasDeletedAs(here, head) === false;
      const last = isOlder && canReturn && !isWanted(head) ? null : here;
      if (last) this.store.restore(path, last.id, actor ?? null);
      else this.store.letReturn(path, actor ?? null);
      result[last ? "restored" : canReturn ? "waiting" : "lost"]++;
    });
    return result;
  }

  #hasOtherDevices(): boolean {
    return this.#devices().length > 1;
  }

  collected(request: CollectedRequest): Collected {
    const { items, removed } = this.#collectedItems(request);
    const has = ({ extension, source }: SubscriptionInfo) =>
      items.filter((i) => i.extension === extension && i.source === source);
    const byName = new Map<string, Collected["collectedBy"][number]>();
    for (const subscription of this.listSubscriptions()) {
      const { id, title, values, enabled, blocked, collectors } = subscription;
      const theirs = has(subscription);
      if (id === removed || !enabled || blocked === "off" || theirs.length === 0) continue;
      const isTheirs = (collector: Collector) =>
        theirs.some(({ path }) => collectsAt(subscription, collector, path));
      const names = collectors.filter(isTheirs).map((c) => c.name ?? c.id);
      if (names.length === 0) continue;
      const name = JSON.stringify([title, values]);
      const known = byName.get(name)?.devices ?? [];
      byName.set(name, { title, values, devices: [...new Set([...known, ...names])] });
    }
    return {
      count: items.length,
      bytes: items.reduce((sum, { bytes }) => sum + bytes, 0),
      gone: items.filter(({ gone }) => gone).length,
      collectedBy: [...byName.values()],
      onlyHere: this.#config.receiveOnly,
    };
  }

  #collectedItems(request: CollectedRequest): { items: CollectedItem[]; removed?: string } {
    if ("prefix" in request) {
      return { items: this.store.collected({ prefix: contentPath(request.prefix) }) };
    }
    const id = request.subscription;
    const all = this.subscriptions.list();
    const found = all.find((s) => s.id === id);
    if (!found) throw new Error("No such entry");
    const { extension, source } = found;
    if (all.some((s) => s.id !== id && s.extension === extension && s.source === source)) {
      throw new Error(
        "Another entry collects from the same source, and nobody can tell what came from which",
      );
    }
    return { items: this.store.collected({ extension, source }), removed: id };
  }

  /**
   * Deletes what sources brought in, on all devices. When a source is collected again, it brings back
   * what it still has. What the user deleted before that stays away.
   */
  async clear(request: { prefix: string; actor?: string }): Promise<{ count: number }> {
    const { items } = this.#collectedItems(request);
    return this.#clear(items, request.actor);
  }

  async #clear(items: CollectedItem[], actor?: string): Promise<{ count: number }> {
    await this.#eachPath(
      items.map(({ path }) => path),
      (path) => this.store.delete(path, actor ?? null, { mayReturn: true }),
    );
    return { count: items.length };
  }

  /** Lets other work go on in between, because there can be thousands of them. */
  async #eachPath(paths: string[], work: (path: string) => void): Promise<void> {
    let pauseAt = Date.now() + 15;
    for (const path of paths) {
      if (this.#state === "stopping") throw new Error(NOT_RUNNING);
      work(path);
      if (Date.now() < pauseAt) continue;
      await new Promise((resolve) => setImmediate(resolve));
      pauseAt = Date.now() + 15;
    }
    this.store.flush();
  }

  resolve(request: {
    uri: string;
    conflict: string;
    use: "current" | "copy";
    actor?: string;
  }): void {
    const { uri, conflict, use, actor } = request;
    this.store.resolveConflict(contentPath(uri), conflict, use, actor ?? null);
    this.events.emit("status");
  }

  /** Downloads attachments that this device skipped because of their size. */
  async fetch({ uri }: { uri: string }): Promise<void> {
    await this.#readyForSync();
    const path = pathOf(uri);
    const head = this.store.head(path);
    if (!head) throw new Error("No such resource");
    this.store.pin(path);
    const runner = this.#runnerFor(path);
    if (runner)
      await runner.exclusively(async () => {
        const current = this.store.head(path);
        if (!current) return;
        const { lacking, newer } = await runner.space.fetchContent(current);
        if (newer) throw new Error(PROBLEMS.newer);
        if (lacking.length > 0) throw new Error(PROBLEMS.unavailable);
      });
    this.store.refresh(path);
  }

  async createIndex({ path, text, name }: { path: string; text: string; name?: string }) {
    await this.extensions.started();
    if (name !== undefined) {
      const folder = folderName(name) || randomId(6);
      const page = this.store.create(path, folder, { [INDEX]: text }, "desktop");
      return { uri: uriOf(page.path) };
    }
    await this.scan();
    this.store.createIndex(path, text);
    await this.scan();
    return { uri: uriOf(path) };
  }

  async scan({ confirmDeletions }: { confirmDeletions?: boolean } = {}): Promise<void> {
    await this.store.scan({ confirmDeletions });
    this.store.flush();
    this.events.emit("status");
  }

  restoreMissing(): void {
    this.store.restoreMissing();
    this.events.emit("status");
  }

  async storage(): Promise<Storage> {
    const [files, history, ...database] = await Promise.all(
      [
        this.store.root,
        join(this.home, "blobs"),
        ...["state.db", "state.db-wal"].map((name) => join(this.home, name)),
      ].map(sizeOf),
    );
    const servers = [...this.#spaces.values()].map(async ({ space }) => ({
      server: space.membership.server,
      usage: await space.usage().catch(() => null),
    }));
    return {
      files: files!,
      history: history!,
      database: database.reduce((sum, size) => sum + size, 0),
      servers: await Promise.all(servers),
    };
  }

  // Extensions

  listExtensions() {
    const others = [...this.#others().values()];
    return this.extensions.list().map((extension) => ({
      ...extension,
      processorsOn: extension.processorsOn && this.#present(extension.processorsOn),
      elsewhere: others.flatMap(({ name, extensions }): Elsewhere[] => {
        const trouble = extensions[extension.id];
        return trouble ? [{ device: name, ...trouble }] : [];
      }),
    }));
  }
  inspectExtension({ source }: { source: string }) {
    return this.extensions.inspect(source);
  }
  cancelExtension({ token }: { token: string }): void {
    this.extensions.cancel(token);
  }
  installExtension({ token }: { token: string }) {
    return this.extensions.install(token);
  }
  findExtensionUpdate({ id }: { id: string }) {
    return this.extensions.findUpdate(id);
  }
  /** On all devices. */
  enableExtension({ id, enabled }: { id: string; enabled: boolean }) {
    return this.extensions.setEnabled(id, enabled);
  }
  async removeExtension({ id }: { id: string }): Promise<{ id: string; removed: number }> {
    const origin = this.extensions.list().find((e) => e.id === id)?.origin;
    await this.extensions.remove(id);
    this.processors.forget(id);
    const stillPresent = this.extensions.list().some((e) => e.id === id);
    let removed = 0;
    if (!stillPresent) {
      const here = this.store.device.id;
      for (const sub of this.subscriptions.list()) {
        if (sub.extension !== id) continue;
        if (
          origin === "local" &&
          Array.isArray(sub.devices) &&
          sub.devices.some((d) => d !== here)
        ) {
          this.subscriptions.assign(
            sub.id,
            sub.devices.filter((d) => d !== here),
            this.#devices().map((d) => d.id),
          );
        } else {
          this.subscriptions.remove(sub.id);
        }
        removed++;
      }
    }
    return { id, removed };
  }
  /** Chooses the device that runs the extension's processors. */
  processOn({ id, device }: { id: string; device: string }) {
    this.#assertKnown([device]);
    return this.extensions.processOn(id, device);
  }
  reloadExtension({ id }: { id: string }) {
    return this.extensions.reload(id);
  }

  // Skills and their scripts

  /** Instructions for agents from the extensions, with the file in the context directory. */
  async skills() {
    await this.extensions.started();
    const titles = new Map(this.extensions.list().map(({ id, title }) => [id, title]));
    return [...this.extensions.skills()].flatMap(([id, skill]) => {
      if (!skill) return [];
      const files = filesOfSkill(skill.dir);
      const { description, owns } = skill;
      const dir = this.#skills.dirOf(id);
      return [{ id, title: titles.get(id) ?? id, description, owns, dir, files }];
    });
  }

  /** Non-text file types that active extractors can read on this device. */
  async readableFiles() {
    await this.extensions.started();
    return this.extractors.readable();
  }

  /**
   * Prepares a script of a skill for one run. The place of the file says which extension it belongs to:
   * the copy in the context directory, or the directory in which its author works on it.
   */
  async openScript({ file }: { file: string }) {
    const find = () =>
      [...this.extensions.skills()].find(
        ([id, found]) =>
          pathBelow(this.#skills.dirOf(id), file) || (found && pathBelow(found.dir, file)),
      );
    let owner = find();
    if (!owner) {
      await this.extensions.started();
      owner = find();
    }
    if (owner) {
      const [id] = owner;
      const copy = this.#skills.dirOf(id);
      const inCopy = pathBelow(copy, file);
      const extension = await this.extensions.whenReady(id);
      const { skill } = extension;
      const path = inCopy ?? (skill && pathBelow(skill.dir, file));
      if (!skill || !path || !filesOfSkill(skill.dir).includes(path)) {
        throw new Error(`${path ?? file} is not a part of the skill of "${id}"`);
      }
      if (inCopy) this.#checkCopy(id, skill);
      const bundle = await extension.script(skill, path, !this.#known);
      return { id, bundle, device: extension.device, skillDir: inCopy ? copy : skill.dir };
    }
    throw new Error(
      `${file} does not belong to the skill of an extension. Scripts are in ${this.store.placeOf(`${SKILLS}/<extension>`)}`,
    );
  }

  /** What somebody reads in the copy and what runs must be the same. */
  #checkCopy(id: string, skill: Skill): void {
    if (this.#known)
      return this.#skills.assertOriginal(id, skill, new Set(this.extensions.skills().keys()));
    const { edited, old } = this.#skills.write(id, skill);
    const again = "Nothing was run. Read the skill again before you run it";
    const dir = this.#skills.dirOf(id);
    if (edited.length > 0) {
      throw new Error(
        `Somebody had changed ${edited.join(", ")} in ${dir}. The original is back, and the edit is in ` +
          `saved-edits. ${again}`,
      );
    }
    if (old.length > 0) {
      throw new Error(`${old.join(", ")} in ${dir} was not up to date, and is now. ${again}`);
    }
  }

  /** What a script asks for. It reads as the other code of its extension does, and changes only what is its own. */
  async answerScript({ id, method, params }: { id: string; method: string; params: unknown }) {
    const { host, package: found } = await this.extensions.whenReady(id);
    const check = (path: string) => {
      if (found.manifest.owns.some((own) => isWithin(path, own))) return;
      throw new Error(
        `"${path}" does not belong to "${id}". Use \`resources.write\` for other content`,
      );
    };
    const checkUri = (uri: string) => check(pathOf(uri).split("/").slice(1).join("/"));
    const api: ScriptApi = {
      localDir: () => host.localDir(),
      secret: (name) => host.secret(name),
      setting: (name) => host.setting(name),
      list: (prefix) => host.list(prefix),
      read: (uri) => {
        this.#lookFor(pathOf(uri));
        return host.read(uri);
      },
      search: (call) => host.search(call),
      changesSince: (call) => host.changesSince(call),
      create: ({ type, content: { files = {}, ...content }, actor }) => {
        check(type);
        return this.actions.create(type, { ...content, files: decodeFiles(files) }, actor);
      },
      write: (call) => {
        const path = pathOf(call.uri).split("/").slice(1).join("/");
        const owner = this.extensions
          .list()
          .find((e) => e.id !== id && e.owns.some((own) => isWithin(path, own)));
        if (!owner) return this.write(call);
        throw new Error(
          `"${path}" belongs to the extension "${owner.id}". Change it with the scripts of its skill`,
        );
      },
      latest: async (call) => {
        checkUri(call.uri);
        return this.actions.latest(call);
      },
      change: async ({ result: { files = {}, ...result }, ...call }) => {
        checkUri(call.uri);
        return this.actions.change({ ...call, result: { ...result, files: decodeFiles(files) } });
      },
      reminds: ({ uri }) => this.#willRemind(uri),
    };
    if (!Object.hasOwn(api, method)) throw new Error(`Unknown method: ${method}`);
    return api[method as keyof ScriptApi](params as never);
  }

  /** Tries everything the extension offers. Only for a trial space, because it writes resources. */
  async checkExtension({ id }: { id: string }) {
    await this.extensions.waitReady();
    const { store, extensions: manager, subscriptions, processors } = this;
    return checkExtension(id, { store, manager, subscriptions, processors });
  }
  async extensionUi({ id }: { id: string }) {
    if (!this.extensions.get(id)) await this.extensions.started();
    return this.extensions.ui(id);
  }

  /** Changes some settings of an extension. An empty value goes back to the default. */
  configureExtension({ id, values }: { id: string; values: Values }) {
    return this.extensions.configure(id, values);
  }

  /** Stores a credential for an extension on this device only. `null` removes it. */
  async setSecret(request: { extension: string; name: string; value: string | null }) {
    const { extension, name, value } = request;
    this.secrets.set(`extension:${extension}:${name}`, value);
    await this.extensions.reload(extension);
  }
  listSecrets({ extension }: { extension: string }): string[] {
    return this.secrets.names(`extension:${extension}:`);
  }

  /** `complete` waits for extensions that are still starting. */
  async sources({ complete = false }: { complete?: boolean } = {}) {
    if (complete) await this.extensions.started();
    return this.subscriptions.sources();
  }
  listSubscriptions(): ListedSubscription[] {
    if (this.#known) return this.#known.subscriptions;
    return this.subscriptions.list().map((s) => this.#listed(s));
  }

  #listed(s: SubscriptionInfo): ListedSubscription {
    // A destination can itself grant access to the messages.
    const params = s.notifies ? { shows: s.params.shows ?? "title" } : s.params;
    const goneDevices = this.#goneDevices(s);
    return {
      ...s,
      params,
      summary: summaryOf(
        this.subscriptions.sentencesOf(s),
        params,
        (v) => this.#titleFor(v),
        this.subscriptions.fieldsOf(s),
      ),
      values: s.notifies ? [] : this.#inWords(s, s.params),
      collectors: this.#collectors(s),
      ...(goneDevices.length > 0 && { goneDevices }),
    };
  }

  #goneDevices(subscription: SubscriptionInfo): string[] {
    if (subscription.devices === "all") return [];
    const stored = this.#reports.others();
    return subscription.devices.flatMap((device) => {
      if (device === this.store.device.id || this.#present(device) !== NOBODY) return [];
      return [stored.get(device)?.name ?? device];
    });
  }

  /** What tells one subscription from another: the short texts among its parameters, with titles instead of addresses. */
  #inWords(subscription: SubscriptionInfo, params: Values): string[] {
    const fields = this.subscriptions.fieldsOf(subscription);
    const texts = Object.entries(params).filter(
      (entry): entry is [string, string] =>
        typeof entry[1] === "string" &&
        entry[1] !== "" &&
        !/[\r\n]/.test(entry[1]) &&
        fields[entry[0]]?.type !== "text",
    );
    // What a title stands for says more than a time or an option, so it comes first.
    const linked = texts.filter(([, value]) => value.startsWith(URI_PREFIX));
    const plain = texts.filter(([, value]) => !value.startsWith(URI_PREFIX));
    return [...linked, ...plain].map(([, value]) => this.#titleFor(value));
  }

  /** The title instead of an address, and any other text as it is. */
  #titleFor(value: string): string {
    if (!value.startsWith(URI_PREFIX)) return value;
    return this.store.row(linkPath(value) ?? "")?.title || value;
  }

  #collectors(subscription: SubscriptionInfo): Collector[] {
    const { id, devices, except, leaving } = subscription;
    const others = this.#others();
    const chosen =
      devices === "all"
        ? this.#devices().flatMap((d) => (except.includes(d.id) ? [] : [d.id]))
        : [...new Set([...devices, ...leaving])];
    return chosen.flatMap((device): Collector[] => {
      const here = device === this.store.device.id;
      if (!here && this.#present(device) === NOBODY) return [];
      const report = others.get(device);
      const quiet = report?.quiet[id];
      const told = report?.subscriptions[id];
      // It has not heard yet that somebody approved what it offers.
      const entries = told?.offer ? Object.entries(told.offer) : [];
      const isApproved =
        entries.length > 0 && entries.every(([name, v]) => sameJson(subscription.params[name], v));
      const theirs = isApproved ? undefined : told;
      // It has not heard yet that somebody resumed the source.
      const isBehind = quiet?.kind === "paused" && subscription.enabled;
      const space = this.#spaces.get("personal")?.space;
      const long = Math.max(86_400_000, 2 * subscription.interval * 1000);
      const lastSeen = space?.unseenSince(device, long);
      // An older Sowuu there would not use them.
      const params = here || report?.slug ? this.subscriptions.ownParams(id, device) : {};
      return [
        {
          id: device,
          name: here ? this.store.device.name : (report?.name ?? null),
          slug: here ? this.store.device.slug : (report?.slug ?? null),
          here,
          params,
          values: this.#inWords(subscription, params),
          leaving: devices !== "all" && !devices.includes(device),
          trouble: here ? this.#troubleOf(subscription) : (theirs ?? null),
          stopped: here
            ? this.#stoppedHere(subscription)
            : (theirs ??
              (lastSeen ? { kind: "unseen", lastSeen } : null) ??
              (isBehind ? undefined : quiet) ??
              null),
          away: (!here && space?.unseenSince(device, AWAY)) || null,
        },
      ];
    });
  }

  /** Active peers in this space whose reports predate format 2, when this device has format-2 content. */
  #olderFormatDevices(): { id: string; name: string }[] {
    if (!this.store.hasNewerFormat("personal")) return [];
    this.#hadNewerFormat = true;
    return [...this.#others()]
      .filter(([, report]) => !report.left && !report.canPause)
      .map(([id, report]) => ({ id, name: report.name }))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  /** This device and the others that the user can choose. It works without a connection. */
  #devices(): KnownDevice[] {
    const { id, name, slug } = this.store.device;
    const others = [...this.#others()].filter(([, { left }]) => !left);
    return [
      { id, name, slug, here: true, zone: this.#zone || null },
      ...others.map(([id, { name, slug = null, clockZone, zone }]) => ({
        id,
        name,
        slug,
        here: false,
        zone: clockZone ?? zone?.name ?? null,
      })),
    ];
  }

  #assertKnown(devices: string[]): void {
    const known = this.#devices().map(({ id }) => id);
    const stranger = devices.find((id) => !known.includes(id));
    if (stranger) throw new Error(`There is no device "${stranger}"`);
  }

  /** What the other devices said last. Without a connection it would only get older. */
  #others(): Map<string, DeviceReport> {
    return (this.#known?.connections.length ?? this.#spaces.size) > 0
      ? this.#reports.others()
      : new Map();
  }

  #zones() {
    const others = [...this.#others().values()].map(({ zone }) => zone);
    const { db } = this.store;
    const own = db.kv<Zone>("zone");
    const same = db.kv<Zone>("sameZone");
    return { own, same, ordered: newestFirst([own, ...others, same]) };
  }

  /** The latest name this version of Node.js understands. */
  #latestZone(ordered = this.#zones().ordered): string | undefined {
    for (const zone of ordered) {
      const name = zoneName(zone.name);
      if (name) return name;
    }
  }

  /** Of the app that was used last. A device from before an update does not say it. */
  get #language(): string {
    return (
      this.#zones().ordered.find(({ language }) => language)?.language ??
      Intl.DateTimeFormat().resolvedOptions().locale
    );
  }

  /** Somebody uses the app on this device. */
  here({ zone, language }: { zone: string; language?: string }): void {
    const name = zoneName(zone);
    if (!name) return;
    // A newer device may know a name that we do not. Our turn still comes after its turn.
    const {
      own,
      same,
      ordered: [latest],
    } = this.#zones();
    const { db } = this.store;
    if (latest && name === zoneName(latest.name) && language === latest.language) {
      // Remember a journey locally even when another computer already said it.
      if (latest !== own && (same?.turn !== latest.turn || same.name !== latest.name)) {
        db.setKv("sameZone", latest);
      }
      return;
    }
    db.setKv("zone", { name, turn: (latest?.turn ?? 0) + 1, language } satisfies Zone);
    this.#followZone();
    this.events.emit("status");
  }

  /**
   * A time without a zone means the one where the person is, also on a server that runs on UTC. Everything that reads
   * or writes dates uses the zone of its process.
   */
  #followZone(): void {
    if (this.#ownZone === undefined) return;
    const { ordered, same } = this.#zones();
    // If the other report disappeared, ours is the only record of that visit.
    if (same && ordered[0] === same) {
      this.store.db.setKv("zone", same);
      this.#reports.touch();
    }
    const zone = this.#latestZone(ordered) ?? this.#ownZone;
    if (zone === this.#zone) return;
    this.#zone = zone;
    setZone(zone);
    this.extensions.setZone(zone);
    // At the start, they are as this device wrote them in the same zone.
    if (this.#state !== "running") return;
    this.store.refreshLists();
    this.events.emit("change", []);
  }

  /** Whoever stopped syncing does nothing for the others any more. */
  #present(device: string): string {
    if (device === EACH || device === this.store.device.id) return device;
    if ((this.#known?.connections.length ?? this.#spaces.size) === 0) return NOBODY;
    return this.#others().get(device)?.left ? NOBODY : device;
  }

  /** The furthest another device of this person has looked at the Overview. */
  #otherLooked(): { time: number | null; seq: number } | null {
    const now = Date.now();
    let best: { seq: number; time: number | null } | null = null;
    for (const { looked } of this.#others().values()) {
      if (!looked || !this.#hasPlace(looked.seq, looked.mark)) continue;
      // A remote clock ahead of this device must not hide missed deadlines or show a future time.
      const time = looked.time <= now ? looked.time : null;
      if (
        !best ||
        looked.seq > best.seq ||
        (looked.seq === best.seq && time !== null && (best.time === null || time > best.time))
      ) {
        best = { seq: looked.seq, time };
      }
    }
    return best;
  }

  /** What does not work here, for the other devices. */
  #report(): DeviceReport {
    const { name, slug } = this.store.device;
    const savedLooked = this.store.db.kv<Looked>("looked");
    const report: DeviceReport = {
      name,
      slug,
      platform: process.platform,
      version: VERSION,
      canPause: true,
      left: false,
      extensions: {},
      subscriptions: {},
      quiet: {},
      note: this.#agentNote.report,
      zone: this.store.db.kv<Zone>("zone"),
      clockZone: this.#zone || undefined,
      notified: this.#notifications.own,
      extract: this.extractors.capabilities(),
      looked:
        savedLooked && this.#hasPlace(savedLooked.seq, savedLooked.mark) ? savedLooked : undefined,
      diskFull: this.store.problems().some((p) => p.message === PROBLEMS.full) || undefined,
    };
    const said = (message: string | null) => (message ? { message } : {});
    for (const { id, error, state } of this.extensions.list()) {
      if (state === "failed") report.extensions[id] = { kind: state, ...said(error) };
    }
    for (const { extension, error, unavailable } of this.processors.troubles()) {
      report.extensions[extension] = {
        kind: unavailable ? "unavailable" : "error",
        message: error,
      };
    }
    for (const subscription of this.subscriptions.list()) {
      const stopped = this.#stoppedHere(subscription);
      if (!stopped) continue;
      const isTrouble = this.#troubleOf(subscription) !== null;
      // A local command can refer to a different file on another device.
      if (stopped.hint)
        stopped.hint = "Run `sowuu auto ls` on the collecting device for the next step.";
      report[isTrouble ? "subscriptions" : "quiet"][subscription.id] = stopped;
    }
    return report;
  }

  /** Why this device brings in nothing new from a source that it should collect. */
  #stoppedHere({ enabled, here, blocked, notifies, state }: SubscriptionInfo): Trouble | null {
    if (!here) return null;
    const since = blocked === "missing" || !state.lastSuccess ? {} : { since: state.lastSuccess };
    if (!enabled) return { kind: "paused", ...since };
    if (blocked) return { kind: blocked, ...since };
    if (state.error === null || !hasFailed(state)) return null;
    const kind = state.unavailable ? "unavailable" : state.forAgent ? "agent" : "error";
    const { error, hint, offer, failedSince } = state;
    return {
      kind,
      ...(error && { message: error }),
      ...since,
      ...(kind === "agent" && failedSince && { failedSince }),
      ...(!notifies && state.lastSuccess === null && { neverSucceeded: true }),
      ...(hint && { hint }),
      ...(offer && { offer }),
    };
  }

  /** The same, if only the user can repair it. */
  #troubleOf(subscription: SubscriptionInfo): Trouble | null {
    const stopped = this.#stoppedHere(subscription);
    // Turning something off is a decision, and agent-only repairs wait for the next agent instead.
    if (!stopped || stopped.kind === "paused" || stopped.kind === "off" || stopped.kind === "agent")
      return null;
    // One failure often passes by itself, such as a lost connection.
    return stopped.kind === "error" && subscription.state.failures < 2 ? null : stopped;
  }

  #needs() {
    const others = this.#others();
    const needs: Need[] = [];
    const retrying: Need[] = [];
    const unseen: Need[] = [];
    const forAgent: Need[] = [];
    if (this.loginShellFailed) {
      needs.push({
        subject: "device",
        id: "shell",
        title: "Background process",
        device: null,
        kind: "unavailable",
        message:
          "Sowuu started without the login shell’s settings. Check the shell and run `sowuu daemon restart`.",
      });
    }
    const disk = (id: string, title: string, device: string | null) =>
      needs.push({
        subject: "device",
        id,
        title,
        device,
        kind: "unavailable",
        message: PROBLEMS.full,
      });
    if (this.#reports.diskFull && !this.store.problems().some((p) => p.message === PROBLEMS.full))
      disk("disk", "This device", null);
    for (const [id, o] of others) if (!o.left && o.diskFull) disk(`disk:${id}`, o.name, o.name);
    const processing = this.processors.troubles();
    for (const { id, title, processorsOn } of this.extensions.list()) {
      if (!processorsOn) continue;
      const about = { subject: "extension", id, title } as const;
      const device = processorsOn === EACH ? EACH : this.#present(processorsOn);
      if (device === NOBODY) needs.push({ ...about, device: null, kind: "nobody" });
      const mine = processing.find((p) => p.extension === id);
      if (mine) {
        const kind = mine.unavailable ? "unavailable" : "error";
        needs.push({ ...about, device: null, kind, message: mine.error });
      }
      const other = others.get(device);
      const theirs = other?.extensions[id];
      if (other && theirs) needs.push({ ...about, device: other.name, ...theirs });
    }
    const reported = new Set<string>();
    for (const subscription of this.listSubscriptions()) {
      const { id, title, values, enabled, devices, collectors, extension, notifies } = subscription;
      if (!enabled) continue;
      const about = { subject: "subscription", id, title, values } as const;
      if (collectors.length === 0) {
        const gone = subscription.goneDevices;
        needs.push({
          ...about,
          device: null,
          kind: "nobody",
          ...(gone?.length && {
            message: gone.length === 1 ? `${gone[0]} is gone` : `${gone.join(", ")} are gone`,
          }),
        });
      }
      const noneWorking = collectors.every((c) => c.stopped);
      for (const { name, here, leaving, trouble, stopped } of collectors) {
        if (leaving) continue;
        const device = here ? null : name;
        // Nothing here is old because of it.
        if (!trouble && notifies) continue;
        if (!trouble && stopped?.kind === "agent") {
          forAgent.push({ ...about, device, ...stopped });
          continue;
        }
        if (!trouble && stopped?.kind === "error") retrying.push({ ...about, device, ...stopped });
        if (noneWorking && stopped?.kind === "unseen")
          unseen.push({ ...about, device, ...stopped });
        // Each device has its own data here, and one that has none is no problem.
        if (!trouble || (devices === "all" && trouble.kind !== "error")) continue;
        if (here && trouble.kind === "failed") reported.add(extension);
        needs.push({ ...about, device, ...trouble });
      }
    }
    for (const { id, title, state, error } of this.extensions.list()) {
      if (state !== "failed" || reported.has(id)) continue;
      const said = error === null ? {} : { message: error };
      needs.push({ subject: "extension", id, title, device: null, kind: "failed", ...said });
    }
    return { needs, retrying, unseen, forAgent };
  }
  /** `devices` are the IDs of those that collect it. This one unless said otherwise. */
  async subscribe(request: Parameters<Subscriptions["add"]>[0]) {
    this.#assertKnown([...(request.devices ?? []), ...Object.keys(request.deviceParams ?? {})]);
    if (!this.extensions.get(request.extension)) await this.extensions.started();
    return this.#listed(this.subscriptions.add(request));
  }
  /** `devices` are the IDs of those that collect it from now on. */
  updateSubscription(request: {
    id: string;
    enabled?: boolean;
    /** Undo only the pause that returned this revision. */
    undo?: string;
    interval?: number;
    devices?: string[];
    /** Those that change. An empty value goes back to the default. `perDevice` ones apply on `devices`, or else here. */
    params?: Values;
    /** `perDevice` ones by the ID of the device. */
    deviceParams?: Record<string, Values>;
  }): string | null {
    const { id, devices, ...change } = request;
    this.#assertKnown([...(devices ?? []), ...Object.keys(change.deviceParams ?? {})]);
    const pause = this.subscriptions.update(id, { ...change, devices });
    if (devices) {
      const known = this.#devices().map((device) => device.id);
      this.subscriptions.assign(id, devices, known);
    }
    return pause;
  }
  /** With `clear`, what it brought in goes too, on all devices. Returns how much that was. */
  async unsubscribe(request: {
    id: string;
    clear?: boolean;
    actor?: string;
  }): Promise<{ cleared: number; leftBehind?: LeftBehind }> {
    const { id, clear = false, actor } = request;
    const items = clear ? this.#collectedItems({ subscription: id }).items : [];
    const sub = this.subscriptions.list().find((s) => s.id === id);
    let leftBehind: LeftBehind | undefined;
    if (sub?.here) {
      if (this.extensions.whyNot(sub.extension) === "starting") await this.extensions.started();
      const dataDir = join(fs.realpathSync.native(this.home), "extension-data", sub.extension);
      const why = this.extensions.whyNot(sub.extension);
      if (why === "missing" || why === "off" || why === "failed") {
        if (fs.existsSync(dataDir)) leftBehind = { dir: dataDir, reason: why };
      } else if (this.subscriptions.hasLocal(sub)) {
        try {
          await this.subscriptions.forgetLocal(id);
        } catch (error) {
          leftBehind = { dir: dataDir, error: describeError(error) };
        }
      }
    }
    this.subscriptions.remove(id);
    const cleared = (await this.#clear(items, actor)).count;
    return { cleared, ...(leftBehind && { leftBehind }) };
  }
  async sourceLocal({ id }: { id: string }): Promise<string[]> {
    return this.subscriptions.describeLocal(id);
  }
  async forgetSourceLocal({ id }: { id: string }): Promise<void> {
    await this.subscriptions.forgetLocal(id);
    const sub = this.listSubscriptions().find((s) => s.id === id);
    if (sub?.enabled && sub.collectors.length === 1 && sub.collectors[0]!.here) {
      this.subscriptions.update(id, { enabled: false });
    }
    this.events.emit("status");
  }
  async runSubscription({ id }: { id: string }) {
    await this.extensions.waitReady();
    return this.subscriptions.run(id);
  }

  /**
   * What the types say about the date that matters. It is remembered, so that lists keep their order, and nobody
   * has to wait, while an extension starts or cannot start.
   */
  dates(): TypeDates {
    return (this.#dates ??= this.store.db.kv<TypeDates>("dates") ?? []);
  }

  #rememberDates(): void {
    const on = this.extensions.skills();
    const dates = [
      ...this.actions.types().map(({ extension, id, date }) => ({ extension, id, date })),
      ...this.dates().filter(({ extension }) => on.get(extension) === null),
    ].sort((a, b) => (a.id < b.id ? -1 : 1));
    if (JSON.stringify(dates) === JSON.stringify(this.dates())) return;
    this.#dates = dates;
    this.store.db.setKv("dates", dates);
    this.store.refreshLists();
  }

  /** Names of types, also of those whose extension is off. What is on comes first. */
  knownTypes(): Pick<TypeInfo, "id" | "title" | "plural">[] {
    return [...this.actions.types(), ...this.extensions.idleTypes()].map(
      ({ id, title, plural }) => ({ id, title, plural }),
    );
  }

  /** `complete` waits for extensions that are still starting. */
  async types({ complete = false }: { complete?: boolean } = {}) {
    if (complete) await this.extensions.started();
    return this.actions.types();
  }
  act(request: Parameters<Actions["act"]>[0]) {
    return this.actions.act(request);
  }

  // What agents know about the user

  agents(): KnowingAgents {
    const page = this.#agentNote.describe();
    const others = this.#others();
    const devices = this.#devices().map((device): KnowingDevice => {
      const on = this.#agentNote.isOn(device.id);
      const report = device.here ? this.#agentNote.report : others.get(device.id)?.note;
      const agents = Object.entries(report?.agents ?? {}).map(([id, agent]) => ({ id, ...agent }));
      const wanted = on ? this.#agentNote.revision : null;
      const state = !report ? "unknown" : report.revision === wanted ? "current" : "older";
      return { ...device, on, state, agents };
    });
    return {
      page,
      agreed: this.#agentNote.agreed(),
      everywhere: this.#agentNote.isEverywhere,
      devices,
    };
  }
  /** See `AgentNote.preview`. */
  previewAgents({ uri, text }: { uri: string; text?: string }) {
    this.#lookFor(contentPath(uri));
    return this.#agentNote.preview(uri, text);
  }
  addAgents(request: Parameters<AgentNote["add"]>[0]): void {
    if (request.uri) contentPath(request.uri);
    this.#agentNote.add(request);
    this.events.emit("status");
  }
  removeAgents({ where = "here" }: { where?: "here" | "everywhere" | "elsewhere" } = {}): void {
    this.#agentNote.remove(where);
    this.events.emit("status");
  }
  /** The user has seen this version of the note. */
  acceptNote({ revision }: { revision: string }): void {
    this.#agentNote.review(revision);
    this.events.emit("status");
  }
  /** Brings back what the user saw last. `revision` is the one that they do not want. */
  undoNote({ revision, actor }: { revision: string; actor: string }): void {
    this.#agentNote.review(revision, actor);
    this.events.emit("status");
  }
  /** A command of an extension begins or ends. See `AgentNote.working`. */
  working({ pid, running }: { pid: number; running: boolean }): void {
    this.#agentNote.working(pid, running);
  }

  // This device

  configure(change: { policy?: DiskPolicy; receiveOnly?: boolean; name?: string }): void {
    const { policy, receiveOnly } = change;
    const { device } = this.store;
    if (change.name !== undefined) {
      const name = change.name.trim();
      if (!name) throw new Error("A device needs a name");
      // Only for people. Its ID, and the slug in addresses, stay as they are.
      device.name = name;
    }
    this.#config = {
      ...this.#config,
      device,
      ...(policy && { policy }),
      ...(receiveOnly !== undefined && { receiveOnly }),
    };
    writeConfig(this.home, this.#config);
    if (policy) this.store.applyPolicy(policy);
    for (const runner of this.#spaces.values()) {
      runner.space.sends = !this.#config.receiveOnly;
      if (this.#state === "running") runner.kick();
    }
    this.events.emit("status");
  }

  // Sync

  /** Record offline edits and deletions before any exchange can replace the files. */
  async #readyForSync(): Promise<void> {
    await this.#firstScan;
    if (this.#state !== "running") throw new Error(NOT_RUNNING);
  }

  #connect(membership: SpaceMembership): SyncRunner {
    const space = new SpaceSync(this.store, membership);
    space.sends = !this.#config.receiveOnly;
    space.onProgress = (progress) => {
      if (progress) this.events.emit("progress", { space: membership.name, ...progress });
    };
    let nextCheck = 0;
    const runner = new SyncRunner(space, (state) => {
      if (membership.name === "personal" && this.#state === "running" && state !== "syncing") {
        this.#pause.synced();
        if (state === "idle") this.#flushLooked();
      }
      this.events.emit("status");
      // A device that stops syncing sends no report. Refresh its last contact in the background,
      // never as part of a read, even when there was no new content to sync.
      if (state !== "idle" || membership.name !== "personal" || performance.now() < nextCheck)
        return;
      const remote = this.listSubscriptions().some(
        (s) => s.enabled && s.collectors.some((c) => !c.here),
      );
      if (!remote) return;
      nextCheck = performance.now() + 5 * 60_000;
      void this.#checkContacts(space);
    });
    this.#spaces.set(membership.name, runner);
    if (this.#state === "running") runner.start();
    return runner;
  }

  async #checkContacts(space: SpaceSync): Promise<void> {
    const devices = await space.devices().catch(() => null);
    if (!devices || this.#state !== "running" || this.#spaces.get("personal")?.space !== space)
      return;
    this.#away = new Set(devices.filter((d) => space.unseenSince(d.id, AWAY)).map((d) => d.id));
    this.events.emit("status");
  }

  #identity(): ConnectOptions {
    const stored = this.secrets.get(SIGNING_SECRET);
    const signing = stored ? (JSON.parse(stored) as SigningKeys) : createSigningKeys();
    if (!stored) this.secrets.set(SIGNING_SECRET, JSON.stringify(signing));
    return { device: this.store.device, signing };
  }

  #remember(membership: SpaceMembership): SyncRunner {
    if (this.#state === "stopping") throw new Error(NOT_RUNNING);
    this.store.enterSpace(membership.name, membership.space);
    this.secrets.set(SPACE_SECRET + membership.name, JSON.stringify(membership));
    return this.#connect(membership);
  }

  async #enter<T>(name: string, work: () => Promise<T>): Promise<T> {
    if (this.#state === "stopping") throw new Error(NOT_RUNNING);
    if (!isSpaceName(name)) {
      throw new Error("A space name has only lowercase letters, digits and hyphens");
    }
    if (this.#spaces.has(name) || this.#connecting.has(name)) {
      throw new Error(`The space "${name}" is already connected`);
    }
    const cloud = /(^|[\\/])(Mobile Documents|CloudStorage|Dropbox|OneDrive|Google Drive)([\\/]|$)/;
    if (cloud.test(this.store.root)) {
      throw new Error(`${this.store.root} is already synced by another service. Move it first.`);
    }
    this.#connecting.add(name);
    try {
      return await work();
    } finally {
      this.#connecting.delete(name);
    }
  }

  #runner(space = "personal"): SyncRunner {
    const runner = this.#spaces.get(space);
    if (!runner) throw new Error("This device is not connected to a sync server");
    return runner;
  }

  async serverSpaces({ server, token }: { server: string; token: string }) {
    return { count: await new Api(server).spaceCount(token) };
  }

  /** Starts syncing a space through a server. The returned recovery code is shown only once. */
  async connect(request: { server: string; token: string; space?: string }) {
    const { server, token, space = "personal" } = request;
    return this.#enter(space, async () => {
      const { membership, recoveryCode } = await createSpace(
        server,
        token,
        space,
        this.#identity(),
      );
      this.#remember(membership);
      return { recoveryCode };
    });
  }

  async join(
    request: { invite: string } | { server: string; recoveryCode: string; space?: string },
  ) {
    const invite =
      "invite" in request
        ? parseInvite(request.invite)
        : {
            server: request.server,
            name: request.space ?? "personal",
            secret: recoverySecret(request.recoveryCode),
          };
    return this.#enter(invite.name, async () => {
      const membership = await joinSpace(invite, this.#identity());
      if (membership.name === "personal") this.#pause.waitForSync();
      const runner = this.#remember(membership);
      await this.#ensureOwnSlug(runner);
      return { space: membership.name, server: membership.server };
    });
  }

  /** Two laptops are easily called the same. Their content must not end up in one place. */
  async #ensureOwnSlug(runner: SyncRunner): Promise<void> {
    const { device } = this.store;
    const others = (await runner.space.devices()).filter((d) => d.id !== device.id);
    if (!others.some((d) => d.slug && addressKey(d.slug) === addressKey(device.slug))) return;
    const unique = `${device.slug}-${device.id.slice(0, 4)}`;
    device.slug = nameProblem(unique) ? device.id : unique;
    this.#config = { ...this.#config, device };
    writeConfig(this.home, this.#config);
    await this.extensions.restart();
  }

  async sync(): Promise<void> {
    await this.#readyForSync();
    await this.scan();
    await Promise.all([...this.#spaces.values()].map((runner) => runner.now()));
  }

  invite({ space }: { space?: string } = {}): Promise<string> {
    return this.#runner(space).space.invite();
  }

  renewRecoveryCode({ space }: { space?: string } = {}): Promise<string> {
    return this.#runner(space).space.renewRecoveryCode();
  }

  async devices({ space }: { space?: string } = {}) {
    const devices = await this.#runner(space).space.devices();
    const reports = this.#others().set(this.store.device.id, this.#report());
    return devices.map((device) => {
      const report = reports.get(device.id);
      const { platform = null, version = null, left = false } = report ?? {};
      // The server only knows the name that the device had when it joined.
      return { ...device, name: report?.name ?? device.name, platform, version, left };
    });
  }

  async revoke({ device, space }: { device: string; space?: string }): Promise<void> {
    await this.#runner(space).space.revoke(device);
    this.subscriptions.release(device);
    this.extensions.release(device);
    this.#notifications.remember(this.#others().get(device)?.notified);
    this.#reports.forget(device);
  }

  /** Stops syncing on this device. Local files stay. */
  async disconnect({ space = "personal" }: { space?: string } = {}): Promise<void> {
    await this.#readyForSync();
    const runner = this.#runner(space);
    this.#reports.leave();
    // Without a connection the others only learn it when the user removes this device there.
    const limit = new Promise((resolve) => setTimeout(resolve, LONGEST_GOODBYE).unref());
    await Promise.race([runner.now().catch(() => {}), limit]);
    await runner.stop();
    this.#spaces.delete(space);
    this.#followZone();
    if (space === "personal") this.#pause.synced();
    this.secrets.set(SPACE_SECRET + space, null);
    this.store.forgetSyncProblems(space);
    this.#reports.resume();
    this.events.emit("status");
  }
}

/** The size of a file, or of all files in a directory. What disappears meanwhile counts as nothing. */
async function sizeOf(path: string): Promise<number> {
  const stat = await fs.promises.lstat(path).catch(() => null);
  if (!stat?.isDirectory()) return stat?.isFile() ? stat.size : 0;
  let sum = 0;
  for (const name of await fs.promises.readdir(path).catch(() => [])) {
    sum += await sizeOf(join(path, name));
  }
  return sum;
}

/** Two processes working on the same directory would undo each other's work. */
function lockHome(home: string): DatabaseSync {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const lock = new DatabaseSync(join(home, "lock.db"), { timeout: 0 });
  try {
    lock.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT;");
  } catch {
    lock.close();
    throw new Error("Sowuu is already running on this device");
  }
  return lock;
}
