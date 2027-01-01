import { execFile, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test, vi } from "vite-plus/test";

const CLI = join(import.meta.dirname, "../dist/main.mjs");
const dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "sowuu-sandbox-")));
const home = join(dir, "home");
const root = join(dir, "context");
/** The only place where a command in the sandbox can write. */
const work = join(dir, "work");
const env: NodeJS.ProcessEnv = {
  ...process.env,
  SOWUU_BACKGROUND: undefined,
  CODEX_SANDBOX: undefined,
  SANDBOX_RUNTIME: undefined,
  HOME: dir,
  USERPROFILE: dir,
  SOWUU_HOME: home,
  CLAUDE_CONFIG_DIR: join(dir, "claude"),
  CODEX_HOME: join(dir, "codex"),
  TMPDIR: work,
  SOWUU_ACTOR: "tester",
};

interface Result {
  code: number;
  out: string;
  err: string;
}
const start = (command: string, args: string[], more: NodeJS.ProcessEnv = {}) =>
  new Promise<Result>((done) => {
    const options = { cwd: args.includes("init") ? dir : work, env: { ...env, ...more } };
    const child = execFile(command, args, options, (error, out, err) =>
      done({ code: error ? Number(error.code) : 0, out, err }),
    );
    child.stdin?.end("{}");
  });
const outside = (...args: string[]) => start(process.execPath, [CLI, ...args]);
const elsewhere = (...args: string[]) =>
  start(process.execPath, [CLI, ...args], { SOWUU_HOME: join(dir, "home-2") });

/** Refuses what the sandboxes of Codex and Claude Code refuse, on systems where the test has no real one. */
const BLOCKED = `
import fs from "node:fs";
import net from "node:net";
import { syncBuiltinESMExports } from "node:module";
const refuse = (syscall) => { throw Object.assign(new Error(syscall + " EPERM"), { code: "EPERM", syscall }); };
net.Socket.prototype.connect = function () {
  process.nextTick(() => this.destroy(Object.assign(new Error("connect EPERM"), { code: "EPERM", syscall: "connect" })));
  return this;
};
net.Server.prototype.listen = () => refuse("listen");
for (const name of ["writeFileSync", "mkdirSync", "rmSync", "renameSync", "unlinkSync", "appendFileSync"]) {
  const original = fs[name];
  fs[name] = (path, ...rest) =>
    String(path).startsWith(${JSON.stringify(work)}) ? original(path, ...rest) : refuse(name);
}
const open = fs.openSync;
fs.openSync = (path, flags = "r", ...rest) => (flags === "r" ? open(path, flags, ...rest) : refuse("open"));
const read = fs.readFileSync;
fs.readFileSync = (path, ...rest) => {
  if (String(path).endsWith("secrets.json")) throw new Error("The keys were opened");
  return read(path, ...rest);
};
syncBuiltinESMExports();
`;
const PROFILE = `(version 1)(allow default)(deny network*)(deny file-write*)
(allow file-write* (subpath "${work}") (literal "/dev/null"))
(deny file-read* (literal "${join(home, "secrets.json")}"))`;

const ways: Record<string, (...args: string[]) => Promise<Result>> = {
  "a process that is refused everything": (...args) =>
    start(process.execPath, ["--import", join(dir, "blocked.mjs"), CLI, ...args]),
  ...(process.platform === "darwin" && {
    "the sandbox of macOS": (...args) =>
      start("/usr/bin/sandbox-exec", ["-p", PROFILE, process.execPath, CLI, ...args]),
  }),
};

const at = (path: string) => join(root, "personal", path);
const script = (path: string) => join(root, "skills", path);
function write(path: string, text: string): void {
  fs.mkdirSync(at(path), { recursive: true });
  fs.writeFileSync(join(at(path), "index.md"), text);
}

/** Stand for the entry of the source and for its subscription, which get their names later. */
const FEED = "<feed>";
const SUBSCRIPTION = "<subscription>";
const named = new Map<string, string>();

/**
 * What each command of the program is tried with. `reads` has to give the same as outside. All others say what to ask
 * for. A command or an option of a reading command that is missing here fails the test.
 */
