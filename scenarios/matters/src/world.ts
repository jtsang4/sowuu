import { execFile, execFileSync, spawnSync } from "node:child_process";
import { createHash, randomInt } from "node:crypto";
import * as fs from "node:fs";
import { hostname as osHostname } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { Clock } from "../../src/clock.ts";

const execFileAsync = promisify(execFile);
import { sandboxProfile } from "../../src/login.ts";
import { listFiles, walk } from "../../src/scenario.ts";
import type { ServiceSpec } from "../../src/scenario.ts";
import { CLI_CLIENT_SOURCE, ServiceCliServer } from "./service-cli.ts";
import { UNRECORDED_HARNESS } from "./types.ts";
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

/**
 * Git fingerprint of the harness itself. Two sides of a comparison must be built by the same harness: a change to how
 * a world is laid out (folders, session files, what each side is given) silently decides the result otherwise.
 */
export function harnessVersion(): string {
  const here = join(import.meta.dirname, "..");
  const parts = ["--", here, join(here, "../src")];
  try {
    const git = (...args: string[]) =>
      execFileSync("git", ["--no-optional-locks", "-C", here, ...args], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    const dirty = git("status", "--porcelain", ...parts) !== "";
    const commit = git("log", "-1", "--format=%h", "--abbrev=8", ...parts);
    return commit ? `${commit}${dirty ? "+" : ""}` : UNRECORDED_HARNESS;
  } catch {
    return UNRECORDED_HARNESS;
  }
}

/**
 * Every name this computer answers to. `uname -n` and `os.hostname()` give different ones here, and the sandbox cannot
 * deny them: the program under test falls back to `hostname()` for the name of the device.
 */
function realComputerNames(): string[] {
  const names = new Set<string>();
  const add = (raw: string) => {
    const name = raw.trim();
    if (name.length < 4) return;
    names.add(name);
    const short = name.split(".")[0]!;
    if (short.length >= 4) names.add(short);
    for (const part of short.split(/[-_]/)) if (part.length >= 4) names.add(part);
  };
  add(osHostname());
  try {
    add(execFileSync("/usr/bin/uname", ["-n"], { encoding: "utf8" }));
  } catch {
    // Not macOS, or no uname.
  }
  return [...names].sort((a, b) => b.length - a.length);
}

const REAL_COMPUTER_NAMES = realComputerNames();

/** Replaces any name of this computer with the invented device, so nothing saved or sent to a model carries it. */
export function scrubComputer(text: string, device: string): string {
  let out = text;
  for (const name of REAL_COMPUTER_NAMES) out = out.replaceAll(name, device);
  return out;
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
  readonly #linkedFolders = new Set<string>();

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
    // The world owns a directory from here on, so `closeAllWorlds` must know it even if the rest of setup throws.
    openWorlds.add(this);
    for (const dir of [".claude", ".codex", ".kimi-code"]) {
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
      CLAUDE_CONFIG_DIR: join(this.home, ".claude"),
      CODEX_HOME: join(this.home, ".codex"),
      KIMI_CODE_HOME: join(this.home, ".kimi-code"),
      npm_config_offline: "true",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: join(this.home, ".gitconfig"),
      ...this.clock.env(),
      ...(options.mode === "sowuu" ? { SOWUU_HOME: join(this.home, ".sowuu") } : {}),
      PATH: [this.bin, "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"),
    };

    this.#installBaseCommands(options);
  }

  get deviceName(): string {
    return this.#fixture.deviceName;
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
      await this.#setupSowuu(options.sowuuCheckout, sub);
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
      ".kimi-code",
      ".sowuu",
      ".gitconfig",
      ".git",
      "Library",
      ".DS_Store",
      ...this.#linkedFolders,
    ];
    const res = spawnSync(
      "/usr/bin/diff",
      ["-ruN", ...exclude.map((name) => `--exclude=${name}`), this.#baselineDir, this.home],
      { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
    );
    const cleaned = scrubComputer(
      (res.stdout ?? "").replaceAll(this.home, "after").replaceAll(this.#baselineDir, "before"),
      this.#fixture.deviceName,
    );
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
    // The sandbox denies the host-name sysctl, so these answer with the invented device name themselves instead of
    // editing the real answer out of the real command.
    const device = this.#fixture.deviceName;
    fs.writeFileSync(join(this.bin, "hostname"), `#!/bin/sh\necho "${device}"\n`, { mode: 0o755 });
    fs.writeFileSync(
      join(this.bin, "uname"),
      `#!/bin/sh\ncase "$*" in\n` +
        `  *a*) echo "$(/usr/bin/uname -s) ${device} $(/usr/bin/uname -r) $(/usr/bin/uname -v) $(/usr/bin/uname -m)" ;;\n` +
        `  *n*) echo "${device}" ;;\n` +
        `  *) exec /usr/bin/uname "$@" ;;\n` +
        `esac\n`,
      { mode: 0o755 },
    );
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

  async #setupSowuu(checkout: SowuuCheckout, sub: (text: string) => string): Promise<void> {
    for (const agentDir of [".claude", ".codex"]) {
      fs.cpSync(join(checkout.dir, "skills/sowuu"), join(this.home, agentDir, "skills/sowuu"), {
        recursive: true,
      });
    }
    const sowuu = async (...args: string[]): Promise<string> => {
      const { stdout } = await execFileAsync(join(this.bin, "sowuu"), args, {
        cwd: this.home,
        env: this.env,
        encoding: "utf8",
        timeout: 120_000,
        maxBuffer: 16 * 1024 * 1024,
      });
      return stdout;
    };
    const stopDaemon = async (): Promise<void> => {
      try {
        await sowuu("daemon", "stop");
      } catch {
        // Not running.
      }
    };
    const listSubs = async (): Promise<
      {
        id: string;
        extension: string;
        source: string;
        params?: Record<string, string>;
        state?: { running?: boolean; lastRun?: number | null; error?: string | null };
      }[]
    > =>
      JSON.parse(await sowuu("--json", "sub", "ls")) as {
        id: string;
        extension: string;
        source: string;
        params?: Record<string, string>;
        state?: { running?: boolean; lastRun?: number | null; error?: string | null };
      }[];

    const waitSubsIdle = async (): Promise<
      {
        id: string;
        extension: string;
        source: string;
        params?: Record<string, string>;
        state?: { running?: boolean; lastRun?: number | null; error?: string | null };
      }[]
    > => {
      const deadline = Date.now() + 30_000;
      for (;;) {
        const subs = await listSubs();
        if (subs.every((s) => !s.state?.running)) return subs;
        if (Date.now() > deadline) {
          throw new Error(`Timed out waiting for subscriptions to finish: ${JSON.stringify(subs)}`);
        }
        await new Promise((r) => setTimeout(r, 150));
      }
    };

    const runSubOnce = async (id: string): Promise<void> => {
      await waitSubsIdle();
      await sowuu("sub", "run", id);
      await waitSubsIdle();
    };

    const firstTime = this.#fixture.revisions[0]?.at ?? this.#fixture.now;
    this.clock.set(Date.parse(firstTime));
    await sowuu("init", "--root", join(this.home, "sowuu"), "--name", this.#fixture.deviceName);
    await stopDaemon();

    // Write the neutral intro page for `sowuu agents add`.
    const meFile = join(this.home, "sowuu/personal/note", this.#fixture.meNote.id, "index.md");
    fs.mkdirSync(dirname(meFile), { recursive: true });
    fs.writeFileSync(
      meFile,
      `# ${this.#fixture.meNote.title}\n\n${sub(this.#fixture.meNote.sowuuBody).trim()}\n`,
    );
    const firstSec = Date.parse(firstTime) / 1000;
    fs.utimesSync(meFile, firstSec, firstSec);

    // Pure synchronous JS reader for `personal-sources` web pages (no model calls).
    const readerFile = join(this.lib, "ps-reader.js");
    fs.writeFileSync(readerFile, PERSONAL_SOURCE_READER);
    const tryScript = join(this.home, "sowuu/skills/personal-sources/scripts/try.ts");
    const keepScript = join(this.home, "sowuu/skills/personal-sources/scripts/keep.ts");

    const sortedSessions = [...this.#fixture.rawSessions].sort((a, b) =>
      a.updated.localeCompare(b.updated),
    );
    let sessionCursor = 0;

    const takenOverFolders = new Set<string>();
    const sessionSubs = new Map<RawSessionSpec["agent"], string>();
    const webSubs = new Map<string, string>();

    const collectSessions = async (
      agents: Set<RawSessionSpec["agent"]>,
      stageMs: number,
    ): Promise<void> => {
      for (const agent of agents) {
        const existingId = sessionSubs.get(agent);
        if (!existingId) {
          await waitSubsIdle();
          await sowuu("sub", "add", `agent-sessions/${agent}`);
          const subs = await waitSubsIdle();
          const found = subs.find((s) => s.extension === "agent-sessions" && s.source === agent);
          if (!found) throw new Error(`Failed to locate agent-sessions/${agent} subscription`);
          sessionSubs.set(agent, found.id);
        } else {
          const subs = await waitSubsIdle();
          const cur = subs.find((s) => s.id === existingId);
          if ((cur?.state?.lastRun ?? 0) < stageMs) {
            await runSubOnce(existingId);
          }
        }
      }
    };

    const collectWebPage = async (
      sowuuPath: string,
      rawContent: string,
      stageMs: number,
    ): Promise<void> => {
      if (!fs.existsSync(tryScript)) {
        throw new Error("This person's Sowuu world needs the built-in personal-sources extension.");
      }
      const slugMatch = /^personal-source\/([^/]+)\/index\.md$/.exec(sowuuPath);
      const urlMatch = /^from:\s*"?\{\{WEB_URL\}\}([^"\s]+)"?/m.exec(rawContent);
      if (!slugMatch || !urlMatch) {
        throw new Error(`Unsupported personal-source entry without WEB_URL: ${sowuuPath}`);
      }
      const slug = slugMatch[1]!;
      const urlPath = urlMatch[1]!;

      const existingId = webSubs.get(slug);
      if (!existingId) {
        await waitSubsIdle();
        const fullUrl = `${this.web.baseUrl}${urlPath}`;
        const tryOut = await sowuu(
          "run",
          tryScript,
          "--name",
          slug,
          "--url",
          fullUrl,
          "--reader",
          readerFile,
        );
        const token = /Preview:\s*(\S+)/.exec(tryOut)?.[1];
        if (!token) throw new Error(`personal-sources try.ts returned no preview token: ${tryOut}`);
        await sowuu("run", keepScript, "--name", slug, "--preview", token);
        await sowuu("sub", "add", "personal-sources/web", `name=${slug}`);
        const subs = await waitSubsIdle();
        const found = subs.find(
          (s) =>
            s.extension === "personal-sources" && s.source === "web" && s.params?.name === slug,
        );
        if (!found)
          throw new Error(`Failed to locate personal-sources/web subscription for ${slug}`);
        webSubs.set(slug, found.id);
      } else {
        const subs = await waitSubsIdle();
        const cur = subs.find((s) => s.id === existingId);
        if ((cur?.state?.lastRun ?? 0) < stageMs) {
          await runSubOnce(existingId);
        }
      }
    };

    // Replay chronological stages: stage all files, raw sessions, and web overrides BEFORE waking the daemon.
    for (const stage of this.#fixture.revisions) {
      const stageMs = Date.parse(stage.at);
      this.clock.set(stageMs);
      const sec = stageMs / 1000;

      const newFolders: { topDir: string; resDir: string }[] = [];
      const webUpdates: { sowuuPath: string; content: string }[] = [];
      let wroteUserFiles = false;

      for (const file of stage.files) {
        if (file.plainPath === null) {
          const urlMatch = /^from:\s*"?\{\{WEB_URL\}\}([^"\s]+)"?/m.exec(file.content);
          if (urlMatch) {
            this.web.setPageOverride(urlMatch[1]!, stripFrontmatter(file.content));
          }
          webUpdates.push({ sowuuPath: file.sowuuPath, content: file.content });
          continue;
        }
        const { topDir, rest } = splitTopFolder(file.plainPath);
        const resDir = join(this.home, "sowuu/personal/note", topDir.toLowerCase());
        const dest = join(resDir, rest);
        fs.mkdirSync(dirname(dest), { recursive: true });
        fs.writeFileSync(dest, sub(file.content));
        fs.utimesSync(dest, sec, sec);
        wroteUserFiles = true;
        if (!takenOverFolders.has(topDir)) {
          takenOverFolders.add(topDir);
          newFolders.push({ topDir, resDir });
        }
      }

      const agentsTouched = new Set<RawSessionSpec["agent"]>();
      while (
        sessionCursor < sortedSessions.length &&
        sortedSessions[sessionCursor]!.updated <= stage.at
      ) {
        const sess = sortedSessions[sessionCursor++]!;
        writeRawSessionJsonl(this.home, sess, sub);
        agentsTouched.add(sess.agent);
      }

      for (const { topDir, resDir } of newFolders) {
        await sowuu("scan", "--create-index", resDir);
        const linkPath = join(this.home, topDir);
        if (!fs.existsSync(linkPath)) {
          fs.symlinkSync(resDir, linkPath);
          this.#linkedFolders.add(topDir);
        }
      }
      if (wroteUserFiles && newFolders.length === 0) {
        await sowuu("scan");
      }

      if (agentsTouched.size > 0) {
        await collectSessions(agentsTouched, stageMs);
      }

      for (const item of webUpdates) {
        await collectWebPage(item.sowuuPath, item.content, stageMs);
      }

      await waitSubsIdle();
      await stopDaemon();
    }

    if (sessionCursor < sortedSessions.length) {
      const lastSess = sortedSessions.at(-1)!;
      const lastMs = Date.parse(lastSess.updated);
      this.clock.set(lastMs);
      const agentsTouched = new Set<RawSessionSpec["agent"]>();
      while (sessionCursor < sortedSessions.length) {
        const sess = sortedSessions[sessionCursor++]!;
        writeRawSessionJsonl(this.home, sess, sub);
        agentsTouched.add(sess.agent);
      }
      await collectSessions(agentsTouched, lastMs);
      await waitSubsIdle();
      await stopDaemon();
    }

    // Restore live final web pages and sync subscriptions at `now` so nothing auto-fetches mid-run.
    this.web.clearPageOverrides();
    const nowMs = Date.parse(this.#fixture.now);
    this.clock.set(nowMs);
    const finalSubs = await waitSubsIdle();
    for (const s of finalSubs) {
      if ((s.state?.lastRun ?? 0) < nowMs) {
        await runSubOnce(s.id);
      }
    }
    await sowuu("agents", "add", join(this.home, "sowuu/personal/note", this.#fixture.meNote.id));
    await waitSubsIdle();
    await stopDaemon();
    this.web.clearRequests();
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
        [
          ".claude",
          ".codex",
          ".kimi",
          ".kimi-code",
          ".sowuu",
          ".gitconfig",
          "Library",
          ".DS_Store",
        ].includes(entry) ||
        this.#linkedFolders.has(entry)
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

const PERSONAL_SOURCE_READER = `function items(text) {
  const titleMatch = /^#\\s+(.+)$/m.exec(text);
  const title = titleMatch ? titleMatch[1].trim() : "Page";
  const dateMatch = /(?:Updated|Date|更新日期|版本日期)[：:]\\s*(\\d{4}-\\d{2}-\\d{2})/i.exec(text);
  const entry = { id: "page", title, body: text };
  if (dateMatch) entry.date = dateMatch[1];
  return [entry];
}
`;

function splitTopFolder(plainPath: string): { topDir: string; rest: string } {
  const slash = plainPath.indexOf("/");
  if (slash <= 0) {
    throw new Error(`Expected plainPath below a folder, got "${plainPath}"`);
  }
  return { topDir: plainPath.slice(0, slash), rest: plainPath.slice(slash + 1) };
}

function stripFrontmatter(text: string): string {
  const match = /^---\r?\n[\s\S]*?\r?\n---\r?\n*/.exec(text);
  return match ? text.slice(match[0].length) : text;
}

/** Deterministic RFC-4122 v4-shaped UUID so both homes use identical session filenames. */
export function sessionUuid(seed: string): string {
  const hex = createHash("sha256").update(seed).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function writeRawSessionJsonl(
  home: string,
  sess: RawSessionSpec,
  sub: (text: string) => string,
): void {
  const fullCwd = sess.cwd.startsWith("~/") ? join(home, sess.cwd.slice(2)) : sess.cwd;
  const slug = fullCwd.replaceAll("/", "-");
  const uuid = sessionUuid(`${sess.agent}:${sess.device}:${sess.id}`);
  const sec = Date.parse(sess.updated) / 1000;

  if (sess.agent === "claude-code") {
    const targetFile = join(home, ".claude/projects", slug, `${uuid}.jsonl`);
    const lines = [
      JSON.stringify({ type: "custom-title", customTitle: sess.title, sessionId: uuid }),
      ...sess.messages.map((m) =>
        JSON.stringify({
          timestamp: m.at,
          cwd: fullCwd,
          type: m.role,
          sessionId: uuid,
          message: {
            role: m.role,
            content: sub(m.text),
            ...(m.role === "assistant" ? { model: sess.model } : {}),
          },
        }),
      ),
    ];
    fs.mkdirSync(dirname(targetFile), { recursive: true });
    fs.writeFileSync(targetFile, `${lines.join("\n")}\n`);
    fs.utimesSync(targetFile, sec, sec);
  } else if (sess.agent === "codex") {
    const day = sess.started.slice(0, 10).replaceAll("-", "/");
    const stamp = sess.started.slice(0, 19).replaceAll(":", "-");
    const targetFile = join(home, ".codex/sessions", day, `rollout-${stamp}-${uuid}.jsonl`);
    const lines = [
      JSON.stringify({
        timestamp: sess.started,
        type: "session_meta",
        payload: { id: uuid, cwd: fullCwd, model: sess.model },
      }),
      ...sess.messages.map((m) =>
        JSON.stringify({
          timestamp: m.at,
          type: "response_item",
          payload: { type: "message", role: m.role, content: [{ text: sub(m.text) }] },
        }),
      ),
    ];
    fs.mkdirSync(dirname(targetFile), { recursive: true });
    fs.writeFileSync(targetFile, `${lines.join("\n")}\n`);
    fs.utimesSync(targetFile, sec, sec);
  } else {
    const sessDir = join(home, ".kimi-code/sessions", slug, `session_${sess.id}`);
    const stateFile = join(sessDir, "state.json");
    const wireFile = join(sessDir, "agents/main/wire.jsonl");
    const lines = [
      JSON.stringify({ type: "llm.request", model: sess.model, time: sess.started }),
      ...sess.messages.map((m) =>
        m.role === "user"
          ? JSON.stringify({
              type: "context.append_message",
              time: m.at,
              message: { role: "user", content: sub(m.text) },
            })
          : JSON.stringify({
              type: "context.append_loop_event",
              time: m.at,
              event: { type: "content.part", part: { type: "text", text: sub(m.text) } },
            }),
      ),
    ];
    fs.mkdirSync(dirname(wireFile), { recursive: true });
    fs.writeFileSync(stateFile, `${JSON.stringify({ title: sess.title, workDir: fullCwd })}\n`);
    fs.writeFileSync(wireFile, `${lines.join("\n")}\n`);
    fs.utimesSync(stateFile, sec, sec);
    fs.utimesSync(wireFile, sec, sec);
  }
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
