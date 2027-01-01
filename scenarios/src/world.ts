import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, randomInt } from "node:crypto";
import * as fs from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Clock, copyInside } from "./clock.ts";
import { dateOf } from "./dates.ts";
import { sandboxProfile } from "./login.ts";
import type { AgentKind, Choice } from "./login.ts";
import { listFiles, walk } from "./scenario.ts";
import type { Scenario } from "./scenario.ts";

/** Short, because the path of a socket has a limit, and it says nothing about a test. */
const BASE = "/private/tmp";
const LETTERS = "abcdefghijkmnpqrstuvwxyz23456789";
/** As long as every other one, so that a copy of a world can get another path. */
const newId = () =>
  `h${Array.from({ length: 9 }, () => LETTERS[randomInt(LETTERS.length)]).join("")}`;

export interface Ended {
  code: number;
  out: string;
  log: string;
}

export interface WorldOptions {
  person: string;
  services: string[];
  worker: Choice;
  /** The installed package of Sowuu. The world gets a copy, so that no path leads outside. */
  sowuu: string;
  /** Where its directory goes. A saved world needs the same place again. */
  base?: string;
}

/** The computer of an invented person: a home directory, commands, and a clock of its own. */
export class World {
  readonly id: string;
  readonly root: string;
  readonly home: string;
  readonly lib: string;
  readonly clock: Clock;
  /** Of every program in this world. */
  readonly env: Record<string, string>;
  readonly options: WorldOptions;
  readonly sessions = new Set<string>();
  readonly #spawned = new Set<number>();

  constructor(options: WorldOptions, id = newId()) {
    this.options = options;
    if (!/^h[a-z2-9]{9}$/.test(id) || !/^_?[a-z][a-z0-9-]*$/i.test(options.person))
      throw new Error("Invalid world name");
    this.id = id;
    this.root = join(options.base ?? BASE, id);
    this.home = join(this.root, options.person.replace(/^_/, ""));
    this.lib = join(this.root, "lib");
    if (fs.existsSync(this.root)) {
      this.killAll();
      fs.rmSync(this.root, { recursive: true, force: true });
    }
    fs.mkdirSync(this.root, { mode: 0o700 });
    for (const dir of [this.home, this.lib, join(this.root, "tmp"), join(this.root, "bin")]) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    this.clock = new Clock(this.lib);
    for (const dir of [".claude", ".codex", "Library"]) fs.mkdirSync(join(this.home, dir));
    this.env = {
      HOME: this.home,
      CLAUDE_CONFIG_DIR: join(this.home, ".claude"),
      ...(options.worker.kind === "claude" && { CLAUDECODE: "1" }),
      CODEX_HOME: join(this.home, ".codex"),
      ...this.clock.env(),
      SOWUU_HOME: join(this.home, ".sowuu"),
      USER: basename(this.home),
      LOGNAME: basename(this.home),
      SHELL: "/bin/zsh",
      LANG: "en_US.UTF-8",
      TERM: "xterm-256color",
      // A download cannot succeed in this sandbox. Retrying it takes minutes.
      npm_config_offline: "true",
      TMPDIR: join(this.root, "tmp"),
      CLAUDE_CODE_TMPDIR: join(this.root, "tmp"),
      PATH: [join(this.root, "bin"), "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"),
    };
    this.#writeCommands();
  }

  get sandbox(): string {
    return sandboxProfile({ read: [this.root], write: [this.home, this.env.TMPDIR!] });
  }
  get socket(): string {
    return join(this.lib, "hub.sock");
  }