const TRIED: Record<string, { reads?: string[][]; asks?: string[][]; not?: string }> = {
  init: { asks: [[]] },
  join: {
    asks: [
      ["private-invitation"],
      ["--server", "https://example.org", "--recovery", "private-code"],
    ],
  },
  server: { not: "runs until it is stopped, and is for another computer" },
  "daemon run": { asks: [[]] },
  "daemon start": { asks: [[]] },
  "daemon stop": { asks: [[]] },
  "daemon restart": { asks: [[]] },
  "daemon logs": { not: "prints a file" },
  "service install": { not: "changes the system, so the test must not start it" },
  "service status": { not: "asks the system" },
  "service uninstall": { not: "changes the system, so the test must not start it" },
  update: { not: "would install something" },
  status: { reads: [[], ["--limit", "1"]] },
  ls: {
    reads: [
      [],
      ["note"],
      ["todo"],
      ["feed"],
      ["note", "--limit", "1"],
      ["--deleted"],
      ["--unsearched"],
      ["--where", "status=open", "--since", "2020-01-01", "--until", "2090-01-01"],
    ],
  },
  search: {
    reads: [
      ["valve"],
      ["nothing-has-this"],
      ["valve", "--in", "note", "--limit", "1", "--since", "2020-01-01", "--until", "2090-01-01"],
      ["valve", "--where", "status=open"],
    ],
  },
  changes: { reads: [[], ["note"], ["--since", "now"], ["--since", "2020-01-01"]] },
  read: { reads: [[at("note/boiler")], [at("note/plan")], [FEED]] },
  history: { reads: [[at("note/boiler")]] },
  skills: { reads: [[], ["context"], ["todo"]] },
  agents: { reads: [[]] },
  "agents add": { asks: [[at("note/boiler")]] },
  "agents rm": { asks: [[]] },
  run: {
    reads: [
      [script("todo/scripts/due.ts")],
      [script("todo/scripts/add.ts"), "--help"],
      ["--input-json", script("todo/scripts/due.ts")],
      ["--show-version", script("todo/scripts/add.ts")],
      ["--if-version", "abc", script("todo/scripts/due.ts")],
      ["--if-version", "<version>", script("todo/scripts/due.ts")],
    ],
    asks: [[script("todo/scripts/add.ts"), "--title", "Buy a valve's seal"]],
  },
  pause: { asks: [[]] },
  resume: { asks: [[]] },
  restore: { asks: [[at("note/boiler"), "abc"]] },
  // It finds no conflict, and says the same as outside.
  resolve: { reads: [[at("note/boiler"), "--use", "copy"]] },
  fetch: { asks: [[at("note/boiler")]] },
  scan: { asks: [[], ["--confirm-deletions"], ["--create-index", at("note/folder")]] },
  rm: { asks: [[at("note/boiler")]] },
  clear: { asks: [["feed", "--yes"]] },
  undelete: { asks: [[], [at("note/old")]] },
  dev: { not: "runs any of these in the trial space of an extension" },
  storage: { asks: [[]] },
  "ext new": { not: "writes into the present directory" },
  "ext ls": { reads: [[]] },
  "ext add": { asks: [["file:."]] },
  "ext update": { asks: [["todo"]] },
  "ext rm": { asks: [["feed"]] },
  "ext enable": { asks: [["todo"]] },
  "ext disable": { asks: [["todo"]] },
  "ext process-on": { asks: [["feed", "Here"]] },
  "ext reload": { asks: [["todo"]] },
  "ext set": { reads: [["agent-providers"]], asks: [["agent-providers", "agent=codex"]] },
  "ext secret": { asks: [["feed", "password"]] },
  "sub sources": { reads: [[]] },
  "sub add": { asks: [["feed/list"]] },
  "sub ls": { reads: [[]] },
  "sub run": { asks: [[SUBSCRIPTION]] },
  "sub set": { asks: [["abc", "--pause"]] },
  "sub rm": { asks: [["abc"]] },
  connect: { asks: [["http://127.0.0.1:1", "--token", "abc"]] },
  invite: { asks: [[]] },
  devices: { asks: [[]] },
  "recovery-code": { asks: [[]] },
  sync: { asks: [[]] },
  disconnect: { asks: [[]] },
  config: { asks: [["--name", "Other"]] },
};

/** From the help of the program itself. */
async function commandsOf(...path: string[]): Promise<{ name: string; options: string[] }[]> {
  const { out } = await outside(...path, "--help");
  const part = (title: string) => out.split(`\n${title}:\n`)[1]?.split("\n\n")[0] ?? "";
  const names = [...part("Commands").matchAll(/^ {2}([a-z][\w-]*)/gm)]
    .map(([, name]) => name!)
    .filter((name) => name !== "help");
  const options = [...part("Options").matchAll(/^ {2}(?:-\w, )?(--[a-z-]+)/gm)]
    .map(([, name]) => name!)
    .filter((name) => name !== "--help" && name !== "--version");
  const below = await Promise.all(names.map((name) => commandsOf(...path, name)));
  // A group explains itself on the standard error output, unless it does something, too.
  const isGroup = names.length > 0 && (await outside(...path)).err.startsWith("Usage:");
  return [...(isGroup ? [] : [{ name: path.join(" "), options }]), ...below.flat()];
}

let server: ChildProcess;

