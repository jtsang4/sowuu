import type { ListedSubscription } from "./core.ts";
import type { Trouble } from "./reports.ts";
import type { SyncStatus } from "./sync/space.ts";

/** Only the background process can do this, and this process cannot reach it, as in the sandbox of an agent. */
export class OutOfReach extends Error {
  constructor() {
    super("Cannot reach Sowuu's background process");
  }
}

export class NotSetUpError extends Error {
  constructor() {
    super(
      "Sowuu is not set up on this device. Run `sowuu init`, or `sowuu join` with an invitation.",
    );
  }
}

/**
 * What Sowuu tells the user about their content. The app translates these texts as a whole, so they
 * contain no names or numbers. The path that comes with each one says what it is about.
 */

/** So much of what was written for the user is shown at once, in the app and by `sowuu changes`. */
export const AUTHORED_FIRST = 3;
/** How many files a search in a single resource shows. */
export const MAX_FILES_OF_ONE = 50;

/** Why a file cannot be saved as it is. */
export const REASONS = {
  long: "the path is too long",
  segment: "the name is too long (up to 100 characters and 255 UTF-8 bytes)",
  slash: "a folder name cannot contain a slash",
  control: "the name contains a control or text direction character",
  generated: "index.md and LIST.md are reserved for pages and lists",
  system: "system is reserved for settings",
  form: "the name is not in Unicode NFC form",
  relative: "the path is not relative",
  character: 'the name contains one of < > : " | ? * \\',
  end: "the name ends with a dot or a space",
  windows: "the name is reserved on Windows",
  ignored: "the name marks a hidden or temporary file",
  conflicts: "the directory conflicts is for the other versions of a conflict",
  twin: "another name differs from it only by case or accents",
  double: "two folders here have this name. Rename one of them",
  directory: "a file and a directory have the same name",
  link: "links are not followed",
  permission: "there is no permission to read it",
  changing: "it is still being written",
  unreadable: "it cannot be read",
} as const;
export type Reason = (typeof REASONS)[keyof typeof REASONS];

export const PROBLEMS = {
  nonempty:
    "This directory is not empty. Choose a new or empty context directory, then put your folder under personal/note/ with an index.md inside it.",
  stale: "The content changed. Check the latest version before restoring.",
  reused: "The name belongs to another file. Read the old version to recover its contents.",
  moved: "This file moved. Restore it at its new path.",
  address: "Put this folder inside a collection, for example personal/Family/Mum.",
  noIndex:
    "Not saved. Add index.md as the first page for agents to read. Sowuu will save this folder and its subfolders together.",
  loose:
    "Not saved. Put these files in a folder such as personal/note/archive and add index.md there as the first page for agents to read.",
  sameName:
    "Not on this disk: a folder here has a name that differs only by case or accents. Rename that folder, and this one appears.",
  similar: "Two folders here look alike. Check the spelling before choosing one.",
  taken: "This name is already in use. Choose another name.",
  hasIndex: "This folder already has an index.md or belongs to an existing resource.",
  unavailableFolder: "The folder is unavailable. Check its location and try again.",
  indexKept: "index.md is missing. Sowuu keeps its last version.",
  system: "Not saved: extensions and settings cannot be changed through files.",
  reserved: "Not saved: this location belongs to an extension.",
  skills: "Not saved: only extensions put something here.",
  excluded: "Not saved: this device leaves this type out.",
  above: "Not saved: other resources are above or below it.",
  inside: "Not on this disk: another resource is above or below it.",
  name: "Not on this disk: its name does not work next to the others.",
  copy: "Not saved: merge it into the resource itself, then delete the copy.",
  incompleteCopy: "Some files of the conflict copy are not on this device. Review them first.",
  full: "Not finished: the disk is full. Sowuu tries again.",
  denied: "Not finished: there is no permission. Sowuu tries again.",
  busy: "Not finished: a file is still being written. Sowuu tries again.",
  list: "The list cannot be written.",
  absent: "Its content is not on this device, so it cannot be uploaded.",
  declined: "The server does not accept it, for example because it is too large.",
  unavailable: "The server has no intact copy of its content.",
  older: "It is older than what this device already received",
  newer: "This content was made by a newer version of Sowuu. Update Sowuu on this device.",
  invalid: "This change is invalid.",
  updateServer: "Update the Sowuu server to resume syncing",
  updateDevice: "Update Sowuu on this device to resume syncing",
} as const;