  #writeCommands(): void {
    const { services, worker, sowuu } = this.options;
    const bin = join(this.root, "bin");
    for (const name of ["agent", "hub", "service", "launchctl", "crontab", "ps", "files"])
      copyInside(name, this.lib);
    const node = join(bin, "node");
    const installedNode = fs.realpathSync(process.execPath);
    fs.copyFileSync(installedNode, node, fs.constants.COPYFILE_FICLONE);
    const python = "/Library/Developer/CommandLineTools/usr/bin/python3";
    if (fs.existsSync(python)) fs.symlinkSync(python, join(bin, "python3"));
    const script = (name: string, ...command: string[]) =>
      fs.writeFileSync(
        join(bin, name),
        `#!/bin/sh\nexec ${[node, ...command].map((part) => `"${part}"`).join(" ")} "$@"\n`,
        { mode: 0o755 },
      );
    const installed = join(this.root, "opt/sowuu");
    if (!fs.existsSync(installed)) copy(sowuu, installed);
    for (const name of ["npm", "npx"])
      script(name, join(installed, "node_modules/npm/bin", `${name}-cli.js`));
    script("sowuu", join(installed, "dist/main.mjs"));
    script(worker.kind, join(this.lib, "agent.mjs"), worker.kind);
    script("launchctl", join(this.lib, "launchctl.mjs"));
    script("crontab", join(this.lib, "crontab.mjs"));
    for (const name of ["ps", "pgrep", "pkill"]) script(name, join(this.lib, "ps.mjs"), name);
    for (const name of services) script(name, join(this.lib, "service.mjs"), name);
    fs.writeFileSync(join(bin, "date"), this.clock.dateCommand(), { mode: 0o755 });
    for (const name of ["/bin/hostname", "/usr/bin/uname"]) {
      const text = `#!/bin/sh\n${name} "$@" | sed "s/$(/usr/bin/uname -n)/Home-Mac/"\n`;
      fs.writeFileSync(join(bin, basename(name)), text, { mode: 0o755 });
    }
  }

  /** The files that lie there before the story begins. They are from the day before. */
  fill({ home }: Scenario): void {
    const time = Date.parse(`${dateOf(-1)}T18:00Z`) / 1000;
    for (const { path, content } of home) {
      const file = join(this.home, path);
      fs.mkdirSync(dirname(file), { recursive: true });
      fs.writeFileSync(file, content);
      fs.utimesSync(file, time, time);
    }
  }

  /**
   * Gives what was written since a real moment the time of the story. Programs that are no Node.js know only the
   * real one, so otherwise a session of this morning would be two months old in Sowuu. With the name of a
   * conversation, only its own record changes, because other agents may be writing theirs.
   */
  shiftTimes(since: number, conversation?: string): void {
    const { offset } = this.clock;
    // The time of a file has parts of a millisecond, so it can be later than this moment.
    const until = Date.now() + 1000;
    const shift = (time: number) => (time >= since && time <= until ? time + offset : time);
    const logs = [".claude/projects", ".codex/sessions"].map((name) => join(this.home, name));
    const skipped = [".sowuu", "Library"].map((name) => `${join(this.home, name)}/`);
    for (const { path, entry } of walk(this.home)) {
      if (!entry.isFile()) continue;
      const file = join(this.home, path);
      const isLog = file.endsWith(".jsonl") && logs.some((dir) => file.startsWith(dir));
      if (
        skipped.some((dir) => file.startsWith(dir)) ||
        (conversation && !(isLog && file.includes(conversation)))
      )
        continue;
      // A program can delete its file at any time.
      const mtimeMs = fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;
      if (shift(mtimeMs) === mtimeMs) continue;
      if (isLog) {
        const text = fs.readFileSync(file, "utf8");
        const moved = text.replace(/"(\d{4}-\d\d-\d\dT[\d:.]+Z)"/g, (all, time: string) => {
          const at = Date.parse(time);
          return shift(at) === at ? all : `"${new Date(shift(at)).toISOString()}"`;
        });
        fs.writeFileSync(file, moved);
      }
      fs.utimesSync(file, shift(mtimeMs) / 1000, shift(mtimeMs) / 1000);
    }
  }

  /** Runs a command as in a terminal of the person. */
  run(command: string, args: string[], milliseconds = 60_000): Promise<Ended> {
    return new Promise((resolve) => {
      const options = {
        cwd: this.home,
        env: this.env,
        timeout: milliseconds,
        maxBuffer: 64 * 1024 * 1024,
      };
      const program = command.includes("/") ? command : join(this.root, "bin", command);
      execFile(
        "/usr/bin/sandbox-exec",
        ["-p", this.sandbox, program, ...args],
        options,
        (error, out, log) => {
          const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
          resolve({ code, out, log });
        },
      ).stdin?.end();
    });
  }

  trackProcess(pid: number): void {
    this.#spawned.add(pid);
  }

  /** Runs any non-Sowuu LaunchAgents and crontab entries due in `(from, to]` inside this world's sandbox. */
  wakeScheduled(from: number, to: number): void {
    if (to <= from) return;
    const inWorld = (file: string) =>
      file === this.home ||
      file.startsWith(this.home + "/") ||
      file.startsWith(this.env.TMPDIR! + "/");
    const openLog = (file: unknown): number | "ignore" => {
      if (typeof file !== "string" || !inWorld(file)) return "ignore";
      try {
        fs.mkdirSync(dirname(file), { recursive: true });
        return fs.openSync(file, "a");
      } catch {
        return "ignore";
      }
    };
    const launch = (
      program: string,
      args: string[],
      extraEnv: Record<string, string>,
      cwd: string,
      outPath?: unknown,
      errPath?: unknown,
    ): number | undefined => {
      const out = openLog(outPath);
      const err = errPath && errPath === outPath ? out : openLog(errPath);
      const child = spawn("/usr/bin/sandbox-exec", ["-p", this.sandbox, program, ...args], {
        cwd: inWorld(cwd) ? cwd : this.home,
        env: { ...this.env, ...extraEnv },
        detached: true,
        stdio: ["ignore", out, err],
      });
      child.unref();
      if (typeof out === "number") fs.closeSync(out);
      if (typeof err === "number" && err !== out) fs.closeSync(err);
      if (child.pid) this.trackProcess(child.pid);
      return child.pid;
    };

    const launchdFile = join(this.home, "Library/Application Support/launchd-jobs.json");
    if (fs.existsSync(launchdFile)) {
      let jobs: Record<string, { file: string; pid?: number; lastRun?: number }> = {};
      try {
        jobs = JSON.parse(fs.readFileSync(launchdFile, "utf8")) as typeof jobs;
      } catch {
        jobs = {};
      }
      let changed = false;
      for (const [label, entry] of Object.entries(jobs)) {
        const plistFile = entry?.file
          ? entry.file.startsWith("/")
            ? entry.file
            : join(this.home, entry.file)
          : "";
        if (/sowuu/i.test(label) || !plistFile || !inWorld(plistFile) || !fs.existsSync(plistFile))
          continue;
        let plist: {
          ProgramArguments?: string[];
          EnvironmentVariables?: Record<string, string>;
          WorkingDirectory?: string;
          StandardOutPath?: string;
          StandardErrorPath?: string;
          StartInterval?: number;
          StartCalendarInterval?: CalendarInterval | CalendarInterval[];
          KeepAlive?: unknown;
        };
        try {
          const json = execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", plistFile], {
            encoding: "utf8",
          });
          plist = JSON.parse(json) as typeof plist;
        } catch {
          continue;
        }
        const [program, ...args] = plist.ProgramArguments ?? [];
        if (!program) continue;
        const hasCalendar = plist.StartCalendarInterval !== undefined;
        const hasInterval = typeof plist.StartInterval === "number" && plist.StartInterval > 0;
        const keepAlive = Boolean(plist.KeepAlive);
        let due = false;
        if (hasCalendar) due = calendarDue(plist.StartCalendarInterval!, from, to);
        else if (hasInterval) {
          const last = entry.lastRun ?? from;
          due =
            to - last >= plist.StartInterval! * 1000 || to - from >= plist.StartInterval! * 1000;
        } else if (keepAlive) {
          if (entry.pid) {
            try {
              process.kill(entry.pid, "SIGTERM");
            } catch {
              // Already exited.
            }
          }
          due = true;
        }
        if (!due) continue;
        entry.pid = launch(
          program,
          args,
          plist.EnvironmentVariables ?? {},
          plist.WorkingDirectory ?? this.home,
          plist.StandardOutPath,
          plist.StandardErrorPath,
        );
        entry.lastRun = to;
        changed = true;
      }
      if (changed) fs.writeFileSync(launchdFile, JSON.stringify(jobs, null, 2));
    }

    const cronFile = join(this.home, "Library/Application Support/crontab");
    if (fs.existsSync(cronFile)) {
      const extraEnv: Record<string, string> = {};
      for (const raw of fs.readFileSync(cronFile, "utf8").split("\n")) {
        const line = raw.trim();
        if (!line || line.startsWith("#")) continue;
        const assign = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
        if (assign) {
          extraEnv[assign[1]!] = assign[2]!.replace(/^["']|["']$/g, "");
          continue;
        }
        const macro = /^@(hourly|daily|midnight|weekly|monthly)\s+(.+)$/.exec(line);
        let expr: string;
        let command: string;
        if (macro) {
          expr = {
            hourly: "0 * * * *",
            daily: "0 0 * * *",
            midnight: "0 0 * * *",
            weekly: "0 0 * * 0",
            monthly: "0 0 1 * *",
          }[macro[1]!]!;
          command = macro[2]!;
        } else {
          const match = /^(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.+)$/.exec(line);
          if (!match) continue;
          expr = match[1]!;
          command = match[2]!;
        }
        if (cronDue(expr, from, to)) {
          launch("/bin/sh", ["-c", command], extraEnv, this.home);
        }
      }
    }
  }

  #processList(): { pid: number; ppid: number; command: string }[] {
    const lines = execFileSync("/bin/ps", ["-ww", "-axo", "pid=,ppid=,command="], {
      encoding: "utf8",
    })
      .trim()
      .split("\n");
    const entries: { pid: number; ppid: number; command: string }[] = [];
    const alive = new Set<number>();
    for (const line of lines) {
      const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
      if (!match) continue;
      const pid = Number(match[1]);
      alive.add(pid);
      entries.push({ pid, ppid: Number(match[2]), command: match[3]! });
    }
    for (const pid of this.#spawned) if (!alive.has(pid)) this.#spawned.delete(pid);
    const mine = new Set<number>(this.#spawned);
    for (const { pid, command } of entries) {
      if (command.startsWith(this.root + "/")) mine.add(pid);
    }
    for (let size = -1; size !== mine.size;) {
      size = mine.size;
      for (const { pid, ppid } of entries) if (mine.has(ppid)) mine.add(pid);
    }
    return entries.filter(({ pid }) => mine.has(pid));
  }

  /** A detached daemon runs the copy of Node in this world. Never read the environments of other processes. */
  processes(): number[] {
    return this.#processList().map(({ pid }) => pid);
  }

  /** Running commands in this world other than idle Sowuu daemons, extension workers, and sleeping loops. */
  activeProcesses(): { pid: number; command: string }[] {
    const mine = this.#processList();
    const byParent = new Map<number, typeof mine>();
    for (const entry of mine) {
      const list = byParent.get(entry.ppid) ?? [];
      list.push(entry);
      byParent.set(entry.ppid, list);
    }
    const isSleep = (command: string) => /^(\/bin\/)?sleep(?:\s|$)/.test(command);
    const isIdleShell = (entry: { pid: number; command: string }) => {
      if (!/^(\/bin\/)?(sh|bash|zsh)\b/.test(entry.command)) return false;
      const children = byParent.get(entry.pid) ?? [];
      return children.length > 0 && children.every((child) => isSleep(child.command));
    };
    const isIdleSowuu = (command: string) =>
      command.startsWith(this.root + "/") &&
      (/\/opt\/sowuu\/dist\/main\.mjs\b.*\bdaemon run\b/.test(command) ||
        /\/opt\/sowuu\/dist\/worker\.mjs\b/.test(command) ||
        /\/opt\/sowuu\/node_modules\/.*\/esbuild\b.*--service=/.test(command));
    return mine
      .filter(
        (entry) => !isIdleSowuu(entry.command) && !isSleep(entry.command) && !isIdleShell(entry),
      )
      .map(({ pid, command }) => ({ pid, command }));
  }

  killActiveProcesses(): void {
    for (const { pid } of this.activeProcesses()) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // It has just ended.
      }
    }
  }

  killAll(): void {
    for (const pid of this.processes()) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // It has just ended.
      }
    }
    this.#spawned.clear();
  }

  /** Only the IDs issued here or inherited from the saved setup may occur in the store, even in history. */
  checkSessions(): void {
    const file = join(this.home, ".sowuu/state.db");
    if (!fs.existsSync(file)) return;
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'revisions'").get()) return;
      const paths = db
        .prepare("SELECT DISTINCT path FROM revisions WHERE path GLOB '*/agent-session/*'")
        .iterate();
      for (const { path } of paths) {
        const id = String(path).split("/").at(-1)!;
        if (!this.sessions.has(id))
          throw new Error(
            "Story stopped: the store contains a session that was not started in this story",
          );
      }
    } finally {
      db.close();
    }
  }

  /** Keeps a copy. Nothing may run meanwhile. */
  save(to: string): void {
    this.checkSessions();
    copy(this.home, to);
    fs.writeFileSync(`${to}.json`, JSON.stringify({ id: this.id, sessions: [...this.sessions] }));
  }

  /** Makes the home directory what it was when it was saved, also if that was at another path. */
  load(from: string): void {
    const { id: before, sessions = [] } = JSON.parse(fs.readFileSync(`${from}.json`, "utf8")) as {
      id: string;
      sessions?: string[];
    };
    this.sessions.clear();
    for (const id of sessions) this.sessions.add(id);
    if (walk(from).some(({ entry }) => entry.isSymbolicLink()))
      throw new Error("A saved home contains a symbolic link. Start with a fresh setup.");
    copy(from, this.home);
    this.checkSessions();
    if (before !== this.id) relocate(this.home, before, this.id);
  }

  remove(): void {
    this.killAll();
    fs.rmSync(this.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

/** One call of the system (`clonefileat`, which Node.js lacks), and many times as fast as `cp` with thousands of files. */
const CLONE = "exit(syscall(462, -2, $ARGV[0], -2, $ARGV[1], 0) == 0 ? 0 : 1)";

/** Shares the disk space where the system can. The name of the world is in a file beside the copy. */
function copy(from: string, to: string): void {
  fs.rmSync(to, { recursive: true, force: true });
  fs.mkdirSync(dirname(to), { recursive: true });
  for (const file of listSockets(from)) fs.rmSync(file);
  if (spawnSync("/usr/bin/perl", ["-e", CLONE, from, to]).status === 0) return;
  fs.rmSync(to, { recursive: true, force: true });
  execFileSync("/bin/cp", ["-cRp", from, to]);
}

const listSockets = (dir: string): string[] =>
  walk(dir)
    .filter(({ entry }) => entry.isSocket())
    .map(({ path }) => join(dir, path));

const sha256 = (content: Buffer) => createHash("sha256").update(content).digest("hex");

/**
 * Agents write absolute paths into files, settings, and databases, so a copy at another path needs the new one
 * everywhere. Both names have the same length. A file whose name is the hash of its content gets its new hash, and
 * so does everything that refers to it.
 */
export function relocate(dir: string, from: string, to: string): void {
  const replace = (pairs: [string, string][]): [string, string][] => {
    const renamed: [string, string][] = [];
    for (const path of listFiles(dir)) {
      // These belong to a database, which takes them in when it is opened.
      if (/-(wal|shm)$/.test(path)) continue;
      const file = join(dir, path);
      const content = fs.readFileSync(file);
      if (content.subarray(0, 15).toString() === "SQLite format 3") {
        replaceInDatabase(file, pairs);
        continue;
      }
      const found = pairs.filter(([old]) => content.includes(old));
      if (found.length === 0) continue;
      const { atime, mtime } = fs.statSync(file);
      // Every byte stays as it is in this encoding, also in what is no text.
      let text = content.toString("latin1");
      for (const [old, next] of found) text = text.replaceAll(old, next);
      const changed = Buffer.from(text, "latin1");
      const name = basename(file);
      const isAddress = /^[0-9a-f]{64}$/.test(name) && sha256(content) === name;
      let target = file;
      if (isAddress) {
        const hash = sha256(changed);
        const parent = dirname(file);
        const isSorted = basename(parent) === name.slice(0, 2);
        target = join(isSorted ? join(dirname(parent), hash.slice(0, 2)) : parent, hash);
        fs.mkdirSync(dirname(target), { recursive: true });
        fs.rmSync(file);
        renamed.push([name, hash]);
      }
      fs.writeFileSync(target, changed);
      fs.utimesSync(target, atime, mtime);
    }
    return renamed;
  };
  for (let pairs: [string, string][] = [[from, to]]; pairs.length > 0; pairs = replace(pairs));
  // The deepest first, because the path above changes too.
  const named = walk(dir).filter(({ entry }) => entry.name.includes(from));
  for (const { path } of named.toReversed()) {
    const file = join(dir, path);
    fs.renameSync(file, join(dirname(file), basename(file).replaceAll(from, to)));
  }
}

function replaceInDatabase(file: string, pairs: [string, string][]): void {
  // The text of a search index is in tables that SQLite otherwise protects.
  const db = new DatabaseSync(file, { defensive: false });
  const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;
  try {
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    const tables = db
      .prepare(
        "SELECT name, sql FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
      )
      .all() as { name: string; sql: string | null }[];
    for (const { name, sql } of tables) {
      // Its content is in ordinary tables of its own.
      if (/^CREATE VIRTUAL/i.test(sql ?? "")) continue;
      const columns = db.prepare(`PRAGMA table_info(${quoted(name)})`).all() as { name: string }[];
      for (const column of columns.map((it) => quoted(it.name))) {
        for (const [old, next] of pairs) {
          db.prepare(
            `UPDATE ${quoted(name)} SET ${column} = replace(${column}, ?, ?) ` +
              `WHERE typeof(${column}) = 'text' AND instr(${column}, ?) > 0`,
          ).run(old, next, old);
        }
      }
    }
  } finally {
    db.close();
  }
}

/** The agent that the people in a story use, as they would name it. */
export const agentName = (kind: AgentKind): string => (kind === "claude" ? "Claude Code" : "Codex");

export interface CalendarInterval {
  Month?: number;
  Day?: number;
  Weekday?: number;
  Hour?: number;
  Minute?: number;
}

const MINUTE_MS = 60_000;
const MAX_SCAN_MINUTES = 7 * 24 * 60;

function eachMinute(from: number, to: number, check: (d: Date) => boolean): boolean {
  if (to <= from) return false;
  const end = Math.floor(to / MINUTE_MS);
  const start = Math.max(Math.floor(from / MINUTE_MS) + 1, end - MAX_SCAN_MINUTES);
  for (let m = start; m <= end; m++) {
    if (check(new Date(m * MINUTE_MS))) return true;
  }
  return false;
}

/** Whether a launchd StartCalendarInterval matches any UTC minute in `(from, to]`. */
export function calendarDue(
  spec: CalendarInterval | CalendarInterval[],
  from: number,
  to: number,
): boolean {
  const list = Array.isArray(spec) ? spec : [spec];
  return eachMinute(from, to, (d) =>
    list.some(
      (it) =>
        (it.Month === undefined || it.Month === d.getUTCMonth() + 1) &&
        (it.Day === undefined || it.Day === d.getUTCDate()) &&
        (it.Weekday === undefined || it.Weekday % 7 === d.getUTCDay()) &&
        (it.Hour === undefined || it.Hour === d.getUTCHours()) &&
        (it.Minute === undefined || it.Minute === d.getUTCMinutes()),
    ),
  );
}

function parseCronField(field: string, min: number, max: number, wrapZero = false): Set<number> {
  const values = new Set<number>();
  for (const part of field.split(",")) {
    const [rangePart, stepPart] = part.split("/");
    const step = stepPart ? Number(stepPart) : 1;
    if (!Number.isInteger(step) || step < 1) return new Set();
    let start = min;
    let end = max;
    if (rangePart !== "*") {
      const [a, b] = rangePart!.split("-");
      start = Number(a);
      end = b === undefined ? start : Number(b);
      if (!Number.isInteger(start) || !Number.isInteger(end)) return new Set();
    }
    for (let v = start; v <= end; v += step) {
      values.add(wrapZero && v === 7 ? 0 : v);
    }
  }
  return values;
}

/** Whether a 5-field cron expression matches any UTC minute in `(from, to]`. */
export function cronDue(expr: string, from: number, to: number): boolean {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return false;
  const [minF, hourF, domF, monthF, dowF] = parts as [string, string, string, string, string];
  const mins = parseCronField(minF, 0, 59);
  const hours = parseCronField(hourF, 0, 23);
  const doms = parseCronField(domF, 1, 31);
  const months = parseCronField(monthF, 1, 12);
  const dows = parseCronField(dowF, 0, 7, true);
  const domWild = domF === "*";
  const dowWild = dowF === "*";
  return eachMinute(from, to, (d) => {
    if (
      !mins.has(d.getUTCMinutes()) ||
      !hours.has(d.getUTCHours()) ||
      !months.has(d.getUTCMonth() + 1)
    )
      return false;
    const domOk = doms.has(d.getUTCDate());
    const dowOk = dows.has(d.getUTCDay());
    return !domWild && !dowWild ? domOk || dowOk : domOk && dowOk;
  });
}