beforeAll(async () => {
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(join(dir, "codex"));
  fs.writeFileSync(join(dir, "blocked.mjs"), BLOCKED);
  server = spawn(process.execPath, [CLI, "server", "--data", join(dir, "server"), "--port", "0"]);
  const [, url, token] = await new Promise<string[]>((done) => {
    let text = "";
    server.stdout!.on("data", (chunk) => {
      const found = /(http:\/\/127\.0\.0\.1:\d+)[\s\S]*space: (\S+)\n/.exec(
        (text += String(chunk)),
      );
      if (found) done(found);
    });
  });
  const sureOn =
    (device: typeof outside) =>
    async (...args: string[]) => {
      const result = await device(...args);
      if (result.code !== 0) throw new Error(`${args.join(" ")}: ${result.err}`);
      return result.out.trim();
    };
  const sure = sureOn(outside);
  await sure("init", "--root", root, "--name", "Here");
  await sure("connect", url!, "--token", token!);
  // Another device has a file that is too large for this one.
  await sure("config", "--max-file-size", "1000");
  const { invite } = JSON.parse(await sure("--json", "invite")) as { invite: string };
  const there = sureOn(elsewhere);
  await there("join", invite, "--root", join(dir, "context-2"), "--name", "There");
  const plan = join(dir, "context-2/personal/note/plan");
  fs.mkdirSync(plan, { recursive: true });
  fs.writeFileSync(join(plan, "index.md"), "# Plan\n");
  fs.writeFileSync(join(plan, "house.bin"), Buffer.alloc(2000));
  await there("scan");
  await there("sync");
  await there("daemon", "stop");
  write("note/boiler", "# Boiler\n\nThe valve is new. See sowuu://personal/note/me\n");
  fs.writeFileSync(join(at("note/boiler"), "parts.csv"), "part,price\nvalve,12\n");
  fs.writeFileSync(join(at("note/boiler"), "photo.bin"), Buffer.from([0, 1, 2, 255]));
  write("note/me", "# Me\n\nI repair boilers.\n");
  write("note/old", "# Old\n");
  await sure("scan");
  await sure("rm", at("note/old"));
  await sure("agents", "add", at("note/me"));
  await sure(
    "run",
    script("todo/scripts/add.ts"),
    "--title",
    "Order a valve",
    "--due",
    "2027-01-31",
  );
  await sure("ext", "new", join(dir, "feed"));
  await sure("ext", "add", join(dir, "feed"), "--yes");
  named.set("<version>", await sure("run", "--show-version", script("todo/scripts/due.ts")));
  await sure("sub", "add", "feed/list");
  await vi.waitFor(
    async () => expect(await sure("ls", "feed")).toContain("First observation"),
    20_000,
  );
  named.set(FEED, (await sure("ls", "feed")).split("  ")[0]!);
  // What the source says about its next check has to be the same for all that follows.
  named.set(SUBSCRIPTION, (await sure("sub", "ls")).split("  ")[0]!);
  await sure("sub", "set", named.get(SUBSCRIPTION)!, "--pause");
  await sure("sync");
}, 120_000);