export const NOTICES = {
  "kept-both": "Two devices changed the same content. Both versions were kept.",
  "delete-undone": "Deleted here but changed on another device. The changed version was kept.",
  "edit-restored": "Deleted on another device but changed here. The changed version was kept.",
  "both-added":
    "Two devices added different lines at the same place. Both were kept, one after the other.",
  "move-apart": "Two devices moved this to different places. Both places were kept.",
  "move-delete": "One device moved this and another deleted it. What was moved was kept.",
  "move-taken": "Another file is in the way of this move. Check both versions.",
  "move-folder":
    "Other files moved out of this folder. Check whether what is new here should follow them.",
  "read-only": "Content from an extension is read-only. The edit was moved to saved-edits.",
  "agent-section": "An agent instruction file changed. Sowuu kept the edit in saved-edits.",
  mirror: "This device only mirrors. The edit was moved to saved-edits.",
  "in-the-way": "A file that is not in the history was in the way. It was moved to saved-edits.",
  "root-missing": "The context directory is not available. Nothing is treated as deleted.",
  "many-deletions": "Many resources disappeared at once. Confirm before the deletion is recorded.",
  refused: "Refused a change from the server.",
} as const;

export const GONE = "gone at its source";

export function isDiskFull(e: unknown): boolean {
  const { code, errcode, message } = (e ?? {}) as Record<string, unknown>;
  const full = code === "ERR_SQLITE_ERROR" && /disk is full/i.test(String(message));
  return code === "ENOSPC" || errcode === 13 || full;
}

type Say = (k: string, v?: Record<string, string | number>) => string;
const fill: Say = (k, v = {}) => k.replace(/\{(\w+)\}/g, (_, n) => String(v[n] ?? ""));
type Away = {
  kind?: string;
  device: string | null;
  lastSeen?: number;
  title: string;
  values?: string[];
};

export function unseenLines(
  items: readonly Away[],
  say: Say = fill,
  locale = "en",
  label: (item: Away) => string = ({ title, values = [] }) => [say(title), ...values].join(" · "),
): string[] {
  const by = new Map<string, [number, Set<string>]>();
  for (const item of items) {
    const { kind, device, lastSeen } = item;
    if ((kind && kind !== "unseen") || !device || lastSeen === undefined) continue;
    const [seen, set] = by.get(device) ?? [lastSeen, new Set()];
    set.add(label(item));
    by.set(device, [Math.max(seen, lastSeen), set]);
  }
  const fmt = (unit: "hour" | "day", n: number) =>
    new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "long" })
      .format(n)
      .replace(/^(\d+)([\u4e00-\u9fff])/, "$1 $2");
  return [...by]
    .sort(([, a], [, b]) => a[0] - b[0])
    .map(([device, [seen, set]]) => {
      const h = Math.max(1, Math.round((Date.now() - seen) / 3_600_000));
      const names = [...set];
      const head = names.slice(0, names.length > 3 ? 2 : 3).join(say(", "));
      const more = names.length > 3;
      return say("{device} hasn’t been seen for {duration}. Nothing new from {names}.", {
        device,
        duration: h < 48 ? fmt("hour", h) : fmt("day", Math.round(h / 24)),
        names: more ? say("{name} and {n} more", { name: head, n: names.length - 2 }) : head,
      });
    });
}

/** Why an extension, or something that it does, does not work on a device, or brings in nothing new. */
export const TROUBLES = {
  error: "It failed",
  agent: "Needs an agent to repair it",
  unavailable: "This device cannot do it",
  off: "The extension is turned off",
  failed: "The extension did not start",
  missing: "The extension is not installed",
  "no-source": "The extension no longer offers this",
  nobody: "No device does this now",
  paused: "The source is paused",
  removed: "The source was removed",
  unseen: "Last seen by the sync server",
} as const;

