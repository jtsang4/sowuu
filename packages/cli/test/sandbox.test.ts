import { execFile, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { createClient } from "@sowuu/core/ipc";
import { afterAll, beforeAll, describe, expect, test, vi } from "vite-plus/test";
import { removeDir } from "../../core/test/remove-dir.ts";

const CLI = join(import.meta.dirname, "../dist/main.mjs");
const dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "sowuu-sandbox-")));
const home = join(dir, "home");
const root = join(dir, "context");
/** The only place where a command in the sandbox can write. */
const work = join(dir, "work");
const env: NodeJS.ProcessEnv = {
  ...process.env,
  SOWUU_BACKGROUND: undefined,
  SANDBOX_RUNTIME: undefined,
  CODEX_SANDBOX: undefined,
  HOME: dir,
  XDG_CONFIG_HOME: join(dir, "config"),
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
const placeFor = (args: string[]) => (args.includes("init") ? dir : work);
const start = (command: string, args: string[], more: NodeJS.ProcessEnv = {}) =>
  new Promise<Result>((done) => {
    const options = { cwd: placeFor(args), env: { ...env, ...more } };
    const child = execFile(command, args, options, (error, out, err) =>
      done({ code: error ? Number(error.code) : 0, out, err }),
    );
    child.stdin?.on("error", () => {}).end("{}");
  });
type Way = (...args: string[]) => Promise<Result>;
const outside: Way = (...args) => start(process.execPath, [CLI, ...args]);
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

const ways: Record<string, string[]> = {
  "a process that is refused everything": [
    process.execPath,
    "--import",
    pathToFileURL(join(dir, "blocked.mjs")).href,
  ],
  ...(process.platform === "darwin" && {
    "the sandbox of macOS": ["/usr/bin/sandbox-exec", "-p", PROFILE, process.execPath],
  }),
};
/** A process for one command, as people and agents start it. */
const alone =
  ([command, ...before]: string[]): Way =>
  (...args) =>
    start(command!, [...before, CLI, ...args]);

/** So many commands for one process, because each leaves a copy of the program in memory: about 8 MB. */
const MOST = 20;
const hosts = new Set<ChildProcess>();
/**
 * Many commands in a few processes, each of which is in the sandbox as a whole. Every command of `sowuu` is alone at
 * least once, and what it does with other arguments needs no process of its own. See `commands.mjs`.
 */
function together([command, ...before]: string[]): Way {
  const wasAlone = new Set<string>();
  const first = alone([command!, ...before]);
  const free: ((request: string) => Promise<Result>)[] = [];
  const open = () => {
    const host = spawn(command!, [...before, join(import.meta.dirname, "commands.mjs"), CLI], {
      cwd: work,
      env,
      stdio: ["pipe", "pipe", "inherit"],
    });
    hosts.add(host);
    const ended = new Promise<never>((_, reject) => {
      host.once("close", (code) => {
        hosts.delete(host);
        reject(new Error(`The process of the commands ended with ${code}`));
      });
    });
    ended.catch(() => {});
    const answers = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
    let left = MOST;
    const ask = async (request: string): Promise<Result> => {
      host.stdin.write(`${request}\n`);
      const { value, done } = await Promise.race([answers.next(), ended]);
      if (done) return ended;
      if (--left) free.push(ask);
      else host.stdin.end();
      return JSON.parse(value) as Result;
    };
    return ask;
  };
  return async (...args) => {
    const words = args.filter((arg) => arg !== "--json");
    const name = [words.slice(0, 2).join(" "), words[0]!].find((n) => n in TRIED);
    if (name && !wasAlone.has(name)) {
      wasAlone.add(name);
      return first(...args);
    }
    return (free.pop() ?? open())(JSON.stringify({ cwd: placeFor(args), args, input: "{}" }));
  };
}

const at = (path: string) => join(root, "personal", path);
const script = (path: string) => join(root, "skills", path);
function write(path: string, text: string): void {
  fs.mkdirSync(at(path), { recursive: true });
  fs.writeFileSync(join(at(path), "index.md"), text);
}

const FIRST = "<first>";
const LAST = "<last>";
const boiler = at("note/boiler");
const parts = join(boiler, "parts.csv");
const FEED = "<feed>";
const SUBSCRIPTION = "<subscription>";
/** Versions, subscriptions and paths get their names during setup. */
const named = new Map<string, string>();

/**
 * Successful reads and errors must match the socket. Commands in `asks` need permission.
 * Account for every command and every option of the ones that use the client.
 */
const TRIED: Record<
  string,
  { reads?: string[][]; errors?: string[][]; asks?: string[][]; not?: string }
> = {
  init: { asks: [["--root", root, "--name", "Here"]] },
  join: {
    asks: [
      ["private-invitation", "--root", root, "--name", "Here"],
      ["--server", "https://example.org", "--recovery", "private-recovery"],
    ],
  },
  server: { not: "runs until it is stopped, and is for another computer" },
  "daemon run": { asks: [["--home", home]] },
  "daemon status": { asks: [[]] },
  "daemon start": { asks: [[]] },
  "daemon stop": { asks: [[]] },
  "daemon restart": { asks: [[]] },
  "daemon logs": { reads: [[]] },
  "service install": { not: "changes the system, so the test must not start it" },
  "service status": { reads: [[]] },
  "service uninstall": { not: "changes the system, so the test must not start it" },
  update: { not: "would install something" },
  status: { reads: [[], ["--limit", "1"]], errors: [["-n", "-1"]] },
  ls: {
    errors: [["--since", "bad"]],
    reads: [
      [],
      ["note"],
      ["todo"],
      ["feed"],
      ["note", "--limit", "1"],
      ["feed", "-n", "2"],
      ["--deleted"],
      ["--unsearched"],
      ["--where", "status=open", "--since", "2020-01-01", "--until", "2090-01-01"],
    ],
  },
  search: {
    errors: [["valve", "--since", "bad"]],
    reads: [
      ["valve"],
      ["valves"],
      ["parts.csv"],
      ["valve", "-n", "1"],
      ["nothing-has-this"],
      ["valve", "--in", "note", "--limit", "1", "--since", "2020-01-01", "--until", "2090-01-01"],
      ["valve", "--in", at("note/boiler")],
      ["valve", "--where", "status=open"],
      ["open"], // only in a field of a task
      [at("note/boiler")],
      ["sowuu://personal/note/me"],
    ],
  },
  changes: {
    errors: [["--since", "bad"]],
    reads: [[], ["note"], ["--since", "now"], ["--since", "2020-01-01"]],
  },
  read: {
    errors: [[at("note/no-such")], [join(boiler, "old.txt")], [parts, "unknown"]],
    reads: [
      [boiler],
      [at("note/plan")],
      [FEED],
      [boiler, FIRST],
      [join(boiler, "index.md")],
      [parts],
      [parts, FIRST],
      [join(boiler, "old.txt"), FIRST],
      [join(boiler, "plans")],
      ["sowuu://personal/note/boiler/plans/Top%20view.md", FIRST],
      [join(boiler, "photo.bin")],
      [at("note/plan/house.bin")],
    ],
  },
  history: {
    reads: [
      [boiler],
      [boiler, "--limit", "1"],
      [parts],
      [parts, "-n", "1"],
      [join(boiler, "plans/Top view.md")],
    ],
    errors: [[parts, "--limit", "0"], [join(boiler, "absent.txt")], [join(boiler, "plans")]],
  },
  diff: {
    reads: [boiler, parts].flatMap((path) => [
      [path],
      [path, FIRST],
      [path, FIRST, LAST],
      [path, LAST, LAST],
    ]),
    errors: [
      [boiler, "unknown"],
      [parts, FIRST, "unknown"],
    ],
  },
  auto: { reads: [[]] },
  "auto sources": { reads: [[]] },
  "auto add": {
    asks: [
      ["feed/list", "--on", "here", "--every", "3600"],
      ["ntfy/phone", "shows=nothing", "--on", "Here"],
    ],
  },
  "auto confirm": { asks: [["123"]] },
  "auto ls": { reads: [[]] },
  "auto pause": { asks: [[], ["abc"]] },
  "auto resume": { asks: [[], ["abc"]] },
  "auto run": { asks: [[SUBSCRIPTION]] },
  "auto set": {
    asks: [
      ["abc", "--pause", "--every", "3600", "--for", "here"],
      ["abc", "--resume", "--on", "here"],
    ],
  },
  "auto rm": {
    asks: [
      ["abc", "--clear", "--yes"],
      [SUBSCRIPTION, "--clear", "-y"],
    ],
  },
  "auto mute": { asks: [[at("note/plan")]] },
  "auto unmute": { asks: [["note"]] },
  "auto notify": {
    asks: [
      ["note", "--for", "urgent"],
      ["note", "--off"],
    ],
  },
  skills: { errors: [["unknown-topic"]], reads: [[], ["context"], ["todo"]] },
  agents: { reads: [[]] },
  "agents add": { asks: [[at("note/boiler"), "--all"], ["--no-page"]] },
  "agents rm": { asks: [["--all"]] },
  "agents approve": { asks: [[]] },
  "agents undo": { asks: [[]] },
  "agents tools": { not: "reads only PATH and local agent directories without opening Sowuu" },
  run: {
    reads: [
      [script("todo/scripts/due.ts")],
      [script("todo/scripts/add.ts"), "--help"],
      ["--input-json", script("todo/scripts/due.ts")],
      ["--show-version", script("todo/scripts/add.ts")],
      ["--if-version", "<version>", script("todo/scripts/due.ts")],
      [script("feed/read.ts")],
    ],
    errors: [
      ["--if-version", "abc", script("todo/scripts/due.ts")],
      [script("todo/scripts/add.ts")],
    ],
    asks: [
      [script("todo/scripts/add.ts"), "--title", "Buy a valve's seal"],
      [script("feed/key.ts")],
    ],
  },
  restore: {
    asks: [
      [boiler, FIRST],
      [parts, FIRST, "--if-current", LAST],
    ],
  },
  undo: {
    reads: [
      [boiler, "--dry-run"],
      [boiler, LAST, "--dry-run"],
      ["--since", "2020-01-01", "--until", "2090-01-01", "--dry-run"],
      ["--since", "2020-01-01", "--until", "2090-01-01", "note", "--except", boiler, "--dry-run"],
    ],
    errors: [["--since", "2090-01-01", "--until", "2020-01-01", "--dry-run"]],
    asks: [
      [boiler, LAST],
      ["--since", "2020-01-01", "--until", "2090-01-01", "note", "--except", boiler],
    ],
  },
  // It finds no conflict, and says the same as outside.
  resolve: { errors: [[at("note/boiler"), "--use", "copy"]] },
  fetch: { asks: [[at("note/boiler")]] },
  scan: {
    asks: [[], ["--confirm-deletions"], ["--create-index", at("note/folder"), "--text", "Hello"]],
  },
  rm: { asks: [[at("note/boiler")]] },
  clear: {
    asks: [
      ["feed", "--yes"],
      ["feed", "-y"],
    ],
  },
  undelete: { asks: [[], [at("note/old")]] },
  dev: { not: "runs any of these in the trial space of an extension" },
  storage: { asks: [[]] },
  "ext new": { not: "writes into the present directory" },
  "ext ls": { reads: [[]] },
  "ext add": {
    asks: [
      ["file:.", "--yes"],
      [".", "-y"],
    ],
  },
  "ext update": {
    asks: [
      ["todo", "--yes"],
      ["feed", "-y"],
    ],
  },
  "ext rm": { asks: [["feed"]] },
  "ext enable": { asks: [["todo"]] },
  "ext disable": { asks: [["todo"]] },
  "ext process-on": { asks: [["feed", "Here"]] },
  "ext reload": { asks: [["todo"]] },
  "ext set": {
    errors: [["unknown-extension"]],
    reads: [["agent-providers"]],
    asks: [["agent-providers", "agent=codex"]],
  },
  "ext secret": {
    asks: [
      ["feed", "login"],
      ["feed", "login", "--remove"],
    ],
  },
  connect: {
    asks: [
      ["http://127.0.0.1:1", "--token", "private-token"],
      ["https://example.org", "--token=-Vprivate"],
    ],
  },
  invite: { asks: [[]] },
  devices: { asks: [[], ["--remove", "abc"]] },
  "recovery-code": { asks: [[]] },
  sync: { asks: [[]] },
  disconnect: { asks: [[]] },
  config: {
    asks: [["--name", "Other", "--mode", "mirror", "--max-file-size", "100", "--exclude", "food"]],
  },
};

/** From the help of the program itself. */
async function commandsOf(...path: string[]): Promise<{ name: string; options: string[] }[]> {
  const { out, code } = await plain(...path, "--help");
  expect(code, path.join(" ")).toBe(0);
  const part = (title: string) => out.split(`\n${title}:\n`)[1]?.split("\n\n")[0] ?? "";
  const names = [...part("Commands").matchAll(/^ {2}([a-z][\w-]*)/gm)]
    .map(([, name]) => name!)
    .filter((name) => name !== "help");
  const options = [...part("Options").matchAll(/^ {2}(?:(-\w), )?(--[\w-]+)/gm)]
    .flatMap(([, short, name]) => (short ? [short, name!] : [name!]))
    .filter((name) => !["-h", "--help", "-V", "--version"].includes(name));
  if (!path.length) expect(options).toEqual(["--json"]);
  const below = await Promise.all(names.map((name) => commandsOf(...path, name)));
  // A group explains itself on the standard error output, unless it does something, too.
  const isGroup = names.length > 0 && (await plain(...path)).err.startsWith("Usage:");
  return [...(isGroup ? [] : [{ name: path.join(" "), options }]), ...below.flat()];
}

let server: ChildProcess;

beforeAll(async () => {
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(join(dir, "codex"));
  fs.writeFileSync(join(dir, "blocked.mjs"), BLOCKED);
  server = spawn(process.execPath, [CLI, "server", "--data", join(dir, "server"), "--port", "0"], {
    env,
    cwd: work,
  });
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
  fs.writeFileSync(parts, "part,price\nvalve,10\n");
  fs.writeFileSync(join(boiler, "old.txt"), "Keep the receipt.\n");
  fs.writeFileSync(join(boiler, "sketch.md"), "# Sketch\n");
  fs.writeFileSync(join(at("note/boiler"), "photo.bin"), Buffer.from([0, 1, 2, 255]));
  write("note/me", "# Me\n\nI repair boilers.\n");
  write("note/old", "# Old\n");
  await sure("scan");
  const client = createClient(home);
  const version = async () => (await client.read({ uri: "personal/note/boiler" }))!.revision;
  named.set(FIRST, await version());
  fs.writeFileSync(parts, "part,price\nvalve,12\n");
  fs.rmSync(join(boiler, "old.txt"));
  fs.mkdirSync(join(boiler, "plans"));
  fs.renameSync(join(boiler, "sketch.md"), join(boiler, "plans/Top view.md"));
  await sure("scan");
  named.set(LAST, await version());
  expect(named.get(LAST)).not.toBe(named.get(FIRST));
  const recentPast = new Date();
  recentPast.setDate(recentPast.getDate() - 1);
  const yesterday = `${recentPast.getFullYear()}-${String(recentPast.getMonth() + 1).padStart(2, "0")}-${String(recentPast.getDate()).padStart(2, "0")}`;
  for (const [id, until] of [
    ["repair", "2999-01-01"],
    ["order", yesterday],
  ] as const) {
    await client.write({
      uri: `personal/question/${id}`,
      files: { "index.md": `---\nstatus: open\nuntil: ${until}\n---\n# ${id} the valve?\n` },
    });
  }
  await client.write({
    uri: "personal/question/running",
    files: {
      "index.md":
        "---\nstatus: doing\nworkingUntil: 2999-01-01T00:00:00.000Z\n---\n# running the valve?\n",
    },
  });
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
  const skill = join(dir, "feed", "skill");
  fs.writeFileSync(
    join(skill, "read.ts"),
    `export default {description:"Read", async run({resources}) {
    const hits = await resources.search("valve");
    const note = await resources.read("sowuu://personal/note/boiler");
    const changes = await resources.changes({since:"now"});
    console.log(hits.length, note.title, changes.mark);
  }}`,
  );
  fs.writeFileSync(
    join(skill, "key.ts"),
    `export default {description:"Key", async run({secrets}) {
    console.log(await secrets.get("login"));
  }}`,
  );
  await sure("ext", "add", join(dir, "feed"), "--yes");
  named.set("<version>", await sure("run", "--show-version", script("todo/scripts/due.ts")));
  await sure("sub", "add", "feed/list");
  await vi.waitFor(
    async () => expect(await sure("ls", "feed")).toContain("First observation"),
    20_000,
  );
  named.set(FEED, (await sure("ls", "feed")).split("  ")[0]!);
  // What the source says about its next check has to be the same for all that follows.
  named.set(SUBSCRIPTION, /^ +(\w+) {2}".*" {2}feed\/list/m.exec(await sure("sub", "ls"))![1]!);
  await sure("sub", "set", named.get(SUBSCRIPTION)!, "--pause");
  await sure("sync");
}, 120_000);

afterAll(async () => {
  for (const host of hosts) host.kill();
  await Promise.all([
    outside("daemon", "stop"),
    elsewhere("daemon", "stop"),
    start(process.execPath, [CLI, "daemon", "stop"], { SOWUU_HOME: join(work, "copy") }),
  ]);
  server.kill();
  removeDir(dir);
});

/** Not all at once, because each one needs processes. */
async function each<T>(
  items: T[],
  atOnce: number,
  work: (item: T) => Promise<void>,
): Promise<void> {
  const left = items.values();
  const worker = async () => {
    for (const item of left) await work(item);
  };
  await Promise.all(Array.from({ length: atOnce }, worker));
}

/** Compared again if something happened in between, such as the end of a minute. */
const SNAPSHOT =
  "Local snapshot. Recent changes may be missing. Check the file itself when that matters.\n";
const plain = together([process.execPath]);
const limited = Object.entries(ways).map(([name, how]) => [name, together(how)] as const);
/** In each sandbox as outside at the same moment. */
const expectSame = (args: string[], code = 0) =>
  vi.waitFor(
    async () => {
      const [here, ...there] = await Promise.all([
        plain(...args),
        ...limited.map(([, way]) => way(...args)),
      ]);
      const command = args.filter((arg) => arg !== "--json");
      const local = command[0] === "daemon" || command[0] === "service";
      expect(here.code, args.join(" ") + " " + here.err).toBe(code);
      for (const [i, answer] of there.entries())
        expect(answer, `${args.join(" ")} in ${limited[i]![0]}`).toEqual({
          ...here,
          err: here.err + (local ? "" : SNAPSHOT),
        });
    },
    { timeout: 20_000, interval: 200 },
  );

const tries = (kind: "reads" | "asks" | "errors") =>
  Object.entries(TRIED).flatMap(([name, tried]) =>
    (tried[kind] ?? []).map((args) => [
      ...name.split(" "),
      ...args.map((arg) => named.get(arg) ?? arg),
    ]),
  );

test("every command is accounted for and every option that uses the client is tried", async () => {
  const commands = await commandsOf();
  expect(commands.map(({ name }) => name).sort()).toEqual(Object.keys(TRIED).sort());
  const missing = commands.flatMap(({ name, options }) => {
    const tried = TRIED[name]!;
    if (tried.not) return [];
    const args = [tried.reads, tried.errors, tried.asks].flat(2);
    return options.filter((option) => !args.includes(option)).map((option) => name + " " + option);
  });
  expect(missing).toEqual([]);
});

test("whatever only reads gives the same answer in a sandbox as outside", async () => {
  for (const kind of ["reads", "errors"] as const) {
    await each(
      tries(kind).flatMap((args) => [args, ["--json", ...args]]),
      2,
      (args) => expectSame(args, kind === "reads" ? 0 : 1),
    );
  }
}, 120_000);

describe.each(limited)("in %s", (name, way) => {
  test("files that are not here, and what waits for the person, are named", async () => {
    expect((await way("read", at("note/plan"))).out).toContain("(2000 bytes, not downloaded)");
    const status = await way("status");
    expect(status.out).toContain("Waiting: ");
    expect(status.out).toContain("In progress: ");
    expect(status.out).toContain("Missed: ");
    expect(JSON.parse((await way("--json", "status")).out)).toMatchObject({
      overview: { open: { count: 2, waiting: 1 } },
    });
  });

  test("everything else names the command to ask for", { timeout: 120_000 }, async () => {
    await each(
      tries("asks").flatMap((args) => [args, ["--json", ...args]]),
      4,
      async (args) => {
        const { code, out, err } = await way(...args);
        const command = args.join(" ");
        expect.soft({ code, out }, command).toEqual({ code: 1, out: "" });
        const name = args.find((arg) => arg !== "--json");
        if (name === "connect" || name === "join") {
          expect
            .soft(err, command)
            .toBe(`Ask to repeat this \`sowuu ${name}\` command outside the sandbox.\n`);
        } else {
          expect.soft(err, command).toMatch(/^Ask to run `sowuu [^\n]+` outside the sandbox\.\n$/);
          for (const arg of args) if (!arg.includes("'")) expect.soft(err, command).toContain(arg);
        }
      },
    );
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
    await vi.waitFor(
      async () => {
        const changed = await way("changes", "--since", "2020-01-01");
        expect(changed.out).toContain(id);
      },
      { timeout: 20_000 },
    );
    await expectSame(["changes", "--since", "2020-01-01"]);
  });
});

test("a limited agent can run a reading script but cannot start another agent", async () => {
  const run = (file: string) =>
    start(
      process.execPath,
      ["--import", pathToFileURL(join(dir, "blocked.mjs")).href, CLI, "run", script(file)],
      {
        SOWUU_BACKGROUND: "1",
      },
    );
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
  for (const way of Object.values(ways).map(alone)) {
    const { code, out, err } = await way("search", "valve");
    expect(code).toBe(0);
    // The results have slashes on every system.
    expect(out).toContain(at("note/boiler").replaceAll(sep, "/"));
    expect(err).toMatch(/^Sowuu is not running\. Local snapshot from .*`sowuu daemon start`/);
    expect((await way("search", at("note/boiler"))).out).toContain("Kept here:");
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

test("a search with many results says too that files are still being indexed", async () => {
  await outside("daemon", "stop");
  const copy = join(work, "indexing");
  fs.mkdirSync(copy);
  for (const name of ["state.db", "lock.db", "config.json"])
    fs.copyFileSync(join(home, name), join(copy, name));
  const search = () =>
    start(process.execPath, [CLI, "search", "a", "--json"], {
      SOWUU_HOME: copy,
      SANDBOX_RUNTIME: "1",
    });
  const before = await search();
  expect(JSON.parse(before.out).length).toBeGreaterThan(3);
  expect(before.err).not.toContain("Still indexing");
  const db = new DatabaseSync(join(copy, "state.db"));
  db.exec("UPDATE kv SET value = json_set(value, '$.indexing', json('true')) WHERE key = 'known'");
  db.close();
  expect((await search()).err).toContain("Still indexing files. Results may be incomplete.");
  const about = await start(process.execPath, [CLI, "search", boiler], {
    SOWUU_HOME: copy,
    SANDBOX_RUNTIME: "1",
  });
  expect(about.err).toContain("Still indexing files. Results may be incomplete.");
});

test("in a sandbox, an out-of-date space stays one line on stderr", async () => {
  await outside("daemon", "stop");
  const copy = join(work, "stale-sandbox");
  fs.mkdirSync(copy);
  for (const name of ["state.db", "lock.db", "config.json"])
    fs.copyFileSync(join(home, name), join(copy, name));
  const weekAgo = Date.now() - 7 * 86_400_000;
  const db = new DatabaseSync(join(copy, "state.db"));
  db.prepare(
    "UPDATE kv SET value = json_set(value, '$.connections[0].state', 'offline', '$.connections[0].lastSync', ?) WHERE key = 'known'",
  ).run(weekAgo);
  db.close();
  const { code, err } = await start(process.execPath, [CLI, "changes", "--since", "now"], {
    SOWUU_HOME: copy,
    SANDBOX_RUNTIME: "1",
  });
  expect(code).toBe(0);
  const lines = err.trim().split("\n");
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain("Local snapshot from");
  expect(lines[0]).toContain("this content may be out of date");
  expect(lines[0]).toContain("7 days ago");
});

test.runIf(process.platform === "darwin")(
  "a hidden home does not turn a skill into an unknown topic",
  async () => {
    const hide = PROFILE + `(deny file-read* (subpath "${home}"))`;
    for (const args of [
      ["skills"],
      ["skills", "context"],
      ["skills", "todo"],
      ["search", "valve"],
    ]) {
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

test("sowuu auto notify works in foreground and is refused in background", async () => {
  await outside("daemon", "start");
  const missing = await outside("auto", "notify", "note/boiler");
  expect(missing.code).toBe(1);
  expect(missing.err).toContain("--for");

  const bg = await start(process.execPath, [CLI, "auto", "notify", "note/boiler", "--for", "hot"], {
    SOWUU_BACKGROUND: "1",
  });
  expect(bg.code).toBe(1);
  expect(bg.err).toContain("Only the user");

  const on = await outside("auto", "notify", "note/boiler", "--for", "boiler pressure");
  expect(on.code).toBe(0);
  expect(on.out).toContain("Tell me right away: note/boiler");
  expect((await outside("auto")).out).toContain(
    "Tell me right away: note/boiler (boiler pressure)",
  );

  const off = await outside("auto", "notify", "note/boiler", "--off");
  expect(off.code).toBe(0);
  expect(off.out).toContain("Turned off: note/boiler");
  expect((await outside("auto")).out).not.toContain("Tell me right away: note/boiler");
});
