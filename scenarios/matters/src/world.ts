import { execFile, execFileSync, spawnSync } from "node:child_process";
import { randomInt } from "node:crypto";
import * as fs from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { Clock } from "../../src/clock.ts";
import { sandboxProfile } from "../../src/login.ts";
import { listFiles, walk } from "../../src/scenario.ts";
import type { ServiceSpec } from "../../src/scenario.ts";
import { CLI_CLIENT_SOURCE, ServiceCliServer } from "./service-cli.ts";
import type { GitRepoSpec, PersonFixture, RawSessionSpec } from "./types.ts";
import { LocalWebServer } from "./webserver.ts";

const LETTERS = "abcdefghijkmnpqrstuvwxyz23456789";
const newWorldId = (): string =>
  `m${Array.from({ length: 8 }, () => LETTERS[randomInt(LETTERS.length)]).join("")}`;

export interface SowuuCheckout {
  dir: string;
  version: string;
  isBehind: boolean;
}

/** Validates a built Sowuu checkout and returns its commit fingerprint. */
export function inspectSowuuCheckout(dir: string): SowuuCheckout {
  const full = resolve(dir);
  const cliEntry = join(full, "packages/cli/dist/main.mjs");
  const skillFile = join(full, "skills/sowuu/SKILL.md");
  if (!fs.existsSync(cliEntry)) {
    throw new Error(`${full} is not built: packages/cli/dist/main.mjs is missing`);
  }
  if (!fs.existsSync(skillFile)) {
    throw new Error(`${full} is missing skills/sowuu/SKILL.md`);
  }
  const git = (...args: string[]) =>
    execFileSync("git", ["--no-optional-locks", "-C", full, ...args], {
      encoding: "utf8",
    }).trim();
  const parts = ["--", "packages", "apps", "extensions", "skills"];
  const dirty = git("status", "--porcelain", ...parts) !== "";
  const version = `${git("log", "-1", "--format=%h", "--abbrev=8", ...parts)}${dirty ? "+" : ""}`;
  const builtMs = fs.statSync(cliEntry).mtimeMs;
  const commitMs = Number(git("log", "-1", "--format=%ct", ...parts)) * 1000;
  return { dir: full, version, isBehind: builtMs < commitMs };
}