/** A pause or removal explains why collection stopped without suggesting that a check failed. */
export const inactive = (kind: keyof typeof TROUBLES) =>
  kind === "paused" ||
  kind === "removed" ||
  kind === "off" ||
  kind === "missing" ||
  kind === "no-source";

/** What something that runs by itself does for the person, in the order in which they see it. */
export const ROLES = {
  agent: {
    title: "Starts your agent",
    hint: "Each start uses your agent’s quota or costs money.",
    stops: "Your agent is not started any more. What it wrote stays.",
  },
  content: {
    title: "Brings content in",
    hint: "New content arrives by itself.",
    stops: "Nothing new arrives. What is already there stays.",
  },
  message: {
    title: "Messages to you",
    hint: "You get a reminder 4 hours before something is due, if you haven’t seen it yet. Instead of at night, it comes at 20:00 the evening before.",
    stops: "No messages are sent there. Reminders on your computers go on.",
  },
  missing: {
    title: "Without its extension",
    hint: "Its extension is not installed or no longer offers this.",
    stops: "Nothing runs without its extension. What is already there stays.",
  },
} as const;

type Automatic = Pick<ListedSubscription, "notifies" | "startsAgent" | "enabled" | "collectors"> & {
  blocked?: ListedSubscription["blocked"];
};

export const roleOf = ({
  notifies,
  startsAgent,
  blocked,
}: Pick<Automatic, "notifies" | "startsAgent" | "blocked">) =>
  ROLES[
    notifies
      ? "message"
      : startsAgent
        ? "agent"
        : blocked === "missing" || blocked === "no-source"
          ? "missing"
          : "content"
  ];

/** Days before an unrepaired agent-only source failure tells the person that its content is old. */
export const STALE_AGENT = 2 * 86_400_000;
export const isStaleAgent = (
  { failedSince, since }: Pick<Trouble, "failedSince" | "since">,
  now = Date.now(),
) => {
  const from = failedSince ?? since;
  return from !== undefined && now - from >= STALE_AGENT;
};

/** Where it does not work and why, unless the person paused it. */
export function brokenAt({ enabled, collectors }: Automatic) {
  if (!enabled) return null;
  if (collectors.length === 0) return { name: null, trouble: { kind: "nobody" } as Trouble };
  const found = collectors.find((c) => !c.leaving && (c.trouble || c.stopped?.kind === "agent"));
  const trouble = found?.trouble ?? (found?.stopped?.kind === "agent" ? found.stopped : null);
  return trouble ? { name: found!.name, trouble } : null;
}

/** All that runs by itself, in groups. What does not work comes first. */
export const byRole = <T extends Automatic>(all: T[]) =>
  Object.values(ROLES).map((role) => ({
    ...role,
    items: all
      .filter((item) => roleOf(item) === role)
      .sort((a, b) => Number(!!brokenAt(b)) - Number(!!brokenAt(a))),
  }));

export const NOT_RUNNING = "Sowuu is not running";
export const NOT_RESPONDING = "Sowuu's background process is not responding.";

export const ONLY_MIRRORS = "This device only mirrors, so it keeps no changes of its own.";

export const CHANGED = "The latest version is not what you saw. Check it before trying again.";

export const BUILT_IN = "This extension is built in: ";
/** In front of what to give instead, when somebody means a package with a similar name. */
export const FROM_NPM = "For another one from npm, give ";
/** In front of the reason. */
export const CANNOT_ACT = "This device cannot do it: ";

export const notSaved = (reason: Reason) => `Not saved: ${reason}.`;

/** A refused resource has no readable address. People need the reason and how many are waiting. */
export function refusalsByReason(spaces: Pick<SyncStatus, "rejected">[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const { rejected } of spaces) {
    for (const { message } of rejected) counts.set(message, (counts.get(message) ?? 0) + 1);
  }
  return counts;
}
