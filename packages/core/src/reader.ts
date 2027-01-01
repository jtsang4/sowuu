import * as fs from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Core, KNOWN, NotSetUpError } from "./core.ts";
import type { Known, ScriptApi } from "./core.ts";
import { readConfig } from "./config.ts";
import { Db } from "./db.ts";
import type { Client } from "./ipc.ts";
import { OutOfReach } from "./messages.ts";
import { VERSION } from "./version.ts";

/**
 * All that works without the background process. Nothing else decides about it, so a method that is not here is refused.
 * None of them may write, ask a server, or need a key or a password.
 */
export const READING: {
  methods: readonly (keyof Client)[];
  /** What a script can ask for through `answerScript`. */
  script: readonly (keyof ScriptApi)[];
} = {
  methods: [
    "status",
    "list",
    "groups",
    "overview",
    "search",
    "unsearched",
    "changes",
    "read",
    "outdated",
    "sourceOf",
    "history",
    "readRevision",
    "readConflict",
    "deleted",
    "deletedAddresses",
    "addresses",
    "countOf",
    "filters",
    "collected",
    "listExtensions",
    "skills",
    "openScript",
    "answerScript",
    "sources",
    "listSubscriptions",
    "types",
    "dates",
    "agents",
  ],
  script: ["localDir", "setting", "list", "read", "search", "changesSince"],
};

export interface Reader {
  client: Client;
  /** When the background process changed something last, if it does not run any more. */
  endedAt: number | null;
}

/**
 * Answers from the store of a background process that this process cannot reach, with the same code. It reads what any
 * program of the same user can read, and never opens the file with the keys.
 */
export async function openReader(home: string): Promise<Reader> {
  if (!readConfig(home)) throw new NotSetUpError();
  const known = readKnown(home);
  const core = new Core(home, { known });
  await core.extensions.started();
  const endedAt = isLocked(home) ? null : lastWrite(home);
  const refusal = () => Object.assign(new OutOfReach(), { isRunning: endedAt === null });
  const answer = async (name: keyof Client, params: unknown) => {
    const { method } = (params ?? {}) as { method?: keyof ScriptApi };
    const isAllowed =
      READING.methods.includes(name) &&
      (name !== "answerScript" || READING.script.includes(method!));
    if (!isAllowed) throw refusal();
    if (Object.hasOwn(known.answers, name)) return known.answers[name as keyof Known["answers"]];
    return (core[name] as (params: unknown) => unknown).call(core, params);
  };
  const client = new Proxy({} as Client, {
    get: (_, name) =>
      // Whoever awaits an object asks for this.
      name === "then" ? undefined : (params: unknown) => answer(name as keyof Client, params),
  });
  return { client, endedAt };
}

function readKnown(home: string): Known {
  let db: Db;
  try {
    db = new Db(join(home, "state.db"), true);
  } catch (error) {
    // The sandbox hides the file as well, or nothing was stored yet.
    if ((error as { errcode?: number }).errcode === undefined) throw error;
    throw new OutOfReach();
  }
  try {
    const known = db.kv<Known>(KNOWN);
    // Until the process has started in this version, the store can have another form.
    if (known?.version === VERSION) return known;
  } finally {
    db.close();
  }
  throw new OutOfReach(
    "Sowuu has been updated. The next start of its background process applies it",
  );
}

/** The background process keeps this lock as long as it lives. A sandbox can hide processes, but not this. */
function isLocked(home: string): boolean {
  try {
    const lock = new DatabaseSync(join(home, "lock.db"), { readOnly: true, timeout: 0 });
    try {
      lock.prepare("SELECT 1 FROM sqlite_master").all();
      return false;
    } finally {
      lock.close();
    }
  } catch (error) {
    const SQLITE_BUSY = 5;
    return (error as { errcode?: number }).errcode === SQLITE_BUSY;
  }
}

function lastWrite(home: string): number {
  const times = ["state.db", "state.db-wal"].map(
    (name) => fs.statSync(join(home, name), { throwIfNoEntry: false })?.mtimeMs ?? 0,
  );
  return Math.max(...times);
}