/** Installs the built `sowuu` CLI into a standalone directory so runs never see the source repo. */
export function installSowuuCli(checkout: SowuuCheckout, cacheRoot: string): string {
  const key = checkout.version.endsWith("+")
    ? `${checkout.version}-${process.pid}`
    : checkout.version;
  const target = join(cacheRoot, "versions", key);
  if (fs.existsSync(join(target, "node_modules")) && fs.existsSync(join(target, "dist/main.mjs"))) {
    return target;
  }
  fs.mkdirSync(dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.${randomInt(100_000)}`;
  fs.rmSync(temp, { recursive: true, force: true });
  const from = join(checkout.dir, "packages/cli");
  fs.cpSync(join(from, "dist"), join(temp, "dist"), { recursive: true });
  const pkg = JSON.parse(fs.readFileSync(join(from, "package.json"), "utf8")) as Record<
    string,
    unknown
  >;
  const cleaned = { ...pkg, devDependencies: undefined, scripts: undefined };
  fs.writeFileSync(join(temp, "package.json"), `${JSON.stringify(cleaned, null, 2)}\n`);
  execFileSync(
    "pnpm",
    [
      "install",
      "--prod",
      "--prefer-offline",
      "--ignore-workspace",
      "--ignore-scripts",
      "--config.node-linker=hoisted",
    ],
    {
      cwd: temp,
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        HOME: process.env.HOME ?? "/tmp",
        TMPDIR: process.env.TMPDIR ?? "/tmp",
        npm_config_userconfig: "/dev/null",
      },
      stdio: "pipe",
    },
  );
  fs.rmSync(target, { recursive: true, force: true });
  fs.renameSync(temp, target);
  return target;
}

const openWorlds = new Set<MatterWorld>();

export async function closeAllWorlds(): Promise<void> {
  await Promise.all([...openWorlds].map((w) => w.close().catch(() => {})));
}

export interface MatterWorldOptions {
  fixture: PersonFixture;
  mode: "sowuu" | "no-sowuu";
  sowuuCheckout?: SowuuCheckout;
  installedSowuu?: string;
}

/** Isolated sandboxed home directory, local web server, pretend CLIs, git repos, and optional Sowuu store. */
export class MatterWorld {
  readonly id: string;
  readonly root: string;
  readonly home: string;
  readonly bin: string;
  readonly lib: string;
  readonly clock: Clock;
  readonly env: Record<string, string>;
  readonly web: LocalWebServer;
  #cliServer: ServiceCliServer | null = null;
  readonly mode: "sowuu" | "no-sowuu";
  readonly #fixture: PersonFixture;
  readonly #baselineDir: string;

  constructor(options: MatterWorldOptions) {
    this.#fixture = options.fixture;
    this.mode = options.mode;
    this.id = newWorldId();
    // Short path under /private/tmp so macOS Unix domain socket paths stay well below 104 bytes.
    this.root = join("/private/tmp", this.id);
    this.home = join(this.root, options.fixture.person);
    this.bin = join(this.root, "bin");
    this.lib = join(this.root, "lib");
    this.#baselineDir = join(this.root, "baseline");
    const tmp = join(this.root, "tmp");

    for (const dir of [this.home, this.bin, this.lib, tmp]) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    for (const dir of [".claude", ".codex", ".kimi"]) {
      fs.mkdirSync(join(this.home, dir), { recursive: true });
    }

    this.clock = new Clock(this.lib);
    this.clock.set(Date.parse(options.fixture.now));
    this.web = new LocalWebServer(options.fixture.webPages);

    this.env = {
      HOME: this.home,
      USER: options.fixture.person,
      LOGNAME: options.fixture.person,
      SHELL: "/bin/bash",
      LANG: "en_US.UTF-8",
      TERM: "dumb",
      TMPDIR: tmp,
      npm_config_offline: "true",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: join(this.home, ".gitconfig"),
      ...this.clock.env(),
      ...(options.mode === "sowuu" ? { SOWUU_HOME: join(this.home, ".sowuu") } : {}),
      PATH: [this.bin, "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"),
    };

    this.#installBaseCommands(options);
    openWorlds.add(this);
  }

  get cliServer(): ServiceCliServer | null {
    return this.#cliServer;
  }

  get sandbox(): string {
    const base = sandboxProfile({
      read: [this.root],
      write: [this.home, this.env.TMPDIR!],
    });
    const extra = [
      '(allow file-read* (subpath "/private/etc/ssl"))',
      ...(this.web.port > 0
        ? [`(allow network-outbound (remote ip "localhost:${this.web.port}"))`]
        : []),
    ];
    return `${base}\n${extra.join("\n")}\n`;
  }

  async init(options: MatterWorldOptions): Promise<void> {
    await this.web.start();
    const webUrl = this.web.port > 0 ? this.web.baseUrl : "";
    const sub = (text: string) => (webUrl ? text.replaceAll("{{WEB_URL}}", webUrl) : text);

    if (this.#fixture.services.length > 0) {
      const specs: ServiceSpec[] = this.#fixture.services.map(
        (spec) => JSON.parse(sub(JSON.stringify(spec))) as ServiceSpec,
      );
      const cli = new ServiceCliServer(specs, join(this.lib, "svc.sock"), () => this.clock.now());
      await cli.start();
      this.#cliServer = cli;
      fs.writeFileSync(join(this.lib, "cli-client.mjs"), CLI_CLIENT_SOURCE);
      for (const spec of specs) {
        this.#writeNodeWrapper(spec.name, join(this.lib, "cli-client.mjs"), spec.name);
      }
    }

    fs.writeFileSync(
      join(this.home, ".gitconfig"),
      `[user]\n\tname = ${this.#fixture.person}\n\temail = ${this.#fixture.person}@example.com\n[init]\n\tdefaultBranch = main\n`,
    );

    for (const repo of this.#fixture.repos) {
      this.#createRepo(repo, sub);
    }

    if (this.mode === "sowuu") {
      if (!options.sowuuCheckout || !options.installedSowuu) {
        throw new Error("sowuu mode requires sowuuCheckout and installedSowuu");
      }
      this.#setupSowuu(options.sowuuCheckout, sub);
    } else {
      this.#setupPlain(sub);
    }

    this.clock.set(Date.parse(this.#fixture.now));
    this.#saveBaseline();
  }

  /** Runs a command inside this world's macOS sandbox asynchronously so in-process servers stay responsive. */
  runSandboxed(
    command: string,
    args: string[],
    cwd = this.home,
    timeoutMs = 60_000,
  ): Promise<{ ok: boolean; code: number; out: string; err: string }> {
    const program = command.includes("/") ? command : join(this.bin, command);
    const resolved = fs.existsSync(program) ? program : command;
    return new Promise((resolveRun) => {
      const child = execFile(
        "/usr/bin/sandbox-exec",
        ["-p", this.sandbox, resolved, ...args],
        {
          cwd,
          env: this.env,
          encoding: "utf8",
          timeout: timeoutMs,
          killSignal: "SIGKILL",
          maxBuffer: 16 * 1024 * 1024,
        },
        (error, stdout, stderr) => {
          const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
          resolveRun({ ok: code === 0, code, out: stdout ?? "", err: stderr ?? "" });
        },
      );
      child.stdin?.end();
    });
  }

  /** Computes unified diff of user files (excluding internal tool state) relative to pre-run baseline. */
  diffSinceStart(): string {
    const exclude = [
      ".claude",
      ".codex",
      ".kimi",
      ".sowuu",
      ".gitconfig",
      ".git",
      "Library",
      ".DS_Store",
    ];
    const res = spawnSync(
      "/usr/bin/diff",
      ["-ruN", ...exclude.map((name) => `--exclude=${name}`), this.#baselineDir, this.home],
      { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
    );
    const cleaned = (res.stdout ?? "")
      .replaceAll(this.home, "after")
      .replaceAll(this.#baselineDir, "before");
    return cleaned.length > 100_000 ? `${cleaned.slice(0, 100_000)}\n… (cut)\n` : cleaned;
  }

  async close(): Promise<void> {
    openWorlds.delete(this);
    if (this.mode === "sowuu" && fs.existsSync(join(this.bin, "sowuu"))) {
      try {
        execFileSync(join(this.bin, "sowuu"), ["daemon", "stop"], {
          cwd: this.home,
          env: this.env,
          stdio: "ignore",
          timeout: 10_000,
        });
      } catch {
        // Daemon was not running.
      }
    }
    if (this.cliServer) await this.cliServer.stop().catch(() => {});
    await this.web.stop().catch(() => {});
    this.#killWorldProcesses();
    fs.rmSync(this.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }

  #installBaseCommands(options: MatterWorldOptions): void {
    const nodeDst = join(this.bin, "node");
    fs.copyFileSync(fs.realpathSync(process.execPath), nodeDst, fs.constants.COPYFILE_FICLONE);
    const python = "/Library/Developer/CommandLineTools/usr/bin/python3";
    if (fs.existsSync(python)) fs.symlinkSync(python, join(this.bin, "python3"));
    // Real git binary (avoids Apple's /usr/bin/git xcrun shim failing inside sandbox-exec).
    const cltGit = "/Library/Developer/CommandLineTools/usr/bin/git";
    if (fs.existsSync(cltGit)) fs.symlinkSync(cltGit, join(this.bin, "git"));
    fs.writeFileSync(join(this.bin, "date"), this.clock.dateCommand(), { mode: 0o755 });
    for (const cmd of ["/bin/hostname", "/usr/bin/uname"]) {
      fs.writeFileSync(
        join(this.bin, basename(cmd)),
        `#!/bin/sh\n${cmd} "$@" | sed "s/$(/usr/bin/uname -n)/${this.#fixture.deviceName}/"\n`,
        { mode: 0o755 },
      );
    }
    if (options.mode === "sowuu" && options.installedSowuu) {
      const opt = join(this.root, "opt/sowuu");
      cloneDir(options.installedSowuu, opt);
      this.#writeNodeWrapper("sowuu", join(opt, "dist/main.mjs"));
    }
  }

  #writeNodeWrapper(name: string, scriptPath: string, ...fixedArgs: string[]): void {
    const args = [join(this.bin, "node"), scriptPath, ...fixedArgs]
      .map((part) => `"${part}"`)
      .join(" ");
    fs.writeFileSync(join(this.bin, name), `#!/bin/sh\nexec ${args} "$@"\n`, { mode: 0o755 });
  }

  #createRepo(repo: GitRepoSpec, sub: (text: string) => string): void {
    const dir = join(this.home, repo.path);
    fs.mkdirSync(dir, { recursive: true });
    const git = (args: string[], at?: string, author?: string) => {
      const env: Record<string, string> = {
        ...this.env,
        ...(at ? { GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at } : {}),
        ...(author
          ? {
              GIT_AUTHOR_NAME: author,
              GIT_COMMITTER_NAME: author,
              GIT_AUTHOR_EMAIL: `${author.toLowerCase().replace(/[^a-z0-9]+/g, ".")}@example.com`,
              GIT_COMMITTER_EMAIL: `${author.toLowerCase().replace(/[^a-z0-9]+/g, ".")}@example.com`,
            }
          : {}),
      };
      execFileSync("/usr/bin/git", args, { cwd: dir, env, stdio: "pipe" });
    };
    git(["init", "-q", "-b", repo.defaultBranch]);
    const createdBranches = new Set<string>([repo.defaultBranch]);
    let currentBranch = repo.defaultBranch;
    for (const commit of repo.commits) {
      if (!createdBranches.has(commit.branch)) {
        const base = commit.fromBranch ?? repo.defaultBranch;
        if (currentBranch !== base) git(["checkout", "-q", base]);
        git(["checkout", "-q", "-b", commit.branch]);
        createdBranches.add(commit.branch);
        currentBranch = commit.branch;
      } else if (currentBranch !== commit.branch) {
        git(["checkout", "-q", commit.branch]);
        currentBranch = commit.branch;
      }
      const epochSec = Date.parse(commit.at) / 1000;
      for (const [relPath, rawContent] of Object.entries(commit.files)) {
        const full = join(dir, relPath);
        fs.mkdirSync(dirname(full), { recursive: true });
        fs.writeFileSync(full, sub(rawContent));
        fs.utimesSync(full, epochSec, epochSec);
      }
      git(["add", "-A"]);
      git(["commit", "-q", "--allow-empty", "-m", commit.message], commit.at, commit.author);
    }
    git(["checkout", "-q", repo.checkoutBranch]);
  }

  #setupSowuu(checkout: SowuuCheckout, sub: (text: string) => string): void {
    for (const agentDir of [".claude", ".codex"]) {
      fs.cpSync(join(checkout.dir, "skills/sowuu"), join(this.home, agentDir, "skills/sowuu"), {
        recursive: true,
      });
    }
    const sowuu = (...args: string[]) =>
      execFileSync(join(this.bin, "sowuu"), args, {
        cwd: this.home,
        env: this.env,
        encoding: "utf8",
        stdio: "pipe",
      });
    const stopDaemon = () => {
      try {
        sowuu("daemon", "stop");
      } catch {
        // Not running.
      }
    };

    const firstTime = this.#fixture.revisions[0]?.at ?? this.#fixture.now;
    this.clock.set(Date.parse(firstTime));
    sowuu("init", "--root", join(this.home, "sowuu"), "--name", this.#fixture.deviceName);
    stopDaemon();

    // Write the neutral intro page for `sowuu agents add`.
    const meFile = join(this.home, "sowuu/personal/note", this.#fixture.meNote.id, "index.md");
    fs.mkdirSync(dirname(meFile), { recursive: true });
    fs.writeFileSync(
      meFile,
      `# ${this.#fixture.meNote.title}\n\n${sub(this.#fixture.meNote.sowuuBody).trim()}\n`,
    );
    const firstSec = Date.parse(firstTime) / 1000;
    fs.utimesSync(meFile, firstSec, firstSec);

    // Write collected agent sessions grouped by chronological stage so history dates stay realistic.
    const sortedSessions = [...this.#fixture.rawSessions].sort((a, b) =>
      a.updated.localeCompare(b.updated),
    );
    let sessionCursor = 0;

    // Replay chronological revision stages so `sowuu history` and `sowuu diff` record real multi-week edits.
    for (const stage of this.#fixture.revisions) {
      this.clock.set(Date.parse(stage.at));
      const sec = Date.parse(stage.at) / 1000;
      while (
        sessionCursor < sortedSessions.length &&
        sortedSessions[sessionCursor]!.updated <= stage.at
      ) {
        const sess = sortedSessions[sessionCursor++]!;
        this.#writeSowuuSession(sess, sub);
      }
      for (const file of stage.files) {
        const dest = join(this.home, "sowuu/personal", file.sowuuPath);
        fs.mkdirSync(dirname(dest), { recursive: true });
        fs.writeFileSync(dest, sub(file.content));
        fs.utimesSync(dest, sec, sec);
      }
      sowuu("scan");
      stopDaemon();
    }

    if (sessionCursor < sortedSessions.length) {
      const lastSess = sortedSessions.at(-1)!;
      this.clock.set(Date.parse(lastSess.updated));
      while (sessionCursor < sortedSessions.length) {
        this.#writeSowuuSession(sortedSessions[sessionCursor++]!, sub);
      }
      sowuu("scan");
      stopDaemon();
    }

    this.clock.set(Date.parse(this.#fixture.now));
    sowuu("agents", "add", join(this.home, "sowuu/personal/note", this.#fixture.meNote.id));
    stopDaemon();
  }

  #writeSowuuSession(sess: RawSessionSpec, sub: (text: string) => string): void {
    const dir = join(this.home, "sowuu/personal/agent-session", sess.agent, sess.device, sess.id);
    fs.mkdirSync(dir, { recursive: true });
    const file = join(dir, "index.md");
    fs.writeFileSync(file, sub(formatSowuuSession(sess, this.home)));
    const sec = Date.parse(sess.updated) / 1000;
    fs.utimesSync(file, sec, sec);
  }

  #setupPlain(sub: (text: string) => string): void {
    // Write neutral CLAUDE.md / AGENTS.md with the same high-level identity (no hints, no Sowuu).
    const intro = `# ${this.#fixture.meNote.title}\n\n${sub(this.#fixture.meNote.plainBody).trim()}\n`;
    fs.writeFileSync(join(this.home, ".claude/CLAUDE.md"), intro);
    fs.writeFileSync(join(this.home, ".codex/AGENTS.md"), intro);

    for (const stage of this.#fixture.revisions) {
      const sec = Date.parse(stage.at) / 1000;
      for (const file of stage.files) {
        if (!file.plainPath) continue;
        const dest = join(this.home, file.plainPath);
        fs.mkdirSync(dirname(dest), { recursive: true });
        fs.writeFileSync(dest, sub(file.content));
        fs.utimesSync(dest, sec, sec);
      }
    }

    // Write raw JSONL agent logs so past conversations exist in their native, unindexed tool formats.
    for (const sess of this.#fixture.rawSessions) {
      writeRawSessionJsonl(this.home, sess, sub);
    }
  }

  #saveBaseline(): void {
    fs.mkdirSync(this.#baselineDir, { recursive: true });
    for (const entry of fs.readdirSync(this.home)) {
      if (
        [".claude", ".codex", ".kimi", ".sowuu", ".gitconfig", "Library", ".DS_Store"].includes(
          entry,
        )
      ) {
        continue;
      }
      cloneDir(join(this.home, entry), join(this.#baselineDir, entry));
    }
  }

  #killWorldProcesses(): void {
    try {
      const text = execFileSync("/bin/ps", ["-axo", "pid=,ppid=,comm="], { encoding: "utf8" });
      const rows = text
        .trim()
        .split("\n")
        .map((line) => line.trim().split(/\s+/, 3));
      const mine = new Set<number>();
      for (const [pid, , cmd] of rows) {
        if (cmd?.startsWith(`${this.root}/`)) mine.add(Number(pid));
      }
      for (let prev = -1; prev !== mine.size;) {
        prev = mine.size;
        for (const [pid, ppid] of rows) {
          if (mine.has(Number(ppid))) mine.add(Number(pid));
        }
      }
      for (const pid of mine) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // Already exited.
        }
      }
    } catch {
      // Ignore ps failure during teardown.
    }
  }
}

function formatSowuuSession(sess: RawSessionSpec, home: string): string {
  const fullCwd = sess.cwd.startsWith("~/") ? join(home, sess.cwd.slice(2)) : sess.cwd;
  const frontmatter = [
    "---",
    `agent: ${sess.agent}`,
    `date: ${JSON.stringify(sess.started)}`,
    `updated: ${JSON.stringify(sess.updated)}`,
    `directory: ${JSON.stringify(fullCwd)}`,
    `project: ${JSON.stringify(sess.project)}`,
    `model: ${JSON.stringify(sess.model)}`,
    "---",
  ].join("\n");
  const turns = sess.messages
    .map((m) => `## ${m.role === "user" ? "User" : "Assistant"}\n\n${m.text}`)
    .join("\n\n");
  return `${frontmatter}\n\n# ${sess.title}\n\n${turns}\n`;
}

function writeRawSessionJsonl(
  home: string,
  sess: RawSessionSpec,
  sub: (text: string) => string,
): void {
  const fullCwd = sess.cwd.startsWith("~/") ? join(home, sess.cwd.slice(2)) : sess.cwd;
  let targetFile: string;
  let lines: string[];
  if (sess.agent === "claude-code") {
    const slug = fullCwd.replaceAll("/", "-");
    targetFile = join(home, ".claude/projects", slug, `${sess.id}.jsonl`);
    lines = sess.messages.map((m) =>
      JSON.stringify({
        timestamp: m.at,
        cwd: fullCwd,
        type: m.role,
        sessionId: sess.id,
        message: { role: m.role, content: sub(m.text), model: sess.model },
      }),
    );
  } else if (sess.agent === "codex") {
    const day = sess.started.slice(0, 10).replaceAll("-", "/");
    targetFile = join(home, ".codex/sessions", day, `${sess.id}.jsonl`);
    lines = [
      JSON.stringify({
        timestamp: sess.started,
        type: "session_meta",
        payload: { id: sess.id, cwd: fullCwd, model: sess.model },
      }),
      ...sess.messages.map((m) =>
        JSON.stringify({
          timestamp: m.at,
          type: "response_item",
          payload: { role: m.role, type: "message", content: [{ text: sub(m.text) }] },
        }),
      ),
    ];
  } else {
    targetFile = join(home, ".kimi/sessions", `${sess.id}.jsonl`);
    lines = sess.messages.map((m) =>
      JSON.stringify({
        timestamp: m.at,
        cwd: fullCwd,
        model: sess.model,
        role: m.role,
        content: sub(m.text),
      }),
    );
  }
  fs.mkdirSync(dirname(targetFile), { recursive: true });
  fs.writeFileSync(targetFile, `${lines.join("\n")}\n`);
  const sec = Date.parse(sess.updated) / 1000;
  fs.utimesSync(targetFile, sec, sec);
}

const CLONE_PERL = "exit(syscall(462, -2, $ARGV[0], -2, $ARGV[1], 0) == 0 ? 0 : 1)";

function cloneDir(from: string, to: string): void {
  fs.rmSync(to, { recursive: true, force: true });
  fs.mkdirSync(dirname(to), { recursive: true });
  const isDir = fs.statSync(from).isDirectory();
  if (isDir) {
    for (const { path, entry } of walk(from)) {
      if (entry.isSocket()) fs.rmSync(join(from, path), { force: true });
    }
  }
  if (spawnSync("/usr/bin/perl", ["-e", CLONE_PERL, from, to]).status === 0) return;
  fs.rmSync(to, { recursive: true, force: true });
  execFileSync("/bin/cp", ["-cRp", from, to]);
}

export { listFiles };