afterAll(async () => {
  await Promise.all([
    outside("daemon", "stop"),
    elsewhere("daemon", "stop"),
    start(process.execPath, [CLI, "daemon", "stop"], { SOWUU_HOME: join(work, "copy") }),
  ]);
  server.kill();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

/** Not all at once, because each one is a process of its own. */
async function each<T>(items: T[], work: (item: T) => Promise<void>): Promise<void> {
  const left = items.values();
  const worker = async () => {
    for (const item of left) await work(item);
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
}

/** Compared again if something happened in between, such as the end of a minute. */
const expectSame = (way: (...args: string[]) => Promise<Result>, args: string[]) =>
  vi.waitFor(
    async () => {
      const [there, here] = await Promise.all([way(...args), outside(...args)]);
      const local = args.includes("skills") && args.includes("context");
      expect(there, args.join(" ")).toEqual({
        ...here,
        err: here.err + (local ? "" : "Local snapshot. Recent changes may be missing.\n"),
      });
    },
    { timeout: 20_000, interval: 200 },
  );

const tries = (kind: "reads" | "asks") =>
  Object.entries(TRIED).flatMap(([name, tried]) =>
    (tried[kind] ?? []).map((args) => [
      ...name.split(" "),
      ...args.map((arg) => named.get(arg) ?? arg),
    ]),
  );

test("every command and every option of one that reads is tried here", async () => {
  const commands = await commandsOf();
  expect(commands.map(({ name }) => name).sort()).toEqual(Object.keys(TRIED).sort());
  const missing = commands.flatMap(({ name, options }) => {
    const reads = TRIED[name]?.reads?.flat() ?? [];
    return reads.length ? options.filter((option) => !reads.includes(option)) : [];
  });
  expect(missing).toEqual([]);
});

describe.each(Object.keys(ways))("in %s", (name) => {
  const way = ways[name]!;

  test("whatever only reads gives the same answer as outside", { timeout: 120_000 }, async () => {
    const all = tries("reads");
    // What follows the file of a script belongs to the script.
    const json = all.filter(([command]) => command !== "run").map((args) => ["--json", ...args]);
    await each([...all, ...json], (args) => expectSame(way, args));
    expect((await way("read", at("note/plan"))).out).toContain("(2000 bytes, not downloaded)");
  });

  test("everything else names the command to ask for", { timeout: 120_000 }, async () => {
    await each(tries("asks"), async (args) => {
      const { code, out, err } = await way(...args);
      const command = args.join(" ");
      expect.soft({ code, out }, command).toEqual({ code: 1, out: "" });
      if (args[0] === "join" || args[0] === "connect") {
        expect
          .soft(err, command)
          .toBe(`Ask to repeat this \`sowuu ${args[0]}\` command outside the sandbox.\n`);
      } else {
        expect.soft(err, command).toMatch(/^Ask to run `sowuu [^\n]+` outside the sandbox\.\n$/);
      }
    });
    const [last] = tries("asks").filter(([command]) => command === "run");
    expect((await way(...last!)).err).toContain(`--title 'Buy a valve'\\''s seal'`);
    expect((await outside("ls", "todo")).out).not.toContain("seal");
  });

  test("a changed file is there as soon as outside", async () => {
    const id = `new-${Object.keys(ways).indexOf(name)}`;
    write(`note/${id}`, "# New\n\nzebrawort\n");
    await vi.waitFor(async () => expect((await way("search", "zebrawort")).out).toContain(id), {
      timeout: 20_000,
    });
    // Nobody has asked for the changes outside yet, so nothing but the background process can have named the mark.
    await expectSame(way, ["changes", "--since", "2020-01-01"]);
  });
});

test("a limited agent can run a reading script but cannot start another agent", async () => {
  const run = (file: string) =>
    start(process.execPath, ["--import", join(dir, "blocked.mjs"), CLI, "run", script(file)], {
      SOWUU_BACKGROUND: "1",
    });
  const answer = await run("todo/scripts/due.ts");
  expect(answer).toEqual({
    ...(await outside("run", script("todo/scripts/due.ts"))),
    err: SNAPSHOT,
  });
  const startAgent = await run("agent-providers/scripts/run.ts");
  expect(startAgent.code).toBe(1);
  expect(startAgent.err).toContain("outside the sandbox");
});

test("without the background process, the last state is there and says so", async () => {
  await outside("daemon", "stop");
  write("note/late", "# Late\n\nquokka\n");
  for (const way of Object.values(ways)) {
    const { code, out, err } = await way("search", "valve");
    expect(code).toBe(0);
    expect(out).toContain(at("note/boiler"));
    expect(err).toMatch(/^Sowuu is not running\. Local snapshot from .*`sowuu daemon start`/);
    expect((await way("read", at("note/late"))).err).toContain("Read its files directly");
    expect((await way("daemon", "start")).err).toContain(
      "`sowuu daemon start` outside the sandbox",
    );
    expect((await way("scan")).err).toContain("`sowuu scan` outside the sandbox");
  }
});

test("a missing socket in a writable home is no reason to start a process in the sandbox", async () => {
  await outside("daemon", "stop");
  const copy = join(work, "copy");
  fs.mkdirSync(copy);
  for (const name of ["state.db", "lock.db", "config.json"])
    fs.copyFileSync(join(home, name), join(copy, name));
  const before = fs.readdirSync(copy);
  for (const sandbox of [{ CODEX_SANDBOX: "seatbelt" }, { SANDBOX_RUNTIME: "1" }]) {
    const run = (...args: string[]) =>
      start(process.execPath, [CLI, ...args], { SOWUU_HOME: copy, ...sandbox });
    const read = await run("search", "valve");
    expect(read.code).toBe(0);
    expect(read.err).toContain("Sowuu is not running");
    expect((await run("daemon", "start")).err).toBe(
      "Ask to run `sowuu daemon start` outside the sandbox.\n",
    );
    expect(fs.readdirSync(copy)).toEqual(before);
  }
});

test.runIf(process.platform === "darwin")(
  "a hidden home does not turn a skill into an unknown topic",
  async () => {
    const hide = PROFILE + `(deny file-read* (subpath "${home}"))`;
    for (const args of [["skills"], ["skills", "todo"], ["search", "valve"]]) {
      const result = await start("/usr/bin/sandbox-exec", [
        "-p",
        hide,
        process.execPath,
        CLI,
        ...args,
      ]);
      expect(result).toEqual({
        code: 1,
        out: "",
        err: `Ask to run \`sowuu ${args.join(" ")}\` outside the sandbox.\n`,
      });
    }
  },
);
