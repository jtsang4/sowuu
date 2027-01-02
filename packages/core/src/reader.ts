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
    "about",
    "unsearched",
    "changes",
    "read",
    "outdated",
    "sourceOf",
    "locate",
    "history",
    "readFile",
    "compare",
    "previewUndo",
    "deleted",
    "countOf",
    "listExtensions",
    "skills",
    "readableFiles",
    "openScript",
    "answerScript",
    "sources",
    "listSubscriptions",
    "notifications",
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
  zone: string | null;
  status: ReturnType<Core["status"]>;
  close: () => void;
}

/**
 * Answers from the store of a background process that this process cannot reach, with the same code. It reads what any
 * program of the same user can read, and never opens the file with the keys.
 */
export async function openReader(home: string): Promise<Reader> {
  if (!readConfig(home)) throw new NotSetUpError();
  const file = join(home, "state.db");
  let db: Db | undefined;
  try {
    db = new Db(file, true);
    const known = db.kv<Known>(KNOWN);
    if (known?.status?.version !== VERSION) {
      throw new Error(
        "Use the same version of Sowuu and run `sowuu daemon restart` outside the sandbox.",
      );
    }
    if (
      !known.extensions ||
      !Array.isArray(known.connections) ||
      !Array.isArray(known.subscriptions)
    ) {
      throw new Error(
        "Sowuu's saved state is incomplete. Run `sowuu daemon restart` outside the sandbox.",
      );
    }
    const endedAt = isLocked(home) ? null : lastWrite(home);
    const core = new Core(home, { reader: { db, known, isEnded: endedAt !== null } });
    await core.extensions.started();
    return {
      client: clientFor(core, known),
      endedAt,
      zone: known.status.zone,
      status: core.status(),
      close: () => core.store.close(),
    };
  } catch (error) {
    db?.close();
    const code = (error as { errcode?: number }).errcode;
    if (code === undefined && !(error instanceof SyntaxError)) throw error;
    if (code === 5 || code === 6) throw new Error("Sowuu's database is busy. Try again shortly.");
    if (code === 14 || code === 8) throw new OutOfReach();
    throw new Error("Cannot read Sowuu's database. Check it outside the sandbox.");
  }
}

function clientFor(core: Core, known: Known): Client {
  const answer = async (name: keyof Client, params: unknown) => {
    const { method } = (params ?? {}) as { method?: keyof ScriptApi };
    const isAllowed =
      READING.methods.includes(name) &&
      (name !== "answerScript" || READING.script.includes(method!));
    if (!isAllowed) throw new OutOfReach();
    if (name === "listExtensions" || name === "agents") return known[name];
    return (core[name] as (params: unknown) => unknown).call(core, params);
  };
  return new Proxy({} as Client, {
    get: (_, name) =>
      // Whoever awaits an object asks for this.
      name === "then" ? undefined : (params: unknown) => answer(name as keyof Client, params),
  });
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
