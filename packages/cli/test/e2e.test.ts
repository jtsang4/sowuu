import { execFile, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import * as fs from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import type { ResourceChanges } from "@sowuu/sdk";
import type { Core } from "@sowuu/core";
import { PROBLEMS } from "@sowuu/core/messages";
import { call, serve } from "@sowuu/core/ipc";
import { afterAll, beforeAll, expect, onTestFinished, test, vi } from "vite-plus/test";
import { shown } from "../src/places.ts";
import { describeChanges } from "../src/changes.ts";
import { removeDir } from "../../core/test/remove-dir.ts";

// Real processes, real sockets, real files: what a user has after installing the package.
const CLI = join(import.meta.dirname, "../dist/main.mjs");
const dir = fs.mkdtempSync(join(tmpdir(), "sowuu-e2e-"));
const run = promisify(execFile);

class Device {
  readonly home: string;
  readonly root: string;
  readonly sessions: string;
  constructor(name: string) {
    this.sessions = join(dir, name, "codex/sessions");
    this.home = join(dir, name, "home");
    this.root = join(dir, name, "context");
  }
  get env() {
    // Never the sessions of whoever runs the tests.
    const { sessions } = this;
    return {
      ...process.env,
      SOWUU_HOME: this.home,
      SOWUU_ACTOR: "tester",
      CODEX_HOME: dirname(sessions),
    };
  }
  cli(...args: string[]): Promise<string> {
    return this.type("", ...args);
  }
  async type(input: string, ...args: string[]): Promise<string> {
    const running = run(process.execPath, [CLI, ...args], { env: this.env });
    running.child.stdin!.on("error", () => {}).end(input);
    return (await running).stdout.trim();
  }
  async json<T>(...args: string[]): Promise<T> {
    return JSON.parse(await this.cli("--json", ...args)) as T;
  }
  /** Runs a script of a skill, such as `todo/claim`. */
  script(name: string, ...args: string[]): Promise<string> {
    const [skill, file] = name.split("/");
    return this.cli("run", join(this.root, `skills/${skill}/scripts/${file}.ts`), ...args);
  }
  /** Where content is, as the commands print it. */
  at(path: string): string {
    return shown(join(this.root, path));
  }
  write(file: string, content: string): void {
    fs.mkdirSync(dirname(join(this.root, file)), { recursive: true });
    fs.writeFileSync(join(this.root, file), content);
  }
  read(file: string): string | null {
    const path = join(this.root, file);
    return fs.existsSync(path) ? fs.readFileSync(path, "utf8") : null;
  }
}

const laptop = new Device("laptop");
const devbox = new Device("devbox");
let server: ChildProcess;
let port = 0;
let token = "";

async function startServer(): Promise<void> {
  const args = [CLI, "server", "--data", join(dir, "server"), "--port", String(port)];
  server = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "inherit"] });
  let output = "";
  for await (const chunk of server.stdout!) {
    output += String(chunk);
    const match = /127\.0\.0\.1:(\d+)[\s\S]*space: (\S+)\n/.exec(output);
    if (!match) continue;
    [port, token] = [Number(match[1]), match[2] as string];
    return;
  }
  throw new Error(`The server did not start: ${output}`);
}

const eventually = (check: () => void | Promise<void>) =>
  vi.waitFor(check, { timeout: 20_000, interval: 100 });

beforeAll(async () => {
  await startServer();
  await laptop.cli("init", "--root", laptop.root, "--name", "Laptop");
  await laptop.cli("connect", `http://127.0.0.1:${port}`, "--token", token);
  const { invite } = await laptop.json<{ invite: string }>("invite");
  // Not as an argument, which other users of the computer could see.
  await devbox.type(`${invite}\n`, "join", "--root", devbox.root, "--name", "Dev Box");
});

afterAll(async () => {
  const serverExited =
    server.exitCode === null && server.signalCode === null
      ? once(server, "exit")
      : Promise.resolve();
  server.kill();
  await Promise.all([
    serverExited,
    ...[laptop, devbox].map((device) => device.cli("daemon", "stop")),
  ]);
  removeDir(dir);
});

test("a failed join leaves no config, directory, or background process behind", async () => {
  const device = new Device("failed-join");
  onTestFinished(async () => {
    await device.cli("daemon", "stop").catch(() => {});
  });
  for (const bad of ["", "   ", "sowuu-invite-abc"]) {
    await expect(
      device.cli("join", bad, "--root", device.root, "--name", "Broken"),
    ).rejects.toThrow("not a complete invitation");
    expect(fs.existsSync(device.home)).toBe(false);
    expect(fs.existsSync(device.root)).toBe(false);
  }

  // A syntactically valid invitation that fails at the server rolls back everything it created.
  const payload = Buffer.from(
    JSON.stringify({
      u: "http://127.0.0.1:1",
      n: "personal",
      k: Buffer.alloc(32, 1).toString("base64url"),
    }),
  ).toString("base64url");
  const unreachable = `sowuu-invite-${payload}`;
  fs.mkdirSync(device.root, { recursive: true });
  await expect(
    device.cli("join", unreachable, "--root", device.root, "--name", "Broken"),
  ).rejects.toThrow(/No server answers|connect|ECONNREFUSED/i);
  expect(fs.existsSync(device.home)).toBe(false);
  expect(fs.readdirSync(device.root)).toEqual([]);
  await expect(device.cli("status")).rejects.toThrow("not set up");
});

test("a failed join deletes only its own files, and the place can be used again", async () => {
  const device = new Device("patient-join");
  const neighbour = join(dir, "patient-join/new/neighbour.txt");
  const root = join(dir, "patient-join/new/context");
  // Somebody does not wait for the answer.
  let meanwhile = () => {};
  const broken = createServer((_, response) => {
    meanwhile();
    response.writeHead(500).end("broken");
  });
  await new Promise<void>((done) => broken.listen(0, "127.0.0.1", done));
  onTestFinished(async () => {
    broken.close();
    await device.cli("daemon", "stop").catch(() => {});
  });
  const { port: at } = broken.address() as AddressInfo;
  const invitation = `sowuu-invite-${Buffer.from(
    JSON.stringify({
      u: `http://127.0.0.1:${at}`,
      n: "personal",
      k: Buffer.alloc(32, 1).toString("base64url"),
    }),
  ).toString("base64url")}`;
  const attempt = () =>
    expect(device.cli("join", invitation, "--root", root, "--name", "Patient")).rejects.toThrow();

  const note = join(root, "personal/note/sail/index.md");
  meanwhile = () => {
    fs.mkdirSync(dirname(note), { recursive: true });
    fs.writeFileSync(note, "# Mend the sail\n");
    fs.writeFileSync(neighbour, "mine");
  };
  await attempt();
  expect(fs.readFileSync(note, "utf8")).toBe("# Mend the sail\n");
  expect(fs.readFileSync(neighbour, "utf8")).toBe("mine");
  expect(fs.readdirSync(root)).toEqual(["personal"]);
  expect(fs.existsSync(device.home)).toBe(false);

  // The data directory can be a link, for example to another disk.
  meanwhile = () => {};
  fs.rmSync(root, { recursive: true });
  const disk = join(dir, "patient-join/disk");
  fs.mkdirSync(disk);
  fs.writeFileSync(join(disk, "keep.txt"), "mine");
  fs.symlinkSync(disk, device.home, "junction");
  await attempt();
  expect(fs.readdirSync(disk)).toEqual(["keep.txt"]);
  expect(fs.existsSync(root)).toBe(false);

  // Not with an invitation of the laptop, because other tests count the devices of its space.
  expect(await device.cli("init", "--root", root, "--name", "Patient")).toContain("This device");
  expect(fs.readFileSync(join(disk, "keep.txt"), "utf8")).toBe("mine");
});

test("a folder of files can be set up after a failed init without replacing a page", async () => {
  const device = new Device("books");
  onTestFinished(async () => {
    await device.cli("daemon", "stop");
  });
  device.write("Field Books/Map.md", "map");
  const books = join(device.root, "Field Books");
  await expect(device.cli("init", "--root", books)).rejects.toThrow(
    /not empty[\s\S]*sowuu init --root/,
  );
  expect(fs.existsSync(join(device.home, "config.json"))).toBe(false);
  const root = join(device.root, "new");
  await device.cli("init", "--root", root);
  const folder = join(root, "personal/note/books");
  fs.mkdirSync(dirname(folder), { recursive: true });
  fs.renameSync(books, folder);
  await device.cli("scan");
  expect(await device.cli("status")).toContain(`sowuu scan --create-index ${shown(folder)}`);
  await device.cli("scan", "--create-index", folder, "--text", "Read Map.md first.");
  expect(await device.cli("read", folder)).toContain("Read Map.md first.");
  expect(device.read("new/personal/note/books/Map.md")).toBe("map");
  await expect(device.cli("scan", "--create-index", folder)).rejects.toThrow("already");

  const bare = join(root, "personal/note/harbor-archive");
  device.write("new/personal/note/harbor-archive/pier.md", "pier");
  await device.cli("scan", "--create-index", bare);
  expect(device.read("new/personal/note/harbor-archive/index.md")).toBe("# harbor-archive\n");
});

test("one resource, file or byte has its own form", async () => {
  const device = new Device("garden");
  await device.cli("init", "--root", device.root, "--name", "Garden");
  onTestFinished(async () => {
    await device.cli("daemon", "stop");
  });
  device.write("personal/note/leaf/index.md", "# Leaf\n");
  await device.cli("scan");
  expect(await device.cli("status")).toContain("  1 resource  ");
  expect(await device.cli("history", "note/leaf")).toMatch(/  1 file\b/);
  device.write("personal/note/leaf/a.txt", "a");
  await device.cli("scan");
  expect(await device.cli("read", "note/leaf")).toContain("a.txt (1 byte)");
  expect(await device.cli("history", "note/leaf/a.txt")).toContain("added, 1 byte ");
});

test("files written on one device appear on the other, both ways", async () => {
  laptop.write("personal/note/plan/index.md", "# Plan\n\nfrom the laptop\n");
  await eventually(() => {
    expect(devbox.read("personal/note/plan/index.md")).toContain("from the laptop");
  });
  devbox.write("personal/note/reply/index.md", "# Reply\n\nsee sowuu://personal/note/plan\n");
  await eventually(() => {
    expect(laptop.read("personal/note/LIST.md")).toContain("[Reply](reply/index.md)");
  });
  // As it stands in the text of the other note.
  expect(await laptop.cli("read", "sowuu://personal/note/plan")).toContain(
    `referred to by: ${laptop.at("personal/note/reply")}  Reply`,
  );
  expect(await devbox.cli("search", "laptop")).toContain(devbox.at("personal/note/plan"));
});

test("whoever comes back sees what is different, also what another device did", async () => {
  laptop.write("personal/note/walk/index.md", "# Walk\n\none\ntwo\nthree\n");
  await laptop.cli("sync");
  await devbox.cli("sync");
  const start = await laptop.json<ResourceChanges>("changes", "--since", "now");
  expect(start).toMatchObject({ changes: [], collected: [], rest: [] });
  const { mark } = start;
  devbox.write("personal/note/walk/index.md", "# Walk\n\none\ntwo and more\nthree\n");
  await devbox.cli("sync");
  await laptop.cli("sync");
  const walk = laptop.at("personal/note/walk");
  const text = [
    `${walk}  Walk  (changed on Dev Box)`,
    "    - two",
    "    + two and more",
    expect.stringMatching(/^Next time: sowuu changes --since laptop-\d+-\w{6}$/),
  ];
  // A device that has just joined tells the others its name a moment later.
  await eventually(async () => {
    expect((await laptop.cli("changes", "--since", mark)).split("\n")).toEqual(text);
  });
  // The last line can be run as it is, with the path that it is about.
  const one = await laptop.cli("changes", walk, "--since", mark);
  const again = one.split("Next time: sowuu ")[1]!.split(" ");
  expect(again).toContain(walk);
  expect(await laptop.cli(...again)).toMatch(/^Nothing is different\.\nNext time: /);
  await expect(devbox.cli("changes", "--since", mark)).rejects.toThrow('from the device "laptop"');
});

test("a change says when it was written, if it arrived on another day", () => {
  const [time, written] = [Date.parse("2027-01-02T08:00"), Date.parse("2026-12-27T21:00")];
  const by = [{ actor: null, device: "Theatre" }];
  const about = { uri: "sowuu://personal/note/cue", dir: "/c/cue", type: "note", revision: "r1" };
  const change = { ...about, title: "Cue", change: "new" as const, time, by };
  const found = { collected: [], rest: [], same: 0, mark: "home-2", since: "home-1" };
  const say = (written: number) =>
    describeChanges({ ...found, changes: [{ ...change, written }] }).split("\n")[0];
  expect(say(written)).toMatch(/\(new on Theatre, written 2026-12-27, arrived 2027-01-02\)$/);
  expect(say(time - 60_000)).toMatch(/\(new on Theatre\)$/);
});

test("changes hides unknown cli transport and names lost text but not a comma", () => {
  const time = Date.parse("2027-01-02T08:00");
  const base = { uri: "sowuu://personal/note/a", dir: "/c/a", type: "note", revision: "r1", time };
  const found = { collected: [], rest: [], same: 0, mark: "home-2", since: "home-1" };
  const text = describeChanges({
    ...found,
    changes: [
      {
        ...base,
        title: "Comma",
        change: "changed",
        by: [{ actor: "cli", device: "Laptop" }],
        files: [
          {
            path: "index.md",
            change: "changed",
            size: 30,
            removed: 1,
            added: 1,
            places: [{ line: 2, removed: ["Fee is EUR 200."], added: ["Fee is, EUR 200."] }],
          },
        ],
      },
      {
        ...base,
        uri: "sowuu://personal/note/b",
        dir: "/c/b",
        title: "Budget",
        change: "changed",
        by: [{ actor: "cli", device: "Laptop" }],
        files: [
          {
            path: "index.md",
            change: "changed",
            size: 20,
            removed: 2,
            added: 1,
            places: [
              {
                line: 2,
                removed: ["Approved budget: EUR 1575.", "Reserve fund: EUR 8000."],
                added: ["Budget omitted."],
              },
            ],
          },
        ],
      },
    ],
  });
  expect(text).not.toContain("by cli");
  expect(text).toContain("Comma  (changed on Laptop)");
  expect(text).toContain(
    "Budget  (changed on Laptop, 2 lines removed: Approved budget: EUR 1575.)",
  );
});

test("sowuu undo previews losses, keeps later edits, and prints the command to take itself back", async () => {
  const device = new Device("undo-cli");
  onTestFinished(async () => {
    await device.cli("daemon", "stop").catch(() => {});
  });
  await device.cli("init", "--root", device.root, "--name", "Undo Box");
  device.write(
    "personal/plot/p1/index.md",
    "# Plot 1\n\nHedge checked.\nAnnual fee is EUR 230.\nShed roof ok.\n",
  );
  device.write("personal/plot/p2/index.md", "# Plot 2\n\nHedge checked.\n");
  await device.cli("scan");
  const m0 = (await device.json<ResourceChanges>("changes", "--since", "now")).mark;

  device.write(
    "personal/plot/p1/index.md",
    "# Plot 1\n\nHedge (spring).\nAnnual fee is EUR 150 (standardized).\nShed roof ok.\n",
  );
  device.write("personal/plot/p2/index.md", "# Plot 2\n\nHedge (spring).\n");
  await device.cli("scan");
  const m1 = (await device.json<ResourceChanges>("changes", "--since", "now")).mark;

  device.write(
    "personal/plot/p1/index.md",
    device.read("personal/plot/p1/index.md") + "\nMorning deposit paid.\n",
  );
  await device.cli("scan");

  const dry = await device.cli("undo", "--since", m0, "--until", m1, "--dry-run");
  expect(dry).toContain("Dry run");
  expect(dry).toContain("lost: Annual fee is EUR 230.");
  expect(dry).toContain("later edit kept");
  expect(dry.indexOf("Plot 1")).toBeLessThan(dry.indexOf("Plot 2"));

  const out = await device.cli(
    "undo",
    "--since",
    m0,
    "--until",
    m1,
    "--except",
    device.at("personal/plot/p2"),
  );
  expect(out).toContain("Take this back: sowuu undo ");
  expect(device.read("personal/plot/p1/index.md")).toContain("EUR 230");
  expect(device.read("personal/plot/p1/index.md")).toContain("Morning deposit paid.");
  expect(device.read("personal/plot/p2/index.md")).toContain("Hedge (spring).");

  // Run the printed "Take this back" command to reverse the undo itself
  const backArgs = out
    .split("Take this back: sowuu ")[1]!
    .trim()
    .split(/\s+/)
    .map((s) => s.replace(/^"|"$/g, ""));
  await device.cli(...backArgs);
  expect(device.read("personal/plot/p1/index.md")).toContain("EUR 150 (standardized)");
  expect(device.read("personal/plot/p1/index.md")).toContain("Morning deposit paid.");
});

test("what was written for the user comes first, three of them, with the first sentence and the source", () => {
  const time = Date.parse("2027-01-02T08:00");
  const authored = Array.from({ length: 5 }, (_, n) => ({
    uri: `sowuu://personal/report/r${n}`,
    dir: `/c/report/r${n}`,
    type: n === 4 ? "draft/mail" : "report",
    revision: `r${n}`,
    title: `Report ${n}`,
    change: "new" as const,
    time,
    by: [{ actor: null, device: "Theatre" }],
    origin: { extension: "routines", source: "routine" },
    shortened: true,
    begins: n === 1 ? "" : `Begins\n${n}.`,
    sourceTitle: "Routine",
  }));
  const by = [{ actor: "codex", device: "Theatre" }];
  const cue = { uri: "sowuu://personal/note/cue", dir: "/c/cue", type: "note", revision: "r" };
  const text = describeChanges({
    authored,
    changes: [{ ...cue, title: "Cue", change: "changed", time, by }],
    collected: [],
    rest: [],
    same: 0,
    mark: "home-2",
    since: "home-1",
  });
  expect(text.split("\n").slice(0, 8)).toEqual([
    "Written for the user:",
    expect.stringContaining("Report 0  (new from routines/routine on Theatre)"),
    "    Begins 0.",
    expect.stringContaining("Report 1  (new from routines/routine on Theatre)"),
    expect.stringContaining("Report 2  (new from routines/routine on Theatre)"),
    "    Begins 2.",
    "    2 more. One by one: sowuu changes report --since home-1, sowuu changes draft --since home-1",
    expect.stringContaining("Cue  (changed by codex on Theatre)"),
  ]);
});

test("what does not fit is named with a command for it right above the next mark", async () => {
  const device = new Device("kitchen");
  onTestFinished(async () => {
    await device.cli("daemon", "stop").catch(() => {});
  });
  await device.cli("init", "--root", device.root, "--name", "Kitchen");
  const { mark } = await device.json<ResourceChanges>("changes", "--since", "now");
  device.write("personal/recipe/plum/index.md", "# Plum cake\n");
  for (let n = 0; n < 60; n++) {
    device.write(`personal/sheet/n${n}/index.md`, `# Sheet ${n}\n\n${"two rooms ".repeat(150)}\n`);
  }
  await device.cli("scan");
  const text = (await device.cli("changes", "--since", mark)).trim().split("\n");
  expect(text.join("\n")).toContain("Plum cake");
  const [rest, command, next] = text.slice(-3) as [string, string, string];
  const left = Number(/^Not shown in \S+sheet"?: (\d+) new$/.exec(rest)![1]);
  expect(left).toBeGreaterThan(5);
  expect(next).toMatch(/^Next time: sowuu changes --since /);
  // Each command can be run as it is, until the last part says so.
  const sheets = new Set<string>();
  let part = await device.cli(...command.split("More: sowuu ")[1]!.split(" "));
  for (;;) {
    for (const [, name] of part.matchAll(/ {2}(Sheet \d+) {2}/g)) sheets.add(name!);
    const goOn = /^Not shown in .*\n {4}More: sowuu (.*)$/m.exec(part)?.[1];
    expect(part.includes("Next time: ")).toBe(!goOn);
    if (!goOn) break;
    part = await device.cli(...goOn.split(" "));
  }
  expect(sheets.size).toBe(60);
  await device.cli("daemon", "stop");
});

test("the detail command shows new attachments as they were, and the next command works elsewhere", async () => {
  const at = "personal/maps/bay";
  const { mark } = await laptop.json<ResourceChanges>("changes", "--since", "now");
  laptop.write(`${at}/index.md`, "# Bay\n");
  laptop.write(`${at}/水位 readings.txt`, "low\n".repeat(12) + "high\n");
  await laptop.cli("scan");
  const runHere = (...args: string[]) =>
    run(process.execPath, [CLI, "changes", ...args], { env: laptop.env, cwd: laptop.root });
  const { stdout } = await runHere("./personal/maps", "--since", mark);
  const detail = stdout.match(/^    .*?: sowuu (.*)$/m)?.[1];
  expect(detail).toBeDefined();
  laptop.write(`${at}/水位 readings.txt`, "later\n");
  await laptop.cli("scan");
  expect(await laptop.cli(...detail!.split(" "))).toContain("+ high");
  const next = stdout.trim().split("Next time: sowuu ")[1]!;
  expect(await laptop.cli(...next.split(" "))).toContain("+ later");

  // Non-ASCII names stay readable in "More:" and "For one:" commands, with no percent-encoding.
  const choir = "personal/合唱团/槐荫档案";
  const gone = "personal/合唱团/旧谱子";
  laptop.write(`${gone}/index.md`, "# 旧谱子\n\n老版本。\n");
  await laptop.cli("scan");
  const beforeChoir = (await laptop.json<ResourceChanges>("changes", "--since", "now")).mark;
  laptop.write(
    `${choir}/index.md`,
    "# 槐荫档案\n\n" + Array.from({ length: 25 }, (_, i) => `第 ${i + 1} 行`).join("\n") + "\n",
  );
  await laptop.cli("scan");
  await laptop.cli("rm", join(laptop.root, gone));
  const nonAscii = await laptop.cli("changes", "--since", beforeChoir);
  expect(nonAscii).not.toMatch(/%[0-9A-F]{2}/);
  expect(nonAscii).toContain(`More: sowuu changes ${shown(join(laptop.root, choir))}`);
  expect(nonAscii).toContain(`For one: sowuu changes ${shown(join(laptop.root, gone))}`);
  expect(await laptop.cli("changes", join(laptop.root, choir), "--since", beforeChoir)).toContain(
    "第 25 行",
  );
});

test("work continues offline, survives a killed process and arrives later", async () => {
  await laptop.cli("sync");
  server.kill();
  laptop.write("personal/note/offline/index.md", "# Written offline\n");
  await eventually(async () => {
    const status = await laptop.json<{ spaces: { state: string; unsent: number }[] }>("status");
    expect(status.spaces[0]).toMatchObject({ state: "offline", unsent: 1 });
  });
  const pid = (await laptop.json<{ pid: number }>("status")).pid;
  process.kill(pid, "SIGKILL");
  laptop.write("personal/note/later/index.md", "# Written while nothing was running\n");
  await laptop.cli("status");
  await startServer();
  await eventually(() => {
    expect(devbox.read("personal/note/offline/index.md")).toContain("offline");
    expect(devbox.read("personal/note/later/index.md")).toContain("nothing was running");
  });
});

test("an offline pause survives a crash and names who has yet to stop", async () => {
  await eventually(async () => {
    expect((await laptop.json<ReturnType<Core["status"]>>("status")).devices).toHaveLength(2);
  });
  const { pid } = await laptop.json<{ pid: number }>("status");
  server.kill();
  try {
    const text = await laptop.cli("auto", "pause");
    process.kill(pid, "SIGKILL");
    expect(text).toContain("No confirmation yet from Dev Box");
    const status = await laptop.cli("status");
    expect(status).toContain("Automatic runs paused since");
    expect(status).toContain("from Laptop");
    expect(status).toContain("Waiting to sync the pause");
    expect(await devbox.json("status")).toMatchObject({ automaticPause: null });
    await laptop.script("todo/add", "--title", "While away");
  } finally {
    await startServer();
  }
  await laptop.cli("sync");
  const { id } = await laptop.json<{ id: string }>("sub", "add", "agent-sessions/codex");
  expect(await laptop.cli("sub", "ls")).toContain("Automatic runs paused");
  await laptop.cli("sub", "rm", id);
  await eventually(async () => {
    expect(await devbox.cli("status")).toContain("from Laptop");
    expect(await laptop.cli("status")).toContain("All known devices have confirmed");
  });
  server.kill();
  try {
    expect(await devbox.cli("auto", "resume")).toContain("once this one has synced");
  } finally {
    await startServer();
  }
  await devbox.cli("sync");
  await eventually(async () => {
    expect(await laptop.json("status")).toMatchObject({ automaticPause: null });
  });
});

test("collected content is cleared on all devices, and a deleted item stays away until wanted", async () => {
  expect(await laptop.cli("sub", "sources")).toContain(
    "agent-sessions/codex  (starts on all devices)",
  );
  expect(await laptop.cli("sub", "add", "--help")).toContain(
    "starts on all of them, even with --on",
  );
  const { sessions } = laptop;
  const write = (n: number) => {
    const id = `00000000-0000-4000-8000-00000000000${n}`;
    const say = (role: string, text: string) =>
      JSON.stringify({
        timestamp: "2026-12-01T10:00:00.000Z",
        type: "response_item",
        payload: { type: "message", role, content: [{ type: "text", text }] },
      });
    const text = [say("user", `Question ${n}`), say("assistant", `Answer ${n}`)].join("\n");
    fs.mkdirSync(sessions, { recursive: true });
    fs.writeFileSync(join(sessions, `rollout-${id}.jsonl`), text);
    fs.utimesSync(join(sessions, `rollout-${id}.jsonl`), 1_700_000_000, 1_700_000_000);
    return `sowuu://personal/agent-session/codex/laptop/${id}`;
  };
  const [first, ...others] = [write(1), write(2), write(3)];
  const add = () => laptop.json<{ id: string }>("sub", "add", "agent-sessions/codex");
  const listed = async (device: Device) =>
    (await device.json<{ uri: string }[]>("ls", "agent-session/codex")).map((r) => r.uri).sort();
  const { id } = await add();
  await eventually(async () => expect(await listed(devbox)).toEqual([first, ...others]));

  expect(await laptop.cli("rm", first!)).toContain("Undo it with");
  await expect(laptop.cli("rm", first!)).rejects.toThrow("There is no content at");
  await expect(laptop.cli("sub", "rm", id, "--clear")).rejects.toThrow("Pass --yes");
  await eventually(async () => expect(await listed(devbox)).toEqual(others));
  expect(await laptop.cli("sub", "rm", id)).toBe("");
  // The subscription is gone already, and the content is cleared later, on the other device.
  expect(await devbox.cli("clear", "agent-session/codex", "--yes")).toBe("Deleted 2 resources");
  await eventually(async () => expect(await listed(laptop)).toEqual([]));
  await eventually(() =>
    expect(fs.existsSync(join(laptop.root, "personal/agent-session"))).toBe(false),
  );
  expect(await devbox.cli("clear", "agent-session/codex")).toContain("No source brought in");
  const deleted = await devbox.json<{ items: { uri: string }[]; waiting: number }>(
    "ls",
    "--deleted",
  );
  expect(deleted.items.map((r) => r.uri)).toContain(first);
  expect(deleted.waiting).toBe(2);

  const again = await add();
  await eventually(async () => expect(await listed(devbox)).toEqual(others));
  await laptop.cli("undelete", first!);
  await eventually(async () => expect(await listed(devbox)).toEqual([first, ...others]));
  await expect(laptop.cli("undelete", first!)).rejects.toThrow("Nothing was deleted");
  expect(await laptop.cli("sub", "rm", again.id, "--clear", "--yes")).toBe(
    "Removed. Deleted 3 resources",
  );
  await eventually(async () => expect(await listed(devbox)).toEqual([]));
  expect(await laptop.cli("storage")).toMatch(/files in[^]*on http:.*deletes in a day/);
});

test("what is gone or may be old is said wherever it is read, on both devices", async () => {
  const source = join(dir, "bees");
  const [visits, weight] = [join(dir, "visits.json"), join(dir, "weight")];
  fs.mkdirSync(source);
  const sowuu = { title: "Bees", api: 1, collector: "collector.ts", owns: ["visit", "hive"] };
  const manifest = { name: "bees", version: "1.0.0", type: "module", sowuu };
  fs.writeFileSync(join(source, "package.json"), JSON.stringify(manifest));
  fs.writeFileSync(
    join(source, "collector.ts"),
    `import { readFileSync } from "node:fs";
    import { defineCollector } from "@sowuu/sdk";
    export default defineCollector((ctx) => {
      const common = { interval: 3600, relation: "own", params: { about: { type: "resource", of: "note" }, words: { type: "text" } } };
      ctx.source({ ...common, id: "calendar", title: "Calendar", writes: "visit",
        async changes({ cursor }) {
          const ids = JSON.parse(readFileSync(${JSON.stringify(visits)}, "utf8"));
          const deleted = (cursor ?? []).filter((id) => !ids.includes(id));
          return { items: ids.map((id) => ({ id, version: "1" })), deleted, cursor: ids };
        },
        async fetch({ id }) { return { title: "Visit at " + id, body: "Bring the smoker" }; } });
      ctx.source({ ...common, id: "scale", title: "Scale", writes: "hive",
        summary: ["Weighs the hive of {about} and writes {words}", "Writes {words} every hour"],
        async changes() {
          try { return { items: [{ id: "meadow", version: readFileSync(${JSON.stringify(weight)}, "utf8") }] }; }
          catch { throw new Error("The scale did not answer"); }
        },
        async fetch({ version }) { return { title: "Meadow", body: version, files: { "last.txt": version } }; } });
    });`,
  );
  fs.writeFileSync(visits, '["nine"]');
  fs.writeFileSync(weight, "41 kg");
  laptop.write("personal/hive/diary/index.md", "# Handwritten\n");
  await laptop.cli("scan");
  await laptop.cli("ext", "add", source, "--yes");
  const { id: calendar } = await laptop.json<{ id: string }>("sub", "add", "bees/calendar");
  laptop.write("personal/note/apiary/index.md", "# Apiary\n");
  await laptop.cli("scan");
  const note = laptop.at("personal/note/apiary");
  for (const wrong of ["personal/note/none", "personal/visit/nine"].map((p) => laptop.at(p))) {
    await expect(laptop.cli("sub", "add", "bees/scale", `about=${wrong}`)).rejects.toThrow(
      "about: There is no note at",
    );
  }
  const { id: scale } = await laptop.json<{ id: string }>(
    "sub",
    "add",
    "bees/scale",
    `about=${note}`,
  );
  await laptop.cli("sub", "set", scale, "about=");
  expect(await laptop.cli("sub", "ls")).toMatch(/bees\/scale {2}by Laptop/);
  await laptop.cli("sub", "set", scale, `about=${note}`);
  expect(await laptop.cli("sub", "ls")).toContain(`bees/scale  about=${note}  by Laptop`);
  // A long text is on one line of the list, and no part of the name.
  await laptop.cli("sub", "set", scale, "words=Weigh it.\n\nThen write it down.");
  expect(await laptop.cli("sub", "ls")).toContain("words=“Weigh it. / Then write it down.”  by");
  const list = await laptop.json<{ id: string; values: string[] }[]>("sub", "ls");
  expect(list.find(({ id }) => id === scale)?.values).toEqual(["Apiary"]);
  // Below it, a sentence of the source says what happens, as soon as all that it names has a value.
  await laptop.cli("sub", "set", scale, "words=Honey");
  expect(await laptop.cli("sub", "ls")).toContain(
    "\n      Weighs the hive of Apiary and writes Honey",
  );
  await laptop.cli("sub", "set", scale, "about=");
  expect(await laptop.cli("sub", "ls")).toContain("\n      Writes Honey every hour");
  await laptop.cli("sub", "set", scale, `about=${note}`);
  await laptop.cli("sub", "set", scale, "words=");
  expect(await laptop.cli("sub", "ls")).not.toContain("every hour");
  await laptop.cli("sub", "run");
  const healthy = await laptop.cli("read", "sowuu://personal/hive/meadow");
  expect(healthy.match(/Scale/g)).toHaveLength(1);
  expect(healthy).toContain(
    `source: "Scale · Apiary", checked just now. Check now: \`sowuu auto run ${scale}\`. ` +
      `Pause it on all devices: \`sowuu auto pause ${scale}\``,
  );
  const item = "sowuu://personal/hive/meadow";
  await laptop.cli("sync");
  await devbox.cli("sync");
  await devbox.cli("config", "--mode", "receive");
  await eventually(async () =>
    expect(await devbox.cli("read", item)).toMatch(/collected .* on Laptop\n/),
  );
  await devbox.cli("config", "--mode", "full");
  await laptop.cli("config", "--mode", "receive");
  expect(await laptop.cli("read", item)).toContain("Pause it here (syncs if you turn on sending)");
  await laptop.cli("sub", "set", scale, "--pause");
  await laptop.cli("sync");
  await devbox.cli("sync");
  expect(await devbox.cli("read", item)).toContain("Pause it on all devices");
  expect(await laptop.cli("read", item)).toContain("Paused on this device");
  await laptop.cli("config", "--mode", "full");
  await eventually(async () =>
    expect(await devbox.cli("read", item)).toMatch(
      /on Laptop: The source is paused .*Resume it on all devices/,
    ),
  );
  await laptop.cli("sub", "set", scale, "--resume");
  fs.writeFileSync(visits, '["two"]');
  await laptop.cli("sub", "run", calendar);
  expect(await laptop.cli("sub", "ls")).toMatch(
    /bees\/scale .*, checked here (just now|1 min ago)/,
  );
  fs.rmSync(weight);
  await expect(laptop.cli("sub", "run", scale)).rejects.toThrow("Not everything could be pulled");

  const date = String.raw`\d{4}-\d\d-\d\d \d\d:\d\d`;
  const why = String.raw`The scale did not answer \(last up to date ${date}\)`;
  await Promise.all(
    [laptop, devbox].map(async (device) => {
      const everything = async (...args: string[]) => {
        const { stdout, stderr } = await run(process.execPath, [CLI, ...args], { env: device.env });
        return { stdout, stderr };
      };
      await eventually(() => {
        const list = device.read("personal/visit/LIST.md");
        expect(list).toMatch(/Visit at nine.*gone at its source/);
        expect(list).toMatch(/Visit at two\]\S+ [\d-]+$/m);
        expect(device.read("personal/visit/nine/index.md")).toContain("# gone at its source");
      });
      for (const args of [
        ["ls", "visit"],
        ["search", "smoker"],
      ]) {
        const { stdout, stderr } = await everything(...args);
        expect(stdout).toMatch(/Visit at nine {2}\(gone at its source\)$/m);
        expect(stdout).toMatch(/Visit at two$/m);
        expect(stderr).toBe("");
      }
      const visit = await device.cli("read", "sowuu://personal/visit/nine");
      expect(visit.match(/at its source/g)).toHaveLength(1);

      const where = device === laptop ? "" : " on Laptop";
      // The title is that of the extension, which only the laptop has.
      const title = device === laptop ? "Scale" : "bees/scale";
      const old = new RegExp(
        String.raw`^"${title} · Apiary"${where} may be old \(last up to date ${date}\)$`,
        "m",
      );
      const line = new RegExp(
        String.raw`^source: "${title} · Apiary"${where} may be old \(last up to date ${date}\)\. .*auto pause`,
        "m",
      );
      await eventually(async () => {
        expect((await everything("ls", "hive")).stderr).toContain("may be old");
      });
      expect((await everything("ls", "hive")).stderr).toMatch(old);
      expect((await everything("search", "41")).stderr).toMatch(old);
      expect(await device.cli("read", "sowuu://personal/hive/meadow")).toMatch(line);
      expect(await device.json("read", "sowuu://personal/hive/meadow")).toMatchObject({
        source: { subscription: scale, stopped: { kind: "error" } },
      });
      const last = "sowuu://personal/hive/meadow/last.txt";
      const file = await everything("read", last);
      expect(file.stdout).toBe("41 kg");
      expect(file.stderr).toMatch(line);
      expect(await device.json("read", last)).toMatchObject({
        text: "41 kg",
        source: { subscription: scale, stopped: { kind: "error" } },
      });
      expect(await device.json("ls", "hive")).toHaveLength(2);
      const status = await device.cli("status");
      expect(status).toMatch(new RegExp(`^Failed once, Sowuu tries again: .*${why}$`, "m"));
      expect(status).not.toMatch(/^Waiting: Scale/m);
      expect(await device.cli("sub", "ls")).toMatch(
        new RegExp(`^ {6}${device === laptop ? "here" : "Laptop"}: ${why}$`, "m"),
      );
    }),
  );
  expect(await laptop.cli("sub", "ls")).toMatch(/bees\/scale .*, failed here just now/);
  await laptop.cli("auto", "pause");
  const stopped = await laptop.cli("status");
  expect(stopped).toContain("Automatic runs paused");
  expect(stopped).toContain("The scale did not answer");
  expect(stopped).not.toContain("Sowuu tries again");
  const pausedRead = await laptop.cli("read", "sowuu://personal/hive/meadow");
  expect(pausedRead).toContain("Automatic runs are paused, so collected content may be old.");
  expect(pausedRead).not.toContain("auto pause");
  const listing = async (...args: string[]) =>
    (await run(process.execPath, [CLI, ...args], { env: laptop.env })).stderr;
  expect(await listing("read", `${item}/last.txt`)).toContain("Automatic runs are paused");
  expect(await listing("ls", "hive")).toContain("Automatic runs are paused");
  expect(await listing("search", "meadow", "--in", "hive")).toContain("Automatic runs are paused");
  // A person's own file can be beside one from a source.
  expect(await listing("ls", "note")).not.toContain("paused");
  expect(await laptop.cli("search", "Handwritten", "--in", "hive")).toContain("Handwritten");
  expect(await listing("search", "Handwritten", "--in", "hive")).not.toContain("paused");
  expect(await laptop.json("read", item)).toMatchObject({
    source: { automaticPause: { device: "Laptop" } },
  });
  await expect(laptop.cli("sub", "run", scale)).rejects.toThrow("Not everything could be pulled");
  expect(await laptop.cli("status")).toMatch(new RegExp(`^Waiting: Scale · Apiary: ${why}$`, "m"));
  await laptop.cli("sub", "set", scale, "--pause");
  await laptop.cli("auto", "resume");
  const paused = await laptop.cli("read", "sowuu://personal/hive/meadow");
  expect(paused).toContain("The source is paused");
  expect(paused).not.toContain("may be old");
  expect(paused).toContain(`Resume it on all devices: \`sowuu auto resume ${scale}\``);
  await laptop.cli("sub", "rm", calendar, "--clear", "--yes");
  await laptop.cli("sub", "rm", scale, "--clear", "--yes");
  await laptop.cli("ext", "rm", "bees");
  // More than forty commands one after the other, which a slow computer does not finish in a minute.
}, 180_000);

test("many resources are narrowed down, deleted and brought back through a pipe", async () => {
  for (let n = 0; n < 12; n++) {
    const place = n % 3 === 0 ? "shop" : "home";
    laptop.write(
      `personal/memo/m${n}/index.md`,
      `---\nplace: ${place}\n---\n# Memo ${n}\n\nzebra\n`,
    );
  }
  await laptop.cli("scan");
  const some = ["memo", "--where", "place=home"];
  expect(await laptop.json<object[]>("ls", ...some)).toHaveLength(8);
  const found = await laptop.cli("search", "zebra", "--in", ...some, "--limit", "3");
  const paths = (text: string) => text.split("\n").filter((l) => l.startsWith(laptop.at("")));
  expect(paths(found)).toHaveLength(3);

  expect(await laptop.json<object[]>("ls", ...some, "--until", "2020-01-01")).toEqual([]);
  expect(await laptop.json<object[]>("ls", ...some, "--since", "2020-01-01")).toHaveLength(8);
  await expect(laptop.cli("ls", "memo", "--since", "soon")).rejects.toThrow("Write a date like");

  const list = await laptop.cli("ls", ...some);
  expect(await laptop.type(list, "rm", "-")).toContain("Deleted 8 resources");
  expect(await laptop.json<object[]>("ls", "memo")).toHaveLength(4);
  const deleted = await laptop.cli("ls", "--deleted", "memo", "--limit", "2");
  expect(await laptop.type(deleted, "undelete", "-")).toBe("2 resources restored.");
  const memos = join(laptop.root, "personal/memo");
  expect(await laptop.cli("undelete", memos)).toBe("6 resources restored.");
  expect(await laptop.json<object[]>("ls", ...some)).toHaveLength(8);
  expect(await laptop.type("nothing here\n", "rm", "-")).toBe("Nothing to delete");

  // What somebody wrote cannot pass for a path in what goes through the pipe.
  const other = laptop.at("personal/memo/m1");
  const title = JSON.stringify(`Trap\n${other}  Memo 1`);
  laptop.write("personal/trap/t/index.md", `---\ntitle: ${title}\n---\nyak\n${other}\n`);
  await laptop.cli("scan");
  const traps = await laptop.cli("search", "yak", "--in", "trap");
  expect(await laptop.type(traps, "rm", "-")).toContain("Undo it with");
  expect(await laptop.json<object[]>("ls", "memo")).toHaveLength(12);

  // Without a type, the other options narrow down everything.
  expect(paths(await laptop.cli("ls", "--where", "place=shop"))).toHaveLength(4);
  await expect(laptop.cli("ls", "--deleted", "--where", "place=shop")).rejects.toThrow(
    "--deleted takes no other filter",
  );
});

test("content is named by its directory, from wherever somebody is", async () => {
  const from = async (cwd: string, ...args: string[]) =>
    (await run(process.execPath, [CLI, ...args], { env: laptop.env, cwd })).stdout.trim();
  const plan = join(laptop.root, "personal/note/plan");
  const text = await laptop.cli("read", plan);
  expect(text.split("\n").slice(0, 2)).toEqual(["# Plan", laptop.at("personal/note/plan")]);
  expect(await laptop.cli("read", join(plan, "index.md"))).toBe(text);
  expect(await from(plan, "read", ".")).toBe(text);
  expect(await laptop.cli("read", "personal/note/plan")).toBe(text);
  expect(await laptop.cli("history", "note/plan")).toBe(await laptop.cli("history", plan));
  expect(await laptop.cli("search", "laptop", "--in", "note/plan/index.md")).toContain(
    laptop.at("personal/note/plan"),
  );
  await expect(laptop.cli("read", "note/plna")).rejects.toThrow("personal/note/plan");
  laptop.write("personal/draft/note/plan/index.md", "# Draft");
  expect(await from(join(laptop.root, "personal/draft"), "read", "note/plan")).toMatch(/^# Draft/);
  expect(await from(dirname(laptop.root), "read", "context/personal/note/plan")).toBe(text);
  fs.mkdirSync(join(dir, "note/plan"), { recursive: true });
  fs.writeFileSync(join(dir, "note/plan/index.md"), "# Outside");
  await expect(from(dir, "rm", "note/plan/index.md")).rejects.toThrow("There can be no content");
  expect(await from(dir, "ls", "note")).toBe(await laptop.cli("ls", "note"));
  expect(await from(join(laptop.root, "personal"), "read", "note/plan/")).toBe(text);
  expect(await laptop.cli("ls", join(laptop.root, "personal/note"))).toBe(
    await laptop.cli("ls", "note"),
  );
  for (const part of ["note/plan#boat.md", "sowuu://personal/note/plan#boat.md"])
    await expect(laptop.cli("rm", part)).rejects.toThrow("names a part");
  // The name of a folder can have a # too, also once it is deleted.
  laptop.write("personal/家人/妈妈/index.md", "# Mum");
  laptop.write("personal/家人/妈妈#2/index.md", "# Second");
  expect(await laptop.cli("read", "家人/妈妈#2")).toContain("# Second");
  expect(await laptop.cli("ls", "家人")).toContain("妈妈#2");
  const [version] = await laptop.json<{ id: string }[]>("history", "家人/妈妈#2");
  await laptop.cli("rm", "家人/妈妈#2");
  expect(await laptop.cli("read", "家人/妈妈")).toContain("# Mum");
  await expect(laptop.cli("read", "家人/妈妈#2")).rejects.toThrow("There is no content");
  await laptop.cli("restore", "家人/妈妈#2", version!.id);
  expect(laptop.read("personal/家人/妈妈#2/index.md")).toBe("# Second");
  await expect(laptop.cli("rm", "sowuu://personal/家人/妈妈#2")).rejects.toThrow("names a part");
  await expect(laptop.cli("read", "家人/爸爸")).rejects.toThrow('See `sowuu ls "personal/家人"`');
  await laptop.cli("rm", "家人/妈妈", "家人/妈妈#2");
  // The second time, it must not go on with the page that the same words mean elsewhere.
  laptop.write("personal/draft/other/index.md", "# Other");
  await from(join(laptop.root, "personal/draft"), "rm", "note/plan");
  await expect(from(join(laptop.root, "personal/draft"), "rm", "note/plan")).rejects.toThrow(
    "Did you mean sowuu://personal/note/plan?",
  );
  await laptop.cli("rm", "note/plan");
  expect(await laptop.cli("history", "note/plan")).toContain("deleted");
  expect(await laptop.cli("ls", "--deleted", "note/plan")).toContain(
    laptop.at("personal/note/plan"),
  );
  expect(await from(join(laptop.root, "personal"), "undelete", "note/plan/index.md")).toBe(
    "1 resource restored.",
  );
  await expect(laptop.cli("undelete", laptop.root)).rejects.toThrow("That would be everything");
  await expect(laptop.cli("read", "plan")).rejects.toThrow("There can be no content at plan");
  await expect(laptop.cli("ls", dir)).rejects.toThrow("is not in the context directory");
  await expect(laptop.cli("read", join(laptop.root, "personal/note/none"))).rejects.toThrow(
    "There is no content at",
  );
});

test("the instructions have the paths of this device", async () => {
  const about = await laptop.cli("skills", "todo");
  expect(about).toContain(`sowuu run ${laptop.at("skills/todo/scripts/claim.ts")} --task <path>`);
  expect(about).not.toMatch(/~\/sowuu\/|<directory of this skill>/);
  const changes = await laptop.cli("changes", "--help");
  expect(changes).toContain(`sowuu changes ${laptop.at("personal/note/diary")}`);
  expect(changes).toContain("only counted");
  const runHelp = await laptop.cli("run", "--help");
  expect(runHelp).toContain(
    `sowuu run ${laptop.at("skills/<extension>/scripts/<name>.ts")} --help`,
  );
  const context = await laptop.cli("skills", "context");
  expect(context).toContain(`sowuu read ${laptop.at("personal/recipe/plum-cake")}`);
});

test("the list of commands stays short, and the help of each has the details", async () => {
  const list = await laptop.cli("--help");
  expect(list.split(/\s+/).length).toBeLessThanOrEqual(340);
  expect(list).not.toContain("bring them back");
  expect(await laptop.cli("ext", "set", "--help")).toContain("name=value");
  expect(await laptop.cli("ls", "--help")).toContain("original/");
  expect(await laptop.cli("rm", "--help")).toContain("Review the list");
  expect(await laptop.cli("agents", "add", "--help")).toMatch(/only if the\s+user/);
  for (const name of ["auto", "sub"])
    expect(await laptop.cli(name, "--help")).toMatch(/brings content in[\s\S]+--json/i);
  expect(await laptop.cli("auto", "--help")).toContain("Run `sowuu auto` to see everything");
  expect(await laptop.cli("auto", "add", "--help")).toMatch(/ask before the test/);
  expect(list).toMatch(/^ {2}auto\b.*where reminders/m);
  for (const old of ["sub", "notify", "pause", "resume"])
    expect(list, `top-level help should not list ${old}`).not.toMatch(
      new RegExp(`^ {2}${old}\\b`, "m"),
    );
  for (const removed of ["notify", "pause", "resume"])
    await expect(laptop.cli(removed)).rejects.toThrow(/unknown command/i);
  // Hidden `sub` alias runs the exact same code and keeps v0.9.1 JSON shapes.
  expect(await laptop.json("sub", "sources")).toEqual(await laptop.json("auto", "sources"));
  expect(await laptop.json("sub", "ls")).toEqual(await laptop.json("auto", "ls"));
  expect(await laptop.cli("auto", "sources")).toContain(
    'Your agent sets it up. Tell it: "Collect in Sowuu',
  );
  // `sowuu auto` groups agent runs, content sources, and messages; pausing one item says what stops and stays.
  const goOn = await laptop.json<{ id: string }>("auto", "add", "questions/go-on");
  const overview = await laptop.cli("auto");
  expect(overview).toContain("Starts your agent");
  expect(overview).toContain("costs money");
  expect(overview).toContain("Messages to you");
  expect(overview).toContain(`\`sowuu auto pause ${goOn.id}\``);
  // The first check can end between the two calls.
  const withoutTimes = (text: string) =>
    text.replaceAll(/(, checked here )?(just now|\d+ min ago)/g, "");
  expect(withoutTimes(await laptop.cli("auto", "ls"))).toBe(withoutTimes(overview));
  await expect(laptop.cli("auto", "puase")).rejects.toThrow(/unknown command 'puase'/);
  expect(await laptop.cli("auto", "pause", goOn.id)).toContain("What it wrote stays.");
  expect(await laptop.cli("auto", "resume", goOn.id)).toBe("Resumed.");
  await laptop.cli("auto", "rm", goOn.id);
  try {
    for (const id of ["questions", "routines", "ntfy"]) await laptop.cli("ext", "disable", id);
    const autoQuiet = await laptop.cli("auto");
    expect(autoQuiet).not.toContain("Messages to you");
    expect(autoQuiet).not.toContain("4 hours before something is due");
    await laptop.cli("ext", "enable", "ntfy");
    const autoNtfy = await laptop.cli("auto");
    expect(autoNtfy).toContain("Messages to you");
    expect(autoNtfy).not.toContain("4 hours before something is due");
  } finally {
    for (const id of ["questions", "routines", "ntfy"]) await laptop.cli("ext", "enable", id);
  }
  expect(await laptop.cli("read", "--help")).toMatch(/short such as `note\/plan`/);
  expect(await laptop.cli("rm", "--help")).toContain("A source does not bring them back");
});

test("the instructions end with what this user has, and name a skill only while it is on", async () => {
  const device = new Device("arranged");
  onTestFinished(async () => {
    await device.cli("daemon", "stop").catch(() => {});
  });
  await device.cli("init", "--root", device.root, "--name", "Arranged");
  device.write("personal/barn/gate/index.md", "# Gate\n");
  device.write("personal/barn/roof/index.md", "# Roof\n");
  await device.cli("scan");
  await device.script("todo/add", "--title", "Mend the gate");
  const here = async () => (await device.cli("skills", "context")).split("## What is here")[1];
  const on = await here();
  expect(on).toContain("     2  personal/barn\n     1  personal/todo  (skill: todo)");
  expect(on).toMatch(/^- questions: /m);
  await device.cli("ext", "disable", "todo");
  const off = await here();
  expect(off).toContain("     1  personal/todo\n");
  expect(off).not.toContain("skill: todo");
  expect(off).not.toMatch(/^- todo: /m);
  // Somebody who has not set it up gets the way to do that, and no error.
  const empty = { ...device.env, SOWUU_HOME: join(dir, "nobody") };
  const { stdout } = await run(process.execPath, [CLI, "skills", "context"], { env: empty });
  expect(stdout).toContain("not set up on this device");
  await device.cli("daemon", "stop");
});

test("a task goes from the list to the end with the commands of its skill", async () => {
  const website = await laptop.script("todo/add-project", "--title", "Website");
  const task = await laptop.script(
    "todo/add",
    "--title",
    "Fix the login",
    "--project",
    website,
    "--tags",
    "a,b",
  );
  expect(task).toMatch(/personal\/todo\/\w{6}$/);
  await laptop.script("todo/add", "--title", "Something else");
  const inProject = ["ls", "todo", "--where", "status=open", "--where", `project=${website}`];
  expect(await laptop.cli(...inProject)).toBe(`${task}  Fix the login`);

  expect(
    await laptop.cli("ls", "todo", "--where", `project=${website.split("/personal/")[1]}`),
  ).toBe(`${task}  Fix the login`);
  expect(await laptop.script("todo/claim", "--task", task.split("/personal/")[1]!)).toBe(
    `${task}\nClaimed by tester@laptop`,
  );
  const id = task.split("/").at(-1)!;
  for (const page of [`todo/${id}`, `personal/todo/${id}/index.md`, task])
    expect(await laptop.json("auto", "mute", page)).toEqual({ path: `todo/${id}`, on: false });
  await laptop.cli("auto", "unmute", `todo/${id}`);
  // Another agent of the same kind on the same device has the same name.
  await expect(laptop.script("todo/claim", "--task", task)).rejects.toThrow(
    "Already claimed by tester@laptop. Unless that was you, choose another task",
  );
  await laptop.script("todo/note", "--task", task, "--text", "It was the clock");
  const about = await laptop.cli("read", task);
  // What is stored has the address, because the directory is somewhere else on another device.
  expect(about).toMatch(/^project: sowuu:\/\/personal\/project\/\w{6}$/m);
  const note = /^file: (notes\/\S+)/m.exec(about)![1]!;
  expect(fs.readFileSync(join(task, note), "utf8")).toContain('author: "tester"');

  await laptop.script("todo/edit", "--task", task, "--title", "Fix it", "--clear", "tags,project");
  const edited = await laptop.json<{ meta: object }>("read", task);
  expect(edited.meta).toEqual({ title: "Fix it", status: "doing", assignee: "tester@laptop" });
  await expect(laptop.script("todo/edit", "--task", task)).rejects.toThrow("Nothing to change");
  await expect(laptop.script("todo/edit", "--task", task, "--clear", "title")).rejects.toThrow(
    "--clear takes description, project, due, tags, not title",
  );
  expect(await laptop.script("todo/done", "--task", task)).toBe(`${task}\nNow done`);
  await expect(laptop.script("todo/claim", "--task", task)).rejects.toThrow("This task is done");
  await expect(laptop.script("todo/release", "--task", task)).rejects.toThrow(
    'This is not possible while status is "done"',
  );

  // For programs, and for whoever has just written a task as a file.
  laptop.write("personal/todo/by-hand/index.md", "# By hand\n");
  const byHand = laptop.at("personal/todo/by-hand");
  const script = join(laptop.root, "skills/todo/scripts/claim.ts");
  expect(await laptop.json("run", `"${script}"`, "--task", byHand)).toEqual({
    uri: "sowuu://personal/todo/by-hand",
    dir: byHand,
    message: "Claimed by tester@laptop",
    tentative: false,
  });

  // Who guesses learns what is right.
  for (const wrong of ["k3f9x2", website, join(laptop.root, "personal/todo/k3f9x2")]) {
    await expect(laptop.script("todo/claim", "--task", wrong)).rejects.toThrow(
      /`sowuu ls (personal\/)?todo`/,
    );
  }
  await expect(laptop.script("todo/claim")).rejects.toThrow('"task" is required');
  expect(await laptop.script("todo/archive-project", "--project", website)).toContain("archived");
  await laptop.script("todo/edit-project", "--project", website, "--title", "Web shop");
  expect(await laptop.json("read", website)).toMatchObject({
    title: "Web shop",
    meta: { status: "archived" },
  });
  await expect(laptop.script("todo/edit-project", "--project", website)).rejects.toThrow(
    "Nothing to change",
  );
});

test("a script runs right after the setup, although the extensions are still starting", async () => {
  const slow = new Device("slow");
  const late = `if (process.argv[1]?.endsWith("worker.mjs")) await new Promise((r) => setTimeout(r, 2000));`;
  vi.stubEnv("NODE_OPTIONS", `--import=data:text/javascript,${encodeURIComponent(late)}`);
  onTestFinished(async () => {
    vi.unstubAllEnvs();
    await slow.cli("daemon", "stop");
  });
  await slow.cli("init", "--root", slow.root, "--name", "Slow");
  expect(slow.read("skills/todo/SKILL.md")).toBeNull();
  const task = await slow.script("todo/add", "--title", "At once");
  expect(await slow.cli("read", task)).toContain("title: At once");
  await expect(slow.script("todo/none")).rejects.toThrow("There is no file");
});

test("of two devices that claim a task at the same moment, one gets it", async () => {
  for (let round = 0; round < 3; round++) {
    const task = await laptop.script("todo/add", "--title", `Round ${round}`);
    const path = task.slice(laptop.at("").length);
    await eventually(() => expect(devbox.read(`${path}/index.md`)).toContain("status: open"));
    const claims = await Promise.allSettled(
      [laptop, devbox].map((device) => device.script("todo/claim", "--task", device.at(path))),
    );
    expect(claims.map((claim) => claim.status).sort()).toEqual(["fulfilled", "rejected"]);
    const winner = claims[0]!.status === "fulfilled" ? "laptop" : "dev-box";
    const loser = claims.find((claim) => claim.status === "rejected")!;
    expect(String(loser.reason)).toContain(`Already claimed by tester@${winner}`);
    await eventually(() => {
      for (const device of [laptop, devbox]) {
        expect(device.read(`${path}/index.md`)).toContain(`assignee: tester@${winner}`);
      }
    });
  }
});

test("a claim without a connection says that somebody else may have been first", async () => {
  const task = await laptop.script("todo/add", "--title", "On the train");
  server.kill();
  try {
    expect(await laptop.script("todo/claim", "--task", task)).toBe(
      `${task}\nClaimed by tester@laptop\nOffline: another device may have been first.`,
    );
  } finally {
    await startServer();
  }
});

test("scripts of the skills that come with Sowuu work with what is there", async () => {
  const day = (offset: number) => {
    const date = new Date();
    date.setDate(date.getDate() + offset);
    const two = (n: number) => String(n).padStart(2, "0");
    return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
  };
  const add = async (title: string, date: string) =>
    (await devbox.script("todo/add", "--title", title, "--due", date)).split("\n")[0]!;
  const late = await add("Late", day(-3));
  await add("Soon", day(3));
  await add("Far", day(30));
  const closed = await add("Closed", day(1));
  await devbox.script("todo/done", "--task", closed);
  const list = await devbox.script("todo/due");
  expect(list.match(/(Late|Soon|Far|Closed) /g)).toEqual(["Late ", "Soon "]);
  expect(list).toContain(`(open, overdue)\n    ${late}`);
  expect(await devbox.script("todo/due", "--help")).toContain("overdue");
  expect(await devbox.script("todo/due", "--within=40")).toContain("Far");
  await expect(devbox.script("todo/due", "extra")).rejects.toThrow("Unexpected argument");

  await add("Today", day(0));
  await devbox.script("todo/add", "--title", "Some day");
  const lines = (await devbox.cli("ls", "todo")).split("\n");
  const mine = lines.filter((line) => /  (Late|Today|Soon|Far|Some day|Closed)\b/.test(line));
  expect(mine.map((line) => line.split("  ").slice(1).join(" "))).toEqual([
    `Late (due: ${day(-3)}, overdue)`,
    `Today (due: ${day(0)})`,
    `Soon (due: ${day(3)})`,
    `Far (due: ${day(30)})`,
    "Some day",
    // It was due tomorrow, and nobody has to do it any more.
    "Closed",
  ]);

  const id = "019e413c-0000-7000-8000-000000000042";
  const records = [
    { type: "session_meta", payload: { id, cwd: "/work", timestamp: "2027-01-02T03:04:05Z" } },
    {
      type: "event_msg",
      payload: { type: "user_message", message: "Look for the walrus" },
    },
    {
      type: "response_item",
      payload: {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "Look for the walrus" }],
      },
    },
  ];
  const text = records.map((r) => `${JSON.stringify(r)}\n`).join("");
  const file = join(devbox.sessions, `2027/01/02/rollout-2027-01-02T03-04-05-${id}.jsonl`);
  fs.mkdirSync(dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  const old = new Date(Date.now() - 3_600_000);
  fs.utimesSync(file, old, old);
  await devbox.cli("sub", "add", "agent-sessions/codex");
  let session = "";
  await eventually(async () => {
    const [found] = await devbox.json<{ dir: string }[]>("search", "walrus");
    expect(found).toBeDefined();
    session = found!.dir;
  });
  expect(await devbox.cli("search", "walrus")).toContain("Sent in the user's name");
  const plan = devbox.at("personal/note/plan");
  const about = await devbox.cli("search", plan);
  expect(about).toContain(`Kept here:\n${plan}`);
  expect((await devbox.json<{ itself: object[] }>("search", "note/plan")).itself).toHaveLength(1);
  const original = join(devbox.root, "skills/agent-sessions/scripts/original.ts");
  // Byte for byte, also through a pipe.
  const { stdout } = await run(process.execPath, [CLI, "run", original, "--session", session], {
    env: devbox.env,
  });
  expect(stdout).toBe(text);
  const out = join(dir, "original.jsonl");
  await devbox.script("agent-sessions/original", "--session", session, "--out", out);
  expect(fs.readFileSync(out, "utf8")).toBe(text);
  await expect(devbox.script("agent-sessions/original", "--session", late)).rejects.toThrow(
    "There is no agent-session at",
  );
});

test("reading still works after an update while the previous daemon is running", async () => {
  const device = new Device("before");
  await device.cli("init", "--root", device.root, "--name", "Before");
  await device.cli("daemon", "stop");
  const {
    retrying: _,
    unseen: __,
    ...status
  } = await laptop.json<ReturnType<Core["status"]>>("status");
  const uri = "sowuu://personal/visit/nine";
  const item = {
    uri,
    dir: join(device.root, "personal/visit/nine"),
    title: "Valley",
    kind: "synced",
  };
  const core = {
    home: device.home,
    status: () => ({ ...status, version: "0.9.1" }),
    read: () => ({ ...item, files: [], meta: {}, conflicts: [], backlinks: [], body: "Morning" }),
    list: () => [item],
    search: () => [{ ...item, snippet: "Morning" }],
    overview: () => ({ days: [], latest: [] }),
    unsearched: () => {
      throw new Error("Unknown method: unsearched. Restart Sowuu after an update.");
    },
    locate: () => {
      throw new Error("Unknown method: locate. Restart Sowuu after an update.");
    },
    outdated: () => {
      throw new Error("Unknown method: outdated. Restart Sowuu after an update.");
    },
    dates: () => {
      throw new Error("Unknown method: dates. Restart Sowuu after an update.");
    },
    sourceOf: () => {
      throw new Error("Unknown method: sourceOf. Restart Sowuu after an update.");
    },
  } as unknown as Core;
  const ipc = await serve(core, () => {});
  try {
    expect(await device.cli("status")).toContain("sowuu daemon restart");
    for (const args of [
      ["ls", "visit"],
      ["search", "Morning"],
      ["read", uri],
      ["read", join(item.dir, "index.md")],
    ]) {
      const { stdout, stderr } = await run(process.execPath, [CLI, ...args], { env: device.env });
      expect(stdout).toContain("Valley");
      expect(stderr).toContain("sowuu daemon restart");
    }
  } finally {
    await new Promise((resolve) => ipc.close(resolve));
  }
});

test("status with an older background process still reports problems and asks for a restart", async () => {
  const device = new Device("earlier");
  fs.mkdirSync(device.home, { recursive: true });
  const status = await laptop.json<ReturnType<Core["status"]>>("status");
  const core = {
    home: device.home,
    status: () => status,
    overview: () => ({ days: [], latest: [] }),
  } as unknown as Core;
  const ipc = await serve(core, () => {});
  try {
    const text = await device.cli("status");
    expect(text).toContain("sowuu daemon restart");
    expect(text).not.toContain("Nothing known waits");
    expect(await device.json("status")).toMatchObject({ overview: null, root: status.root });
  } finally {
    await new Promise((resolve) => ipc.close(resolve));
  }
});

test("one spoilt file among many comes back on both devices, and the others keep what was written", async () => {
  const house = "personal/archive/house";
  const gate = `${house}/Mill/17 Gate.md`;
  laptop.write(`${house}/index.md`, "# House\n");
  laptop.write(gate, "# Gate\n\noak\n");
  for (let n = 0; n < 20; n++) laptop.write(`${house}/Mill/Card ${n}.md`, `# Card ${n}\n`);
  await laptop.cli("scan");
  const [first] = await laptop.json<{ id: string }[]>("history", join(laptop.root, house));
  await eventually(() => expect(devbox.read(gate)).toContain("oak"));
  const { mark } = await laptop.json<ResourceChanges>("changes", "--since", "now");
  laptop.write(gate, "spoilt\n");
  await laptop.cli("scan");
  await eventually(() => expect(devbox.read(gate)).toBe("spoilt\n"));
  devbox.write(`${house}/Mill/Card 3.md`, "# Card 3\n\nlater\n");
  await devbox.cli("scan");
  await eventually(() => expect(laptop.read(`${house}/Mill/Card 3.md`)).toContain("later"));

  const file = join(laptop.root, gate);
  const index = join(laptop.root, house, "index.md");
  expect(await laptop.cli("read", index)).toBe("# House");
  laptop.write(`${house}/index.md`, "# Other title\n");
  await laptop.cli("scan");
  await laptop.cli("restore", index, first!.id);
  expect(laptop.read(gate)).toBe("spoilt\n");
  expect(laptop.read(`${house}/index.md`)).toBe("# House\n");
  const all = await laptop.cli("history", join(laptop.root, house));
  expect(all.split("\n").map((line) => line.split("  ")[2])).toEqual([
    "changed index.md",
    "changed index.md",
    "changed Mill/Card 3.md",
    "changed Mill/17 Gate.md",
    "added Mill/17 Gate.md, Mill/Card 0.md and 20 more",
  ]);
  expect(await laptop.cli("changes", join(laptop.root, house), "--since", mark)).toContain(
    "changed Mill/17 Gate.md",
  );
  await expect(laptop.cli("history", file, "--limit", "0")).rejects.toThrow(
    "positive whole number",
  );
  const history = await run(process.execPath, [CLI, "history", file], { env: laptop.env });
  const own = history.stdout.trim();
  expect(history.stderr).toContain("sowuu read <path> <version>");
  expect(history.stderr).toContain("sowuu diff <path> <version>");
  expect(history.stderr).toContain(
    `sowuu restore <file> <version> --if-current ${own.split(" ")[0]}`,
  );
  expect(await laptop.cli("history", file, "-n", "1")).toBe(own.split("\n")[0]);
  expect(own.split("\n").map((line) => line.split("  ")[2])).toEqual([
    "changed, 7 bytes",
    "added, 12 bytes",
  ]);
  const version = first!.id;
  expect(await laptop.cli("diff", file, version)).toMatch(/\n-# Gate\n-\n-oak\n\+spoilt$/);
  expect(await laptop.cli("diff", file)).toContain("+spoilt");
  const short = gate.replace("personal/", "");
  for (const command of [["read"], ["history"], ["diff"], ["read", version]]) {
    const [name = "", ...rest] = command;
    expect(await laptop.cli(name, short, ...rest)).toBe(await laptop.cli(name, file, ...rest));
  }
  // What stands behind # is one file, and this would take back all of them.
  await expect(laptop.cli("restore", `sowuu://${house}#Mill/17 Gate.md`, version)).rejects.toThrow(
    "names a part",
  );
  // Byte for byte, and as an address too.
  expect(await laptop.cli("read", `sowuu://${house}/Mill/17%20Gate.md`, version)).toBe(
    "# Gate\n\noak",
  );
  await expect(laptop.cli("restore", file, version, "--if-current", version)).rejects.toThrow(
    "changed",
  );
  expect(laptop.read(gate)).toBe("spoilt\n");
  expect(await laptop.cli("restore", file, version, "--if-current", own.split(" ")[0]!)).toMatch(
    /^Restored .*17 Gate\.md" from /,
  );
  await eventually(() => expect(devbox.read(gate)).toBe("# Gate\n\noak\n"));
  for (const device of [laptop, devbox]) {
    expect(device.read(`${house}/Mill/Card 3.md`)).toContain("later");
  }

  fs.rmSync(file);
  await laptop.cli("scan");
  const error = (await laptop.cli("read", file).catch((e: Error) => e)) as Error;
  const [command] = /sowuu restore .*/.exec(error.message) ?? [];
  expect(command).toContain(`${laptop.at(gate)} `);
  await laptop.cli("restore", short, command!.split(" ").at(-1)!);
  expect(laptop.read(gate)).toContain("oak");
  await expect(laptop.cli("history", join(laptop.root, house, "Mill/none.md"))).rejects.toThrow(
    "There never was a file Mill/none.md",
  );
});

test("a file has its own versions in a folder with any name, by its path and by its address", async () => {
  const mum = "personal/家人/妈妈 #2 100%";
  const file = `${mum}/吃药/Été #1.md`;
  laptop.write(`${mum}/index.md`, "# 妈妈\n");
  laptop.write(file, "一片\n");
  await laptop.cli("scan");
  laptop.write(file, "两片\n");
  await laptop.cli("scan");
  const address = "sowuu://" + file.split("/").map(encodeURIComponent).join("/");
  const places = [laptop.at(file), laptop.at(file).normalize("NFD"), address];
  for (const place of places) {
    expect(await laptop.cli("read", place)).toBe("两片");
    const own = (await laptop.cli("history", place)).split("\n");
    expect(own.map((line) => line.split("  ")[2])).toEqual(["changed, 7 bytes", "added, 7 bytes"]);
    const before = own[1]!.split(" ")[0]!;
    expect(await laptop.cli("diff", place, before)).toMatch(/\n-一片\n\+两片$/);
    expect(await laptop.cli("read", place, before)).toBe("一片");
  }
  const [, first] = (await laptop.cli("history", address)).split("\n");
  expect(await laptop.cli("restore", address, first!.split(" ")[0]!)).toContain(laptop.at(file));
  expect(laptop.read(file)).toBe("一片\n");
  await eventually(() => expect(devbox.read(file)).toBe("一片\n"));
  expect(await laptop.cli("history", laptop.at(mum))).toContain("changed 吃药/Été #1.md");
});

test("status counts refused resources by reason and keeps the details in JSON", async () => {
  const device = new Device("reader");
  fs.mkdirSync(device.home, { recursive: true });
  const status = await laptop.json<ReturnType<Core["status"]>>("status");
  const rejected = [
    ...Array.from({ length: 300 }, (_, i) => ({
      resource: `opaque-new-${i}`,
      message: PROBLEMS.newer,
    })),
    { resource: "opaque-1", message: "Update this device." },
    { resource: "opaque-2", message: "Invalid change." },
    { resource: "opaque-3", message: "Update this device." },
  ];
  status.spaces[0]!.rejected = rejected;
  const none = { count: 0, items: [] };
  const overview = async () => ({ open: none, ended: none, starting: false });
  const core = { home: device.home, status: () => status, overview } as unknown as Core;
  const ipc = await serve(core, () => {});
  try {
    expect(await device.json("status")).toMatchObject({ spaces: [{ rejected }] });
    const text = await device.cli("status");
    expect(text).not.toContain("opaque-");
    expect(text.match(/.*Update Sowuu.*/g)).toEqual([
      "  Update Sowuu on this device to receive 300 resources.",
    ]);
    expect(text.match(/.*Update this device./g)).toEqual([
      "  Refused changes to 2 resources: Update this device.",
    ]);
    expect(text).toContain("Refused changes to 1 resource: Invalid change.");
    expect(text).not.toContain("Nothing known waits");
  } finally {
    await new Promise((resolve) => ipc.close(resolve));
  }
});

test("status does not say that nothing waits while a change to the page about the user does", async () => {
  const device = new Device("biographer");
  fs.mkdirSync(device.home, { recursive: true });
  const { spaces: _, ...status } = await laptop.json<ReturnType<Core["status"]>>("status");
  const none = { count: 0, items: [] };
  const change = { waiting: true };
  const core = {
    home: device.home,
    status: () => ({ ...status, spaces: [], needs: [], conflicts: [], problems: [], paused: null }),
    overview: () => ({ open: none, ended: none, starting: false }),
    agents: () => ({ page: { uri: "sowuu://personal/note/me", change }, devices: [] }),
  } as unknown as Core;
  const ipc = await serve(core, () => {});
  try {
    const text = await device.cli("status");
    expect(text).toContain("Waiting: changes to your page need approval");
    expect(text).not.toContain("Nothing known waits");
    change.waiting = false;
    expect(await device.cli("status")).toContain("Nothing known waits for the user");
    core.agents = () => {
      throw new Error("Unavailable");
    };
    expect(await device.cli("status")).not.toContain("Nothing known waits");
  } finally {
    await new Promise((resolve) => ipc.close(resolve));
  }
});

test("changes waits for starting extensions before listing what was written for the user", async () => {
  const device = new Device("cold-changes");
  fs.mkdirSync(device.home, { recursive: true });
  const { spaces: _, ...status } = await laptop.json<ReturnType<Core["status"]>>("status");
  let ready = false;
  let waited = 0;
  const item = {
    uri: "sowuu://personal/report/morning",
    dir: join(device.root, "personal/report/morning"),
    type: "report",
    title: "Morning check",
    revision: "r1",
    change: "new" as const,
    time: Date.now(),
    by: [],
    begins: "Everything looks calm.",
    sourceTitle: "Routine",
  };
  const core = {
    home: device.home,
    status: () => ({ ...status, spaces: [], needs: [], conflicts: [], problems: [], paused: null }),
    sources: async ({ complete }: { complete?: boolean } = {}) => {
      if (complete) {
        waited++;
        ready = true;
      }
      return [];
    },
    changes: () => ({
      changes: [],
      ...(ready
        ? { authored: [item], collected: [] }
        : {
            collected: [
              {
                origin: { extension: "routines", source: "reports" },
                type: "report",
                new: 1,
                changed: 0,
                deleted: 0,
                back: 0,
                conflicted: 0,
                titles: ["Morning check"],
              },
            ],
          }),
      same: 0,
      rest: [],
      since: "desk-0-000000",
      mark: "desk-1-111111",
    }),
  } as unknown as Core;
  const ipc = await serve(core, () => {});
  try {
    const text = await device.cli("changes");
    expect(waited).toBe(1);
    expect(text).toContain("Written for the user:");
    expect(text).toContain("Morning check");
    // `--since now` and scoped changes do not need to wait for extensions.
    await device.cli("changes", "--since", "now");
    expect(waited).toBe(1);
  } finally {
    await new Promise((resolve) => ipc.close(resolve));
  }
});

test("a command cannot take the name of the window and make an agent’s work look like the user’s", async () => {
  const device = new Device("author");
  await device.cli("init", "--root", device.root, "--name", "Desk");
  try {
    const file = join(device.root, "skills/todo/scripts/add.ts");
    await run(process.execPath, [CLI, "run", file, "--title", "Bring the charts"], {
      env: { ...device.env, SOWUU_ACTOR: "desktop" },
    });
    expect(await device.cli("changes")).not.toContain("by desktop");
  } finally {
    await device.cli("daemon", "stop");
  }
});

test("status begins with what waits for the user, for agents and for people without a window", async () => {
  const device = new Device("pottery");
  await device.cli("init", "--root", device.root, "--name", "Pottery");
  try {
    expect(await device.cli("status")).toContain("Nothing known waits for the user.");
    const source = join(dir, "kiln");
    const manifest = { title: "Kiln", api: 1, types: "types.ts", owns: ["firing"], skill: "skill" };
    const files = {
      "package.json": JSON.stringify({ name: "kiln", version: "1.0.0", sowuu: manifest }),
      "types.ts": `import { defineTypes } from "@sowuu/sdk";
export default defineTypes((ctx) => {
  const overview = { stage: ["asked"] };
  ctx.type({ id: "firing", title: "Firing", date: { field: "pickup" }, overview,
    create: { run: () => ({ title: "New", body: "" }) } });
  ctx.type({ id: "firing/paid", title: "Paid", date: { field: "pickup", overdue: overview }, overview });
  ctx.type({ id: "firing/glaze", title: "Glaze", date: { field: "dry", overdue: { stage: ["open"] } } });
});`,
      "skill/SKILL.md": "---\nname: kiln\ndescription: Firing for others\n---\n\nAsk first.\n",
    };
    for (const [name, text] of Object.entries(files)) {
      fs.mkdirSync(dirname(join(source, name)), { recursive: true });
      fs.writeFileSync(join(source, name), text);
    }
    const vase =
      "---\ntitle: Fire two vases?\nstage: asked\npickup: 2999-03-10T18:00\n---\n# Keep upright\n40 cm high.\n";
    device.write("personal/firing/vase/index.md", vase);
    await device.cli("scan");
    const before = await device.cli("status");
    // Sowuu cannot know that a folder of the user asks for something, and does not claim the opposite.
    expect(before).toContain("Nothing known waits for the user.");
    expect(before).not.toContain("firing");
    await device.cli("ext", "add", source, "--yes");
    const recentMissed = new Date();
    recentMissed.setDate(recentMissed.getDate() - 1);
    const yesterday = `${recentMissed.getFullYear()}-${String(recentMissed.getMonth() + 1).padStart(2, "0")}-${String(recentMissed.getDate()).padStart(2, "0")}`;
    device.write(
      "personal/firing/cup/index.md",
      vase.replace("2999-03-10", yesterday).replace("two vases", "a cup"),
    );
    // A deadline missed more than seven days ago drops out of `sowuu status`, matching Overview.
    device.write(
      "personal/firing/old-cup/index.md",
      vase.replace("2999", "2026").replace("two vases", "an old cup"),
    );
    device.write("personal/firing/plate/index.md", vase.replace("asked", "done"));
    await device.cli("scan");
    const status = await device.cli("status");
    const listed = await device.cli("ls", "firing");
    expect(status).toContain(
      [
        `Waiting: ${device.at("personal/firing/vase")}  Fire two vases?  (pickup: 2999-03-10 18:00)`,
        "    # Keep upright",
        "    40 cm high.",
        "    When the user has decided: sowuu skills kiln",
        `Missed: ${device.at("personal/firing/cup")}  Fire a cup?  (pickup: ${yesterday} 18:00)`,
      ].join("\n"),
    );
    expect(status).not.toContain("Fire an old cup?");
    expect(listed).toContain(
      `${device.at("personal/firing/vase")}  Fire two vases?  (pickup: 2999-03-10 18:00)`,
    );
    expect(listed).toContain(
      `${device.at("personal/firing/cup")}  Fire a cup?  (pickup: ${yesterday} 18:00)`,
    );
    expect(await device.json("status")).toMatchObject({
      overview: { open: { count: 1, items: [{ title: "Fire two vases?" }] }, ended: { count: 1 } },
    });
    device.write("personal/firing/paid/jug/index.md", vase.replace("2999", "2026"));
    await device.cli("scan");
    expect(await device.cli("status")).toContain("(pickup: 2026-03-10 18:00, overdue)");
    expect(await device.cli("ls", "firing/paid")).toContain("(pickup: 2026-03-10 18:00, overdue)");
    // What is overdue without being a question has the same form, also with only a month.
    device.write(
      "personal/firing/glaze/bowl/index.md",
      "---\ntitle: Bowl\nstage: open\ndry: 2026-02\n---\n",
    );
    await device.cli("scan");
    const bowl = `${device.at("personal/firing/glaze/bowl")}  Bowl  (dry: 2026-02, overdue)`;
    expect(await device.cli("status")).toContain(`Overdue: ${bowl}`);
    expect(await device.cli("ls", "firing/glaze")).toContain(bowl);
    for (const [id, title, dry] of [
      ["mug", "Mug", "2026-01"],
      ["plate", "Plate", "2026-03"],
      ["dish", "Dish", "2026-04"],
      ["jar", "Jar", "2026-05"],
    ]) {
      device.write(
        `personal/firing/glaze/${id}/index.md`,
        `---\ntitle: ${title}\nstage: open\ndry: ${dry}\n---\n`,
      );
    }
    await device.cli("scan");
    const withOverdue = await device.cli("status");
    expect(withOverdue).toContain("Overdue: 1 older. See `sowuu status --limit 5`.");
    expect(withOverdue.indexOf("Jar")).toBeLessThan(withOverdue.indexOf("Bowl"));
    for (let i = 0; i < 10; i++) device.write(`personal/firing/next${i}/index.md`, vase);
    await device.cli("scan");
    expect(await device.cli("status")).toContain("sowuu status --limit 12");
    expect((await device.cli("status", "--limit", "12")).match(/^Waiting: /gm)).toHaveLength(12);
  } finally {
    await device.cli("daemon", "stop");
  }
});

test("connect accepts an existing token beginning with -V and -V still prints the version", async () => {
  const other = new Device("legacy");
  await other.cli("init", "--root", other.root, "--name", "Legacy");
  const file = join(dir, "server/access-token");
  const saved = fs.readFileSync(file);
  try {
    fs.writeFileSync(file, "-Vabc");
    const version = await other.cli("-V");
    expect(version).toBe(await other.cli("--version"));
    const result = await other.cli("connect", `http://127.0.0.1:${port}`, "--token", "-Vabc");
    expect(result).not.toBe(version);
    expect(await other.cli("invite")).toMatch(/^sowuu-invite-/);
  } finally {
    fs.writeFileSync(file, saved);
    await other.cli("daemon", "stop");
  }
});

test("search names the file, and says what it did not search when it finds few or no hits", async () => {
  const path = "personal/papers/move";
  laptop.write(path + "/index.md", "---\nfirm: Otter & Sons\n---\n# Moving day\n");
  laptop.write(path + "/calls.txt", "Call the movers.");
  laptop.write(path + "/booking.eml", "Subject: Booking CC418");
  laptop.write(path + "/lunch.ics", "SUMMARY:Order a sandwich");
  laptop.write(path + "/prices.csv", "firm,price\nEast,380");
  laptop.write(path + "/saved.html", "<p>spare keys</p>");
  laptop.write("personal/papers/older/original/log", "raw");
  laptop.write("personal/papers/older/index.md", "# Earlier");
  // No extension reads this kind, so nothing changes while the test runs.
  laptop.write(path + "/lease.dwg", "AC1032\n\0deadline");
  laptop.write(path + "/notes/2026-12-30.md", "Recommend East. Lee must agree.");
  await laptop.cli("scan");
  const search = (...args: string[]) =>
    run(process.execPath, [CLI, "search", ...args], { env: laptop.env });
  const hint =
    "1 file was not searched, or only in part, such as lease.dwg. See `sowuu ls --unsearched papers`.";
  const thin = await search("movers", "--in", "papers");
  expect(thin.stdout).toContain("calls.txt  Call the movers.");
  expect(thin.stderr).toContain(hint);
  const sub = await search("Lee", "--in", join(laptop.root, path, "notes"));
  expect(sub.stdout).toContain("notes/2026-12-30.md  Recommend East. Lee must agree.");
  expect((await search("movers", "--in", join(laptop.root, path, "notes"))).stdout).toBe("");
  expect((await search("otter", "movers")).stdout).toBe(
    `${laptop.at(path)}  Moving day\n    index.md  firm: Otter & Sons\n    calls.txt  Call the movers.\n`,
  );
  expect((await search("deadline", "--in", "papers")).stderr).toContain(hint);
  for (const n of [1, 2, 3, 4])
    laptop.write(`personal/papers/extra-${n}/index.md`, `# Extra ${n}\ncommonword`);
  await laptop.cli("scan");
  expect((await search("commonword", "--in", "papers")).stderr).not.toContain("--unsearched");
  const json = await search("deadline", "--in", "papers", "--json");
  expect(json.stderr).toContain(hint);
  expect(JSON.parse(json.stdout)).toEqual([]);
  const narrowed = await search("deadline", "--in", "papers", "--since", "2020-01-01");
  expect(narrowed.stderr).toContain("sowuu ls --unsearched papers --since 2020-01-01`");
  expect((await search("deadline", "--in", "nonexistent")).stderr).not.toContain("--unsearched");
  const first = await run(process.execPath, [CLI, "ls", "--unsearched", "papers", "--limit", "1"], {
    env: laptop.env,
  });
  expect(first.stdout).toContain("lease.dwg");
  // The same number as in the hint above.
  expect(first.stderr).not.toContain("--limit");
  expect(first.stderr).toContain("Not in this list: 1 in `original/`");
  expect(await laptop.json("ls", "--unsearched", "papers")).toEqual([
    { uri: "sowuu://" + path, dir: laptop.at(path), path: "lease.dwg", reason: "binary" },
  ]);
  expect(await laptop.json("search", "CC418")).toMatchObject([
    {
      title: "Moving day",
      snippet: "Subject: Booking CC418",
      matches: [{ path: "booking.eml" }],
    },
  ]);
  await eventually(async () =>
    expect(await devbox.cli("search", "sandwich")).toContain("lunch.ics"),
  );
  const read = await laptop.cli("read", laptop.at(path));
  for (const text of ["movers", "East,380", "CC418", "sandwich", "spare keys", "Lee must agree."])
    expect(read).toContain(text);
  expect(read).not.toContain("deadline");
  const whole = await laptop.json("read", laptop.at(path));
  expect(whole).toMatchObject({ body: "# Moving day\n", files: { length: 8 } });
  expect(whole).not.toHaveProperty("preview");
});

test("read keeps dated notes legible beside many large files and points to the rest", async () => {
  const path = "personal/archive/record";
  laptop.write(path + "/index.md", "# Record\n\n" + "y".repeat(20_000) + "\n");
  for (let i = 1; i <= 31; i++)
    laptop.write(
      path + "/notes/2026-12-" + String(i).padStart(2, "0") + ".md",
      "Start " + "x".repeat(1000) + "\nWaiting for approval " + i,
    );
  await laptop.cli("scan");
  const text = await laptop.cli("read", laptop.at(path));
  expect(text).toContain("# Record\n\n" + "y".repeat(20_000) + "\n");
  expect(text.length).toBeLessThan(28_000);
  expect(text).toContain("Waiting for approval 31");
  expect(text).toContain("notes/2026-12-31.md");
  expect(text).toContain("--json");
  expect(text).toContain("full files");
  expect(await laptop.json("read", laptop.at(path))).toMatchObject({ files: { length: 32 } });
});

test("agents can work by name, and scan names any rejected folder at once", async () => {
  const d = new Device("teahouse");
  onTestFinished(async () => {
    await d.cli("daemon", "stop");
  });
  await d.cli("init", "--root", d.root, "--name", "茶庄柜台电脑");
  d.write("personal/人/Roof 2019 #2/index.md", "# Copper");
  const bad = "personal/人/" + "p".repeat(101);
  d.write(bad + "/index.md", "keep");
  for (const cmd of ["scan", "status"]) {
    expect(await d.cli(cmd)).toContain(bad + ": Not saved: the name is too long");
  }
  const item = "sowuu://personal/%E4%BA%BA/Roof%202019%20%232";
  expect(await d.cli("read", item)).toContain("Copper");
  expect(await d.cli("search", "Roof", "--in", "人")).toContain("Copper");
  expect(await d.cli("ls", "sowuu://personal/%E4%BA%BA")).toContain("Roof 2019 #2");
  expect(await d.json("status")).toMatchObject({ device: { slug: "茶庄柜台电脑" } });
  const id = "00000000-0000-4000-8000-000000000012";
  const line = {
    timestamp: "2026-12-01T10:00:00.000Z",
    type: "response_item",
    payload: { type: "message", role: "user", content: [{ type: "text", text: "Which roof?" }] },
  };
  fs.mkdirSync(d.sessions, { recursive: true });
  const file = join(d.sessions, `rollout-${id}.jsonl`);
  fs.writeFileSync(file, JSON.stringify(line));
  fs.utimesSync(file, 1_700_000_000, 1_700_000_000);
  await d.cli("sub", "add", "agent-sessions/codex");
  await eventually(() =>
    expect(d.read(`personal/agent-session/codex/茶庄柜台电脑/${id}/index.md`)).toContain(
      "Which roof?",
    ),
  );
  // A multi-file folder reports top matches, the rest with an exact command, and lists all under `--in <folder>`.
  const folder = "personal/合唱团/槐荫档案";
  d.write(`${folder}/index.md`, "# 槐荫档案\n");
  for (let i = 1; i <= 7; i++) d.write(`${folder}/来电${i}.md`, `歌手 ${i} 还没回。\n`);
  await d.cli("scan");
  const capped = await d.cli("search", "没回", "--in", "合唱团");
  expect(capped).toContain('2 more in this folder. See `sowuu search "没回" --in ');
  const all = await d.cli("search", "没回", "--in", d.at(folder));
  expect(all).not.toContain("more in this folder");
  for (let i = 1; i <= 7; i++) expect(all).toContain(`来电${i}.md`);

  // Folded accents, similar word forms labeled after exact hits, exact file names, and exact title priority.
  d.write("personal/note/vaino/index.md", "# Väinö Mäki\n\nCheck hydraulic brake pad.\n");
  d.write("personal/note/brakes/index.md", "# Brakes log\n\nDisc brakes replaced.\n");
  d.write("personal/note/prints/index.md", "# Prints\n");
  fs.writeFileSync(join(d.at("personal/note/prints"), "poster.pdf"), "%PDF-1.7\n");
  d.write("personal/note/roof-page/index.md", "# Roof\n\n" + "Inspection details. ".repeat(30));
  d.write("personal/note/roof-files/index.md", "# Archive\n");
  for (let i = 0; i < 15; i++) d.write(`personal/note/roof-files/roof-${i}.md`, `roof ${i}\n`);
  await d.cli("scan");
  expect(await d.cli("search", "Vaino")).toContain("Väinö Mäki");
  const brakesOut = await d.cli("search", "brakes");
  expect(brakesOut).toContain("Brakes log");
  expect(brakesOut).toContain("Similar words:");
  expect(brakesOut.indexOf("Brakes log")).toBeLessThan(brakesOut.indexOf("Similar words:"));
  expect(brakesOut.indexOf("Similar words:")).toBeLessThan(brakesOut.indexOf("Väinö Mäki"));
  // Also whoever sees only the lines with the word can tell it from what was asked for.
  expect(brakesOut).toMatch(/^ +Similar: index\.md +Check hydraulic brake pad\./m);
  expect(brakesOut).toMatch(/^ +index\.md +Disc brakes replaced\./m);
  expect(await d.json("search", "brakes")).toMatchObject([
    { title: "Brakes log" },
    { title: "Väinö Mäki", similar: true },
  ]);
  expect(await d.cli("search", "poster.pdf")).toContain("poster.pdf");
  expect(await d.cli("search", "pdf")).toBe("");
  expect((await d.json<{ title: string }[]>("search", "roof"))[0]?.title).toBe("Roof");
});

test.skipIf(process.platform === "win32")(
  "the command that shows the rest of a folder works as it is printed",
  async () => {
    const d = new Device("copier");
    onTestFinished(async () => void (await d.cli("daemon", "stop")));
    await d.cli("init", "--root", d.root, "--name", "Copier");
    const folder = "personal/note/it's 合唱 $HOME";
    d.write(`${folder}/index.md`, `---\nplace: a "b" $c\n---\n# Folder\n`);
    const text = `say "hi" -5 \\$HOME don't \`x\` back\\ 没回 100% a!b`;
    for (let i = 0; i < 60; i++) d.write(`${folder}/${i}.md`, text);
    await d.cli("scan");
    for (const word of [
      '"hi"',
      "-5",
      "$HOME",
      "don't",
      "`x`",
      "back\\",
      "没回",
      "100%",
      "a!b",
      '-5 "hi',
    ]) {
      const out = await d.cli("search", "--where", 'place=a "b" $c', "--", word);
      const command = /55 more in this folder\. See `(sowuu .+)`\.$/m.exec(out)?.[1];
      expect(command, out).toBeDefined();
      const script = `sowuu() { "${process.execPath}" "${CLI}" "$@"; }; ${command}`;
      const { stdout: rest } = await run("/bin/sh", ["-c", script], { env: d.env });
      expect(rest.match(/^ {4}\d+\.md /gm), command).toHaveLength(60);
    }
  },
);

test("ls marks a conflicted resource like LIST.md does", async () => {
  const device = new Device("ls-conflict");
  fs.mkdirSync(device.home, { recursive: true });
  fs.copyFileSync(join(laptop.home, "config.json"), join(device.home, "config.json"));
  const { spaces: _, ...status } = await laptop.json<ReturnType<Core["status"]>>("status");
  const list = [
    {
      uri: "sowuu://personal/note/kiln",
      dir: join(laptop.root, "personal/note/kiln"),
      type: "note",
      title: "Kiln Schedule",
      revision: "r1",
      updated: Date.now(),
      conflicted: true,
      meta: {},
    },
    {
      uri: "sowuu://personal/note/clay",
      dir: join(laptop.root, "personal/note/clay"),
      type: "note",
      title: "Wet Clay",
      revision: "r2",
      updated: Date.now(),
      meta: {},
    },
  ];
  const core = {
    home: device.home,
    status: () => ({ ...status, spaces: [] }),
    list: () => list,
    dates: () => [],
    outdated: () => ({ sources: [], automaticPause: null }),
  } as unknown as Core;
  const ipc = await serve(core, () => {});
  try {
    const out = await device.cli("ls", "note");
    expect(out).toContain("Kiln Schedule  (CONFLICT)");
    expect(out).toMatch(/Wet Clay$/m);
  } finally {
    await new Promise((resolve) => ipc.close(resolve));
  }
});

test("status never says synced beside waiting to upload", async () => {
  const device = new Device("status-unsent");
  fs.mkdirSync(device.home, { recursive: true });
  const { spaces: _, ...status } = await laptop.json<ReturnType<Core["status"]>>("status");
  const none = { count: 0, items: [] };
  const now = Date.now();
  let space = {
    name: "personal",
    server: "http://127.0.0.1:7411",
    state: "idle" as "idle" | "offline",
    error: null as string | null,
    lastSync: now,
    cursor: 5,
    unsent: 2,
    rejected: [],
  };
  const core = {
    home: device.home,
    status: () => ({
      ...status,
      spaces: [space],
      needs: [],
      conflicts: [],
      problems: [],
      paused: null,
    }),
    overview: () => ({ open: none, ended: none, starting: false }),
    agents: () => ({ page: null, agreed: null, everywhere: false, devices: [] }),
  } as unknown as Core;
  const ipc = await serve(core, () => {});
  try {
    const waiting = await device.cli("status");
    expect(waiting).toContain("personal: idle, last synced just now, 2 waiting to upload");
    expect(waiting).not.toContain(", synced just now");

    space = { ...space, state: "offline", error: "No server answers at this address" };
    const offline = await device.cli("status");
    expect(offline).toContain(
      "personal: offline, No server answers at this address, last synced just now, 2 waiting to upload",
    );

    space = { ...space, state: "idle", error: null, unsent: 0 };
    expect(await device.cli("status")).toContain("personal: idle, synced just now  http://");
  } finally {
    await new Promise((resolve) => ipc.close(resolve));
  }
});

test("ls, search, read, and empty changes warn on stderr when a shared space is behind, and stay silent when in step", async () => {
  const device = new Device("stale-notice");
  fs.mkdirSync(device.home, { recursive: true });
  fs.copyFileSync(join(laptop.home, "config.json"), join(device.home, "config.json"));
  const { spaces: _, ...status } = await laptop.json<ReturnType<Core["status"]>>("status");
  const now = Date.now();
  let space = {
    name: "personal",
    server: "http://127.0.0.1:7411",
    state: "offline" as "idle" | "syncing" | "offline",
    error: "No server answers at this address" as string | null,
    lastSync: now - 3 * 3600_000,
    cursor: 5,
    unsent: 0,
    rejected: [],
    hasOthers: true,
  };
  const note = {
    uri: "sowuu://personal/note/kiln",
    dir: join(laptop.root, "personal/note/kiln"),
    type: "note",
    title: "Kiln Schedule",
    revision: "r1",
    updated: now,
    meta: {},
    body: "# Kiln Schedule\n\nFeb 18 full.\n",
    files: [{ path: "index.md", size: 30 }],
    kind: "authored",
    actor: "cli",
    origin: null,
    conflicts: [],
    backlinks: [],
  };
  const core = {
    home: device.home,
    status: () => ({ ...status, spaces: [space] }),
    groups: () => [{ path: "personal/note", count: 1, collected: 0 }],
    list: () => [note],
    dates: () => [],
    outdated: () => ({ sources: [], automaticPause: null }),
    search: () => [],
    countOf: () => 0,
    unsearched: () => ({ files: [], count: 0, original: 0, indexing: false, extracting: null }),
    locate: () => ({ uri: note.uri, file: null }),
    read: () => note,
    sources: () => [],
    listSubscriptions: () => [
      {
        id: "kept0001",
        extension: "kept",
        source: "copy",
        title: "kept/copy",
        params: {},
        values: [],
        enabled: true,
        here: true,
        blocked: "missing",
        collectors: [
          {
            id: "dev1",
            name: "Desk",
            here: true,
            leaving: false,
            params: {},
            values: [],
            stopped: { kind: "missing" },
            trouble: { kind: "missing" },
          },
        ],
        state: {
          running: false,
          lastRun: now,
          lastSuccess: now,
          failures: 0,
          unavailable: false,
          error: null,
        },
      },
      {
        id: "kept0002",
        extension: "kept",
        source: "copy",
        title: "kept/copy",
        params: {},
        values: [],
        enabled: false,
        here: true,
        blocked: "missing",
        collectors: [
          {
            id: "dev1",
            name: "Desk",
            here: true,
            leaving: false,
            params: {},
            values: [],
            stopped: { kind: "paused" },
            trouble: null,
          },
        ],
        state: {
          running: false,
          lastRun: now,
          lastSuccess: now,
          failures: 0,
          unavailable: false,
          error: null,
        },
      },
    ],
    notifications: () => ({ rules: [], automaticPause: null, here: true, pending: [] }),
    types: () => [],
    changes: () => ({
      changes: [],
      collected: [],
      authored: [],
      same: 0,
      rest: [],
      since: "desk-0-000000",
      mark: "desk-0-000000",
    }),
  } as unknown as Core;
  const ipc = await serve(core, () => {});
  const callCli = (...args: string[]) => run(process.execPath, [CLI, ...args], { env: device.env });
  try {
    for (const args of [
      ["ls"],
      ["ls", "note"],
      ["search", "missing-word"],
      ["read", "note/kiln"],
      ["changes"],
      ["--json", "ls", "note"],
      ["--json", "changes"],
    ]) {
      const { stdout, stderr } = await callCli(...args);
      expect(stderr, args.join(" ")).toContain("This content may be out of date:");
      expect(stderr, args.join(" ")).toContain("(3 h ago). Sync does not work now");
      if (args[0] === "--json") expect(() => JSON.parse(stdout)).not.toThrow();
    }
    const auto = (await callCli("auto", "ls")).stdout;
    expect(auto).toContain("The extension is not installed");
    expect(auto).not.toContain("checked here");
    expect(auto).not.toContain("last up to date");

    // Silent when in step, syncing, solo, or briefly offline (<= 1 min).
    for (const quiet of [
      { state: "idle" as const, error: null, lastSync: now - 10_000, hasOthers: true },
      { state: "syncing" as const, error: null, lastSync: now - 3 * 3600_000, hasOthers: true },
      { state: "offline" as const, error: "gone", lastSync: now - 20_000, hasOthers: true },
      { state: "offline" as const, error: "gone", lastSync: now - 3 * 3600_000, hasOthers: false },
    ]) {
      space = { ...space, ...quiet };
      for (const args of [["ls", "note"], ["read", "note/kiln"], ["changes"]]) {
        const { stderr } = await callCli(...args);
        expect(stderr, `${quiet.state}/${quiet.hasOthers} ${args.join(" ")}`).toBe("");
      }
    }
  } finally {
    await new Promise((resolve) => ipc.close(resolve));
  }
});

test("sowuu search hints at Deleted when nothing live matches", async () => {
  const d = new Device("deleted-hint");
  onTestFinished(async () => void (await d.cli("daemon", "stop")));
  await d.cli("init", "--root", d.root, "--name", "Finder");
  d.write("personal/notice/water-system/n1/index.md", "# Valve check\n\nClose pipe 4.\n");
  await d.cli("scan");
  fs.rmSync(join(d.root, "personal/notice/water-system"), { recursive: true });
  await d.cli("scan");

  const { stderr: byFolder } = await run(process.execPath, [CLI, "search", "water system"], {
    env: d.env,
  });
  expect(byFolder).toContain('1 resource matching in Deleted, such as "Valve check"');
  expect(byFolder).toContain("sowuu ls --deleted");

  const { stderr: byBody } = await run(process.execPath, [CLI, "search", "pipe"], { env: d.env });
  expect(byBody).not.toContain("Deleted");
});

test("sowuu connect and sowuu recovery-code print server address and recovery code together", async () => {
  const d = new Device("recovery-pair");
  onTestFinished(async () => void (await d.cli("daemon", "stop")));
  await d.cli("init", "--root", d.root, "--name", "Owner");
  const serverUrl = `http://127.0.0.1:${port}`;
  const connected = await d.cli("connect", serverUrl, "--token", token);
  expect(connected).toContain(`Server: ${serverUrl}`);
  expect(connected).toMatch(/Recovery code: [A-Z0-9-]{39}/);
  // Connecting a second device to a server that already has a space still works, and warns how to leave & join instead.
  const second = new Device("second-space");
  onTestFinished(async () => void (await second.cli("daemon", "stop").catch(() => {})));
  await second.cli("init", "--root", second.root, "--name", "Second");
  const warned = await second.cli("connect", serverUrl, "--token", token);
  expect(warned).toContain("Connected.");
  expect(warned).toContain("sowuu disconnect");
  expect(warned).toContain("sowuu join");
  const rotated = await d.cli("recovery-code");
  expect(rotated).toContain(`Server: ${serverUrl}`);
  expect(rotated).toMatch(/Recovery code: [A-Z0-9-]{39}/);

  const other = new Device("lost-device");
  onTestFinished(async () => void (await other.cli("daemon", "stop").catch(() => {})));
  const { invite } = await d.json<{ invite: string }>("invite");
  await other.cli("join", invite, "--root", other.root, "--name", "Lost Laptop");
  const list = await d.json<{ id: string; name: string }[]>("devices");
  const lost = list.find((item) => item.name === "Lost Laptop")!;
  const removed = await d.cli("devices", "--remove", lost.id);
  expect(removed).toContain("sowuu recovery-code");
});

test("daemon stop waits until the background process has actually exited", async () => {
  const d = new Device("stop-wait");
  onTestFinished(async () => {
    await d.cli("daemon", "stop").catch(() => {});
  });
  await d.cli("init", "--root", d.root, "--name", "Stopper");
  const { pid } = await d.json<{ pid: number }>("status");
  expect(pid).toBeGreaterThan(0);
  await d.cli("daemon", "stop");
  expect(() => process.kill(pid, 0)).toThrow();
  removeDir(d.home);
});

test("daemon stop ends a starting extension's worker before returning", async () => {
  const d = new Device("stop-starting");
  onTestFinished(async () => {
    await d.cli("daemon", "stop").catch(() => {});
  });
  await d.cli("init", "--root", d.root, "--name", "StopStarting");
  const extDir = join(dir, "slow-start-ext");
  fs.mkdirSync(extDir, { recursive: true });
  fs.writeFileSync(
    join(extDir, "package.json"),
    JSON.stringify({
      name: "slow-start-ext",
      version: "1.0.0",
      sowuu: { title: "Slow Start", api: 1, collector: "collector.ts", owns: ["slowstart"] },
    }),
  );
  fs.writeFileSync(
    join(extDir, "collector.ts"),
    'import { defineCollector } from "@sowuu/sdk";\nexport default defineCollector(() => {});\n',
  );
  await d.cli("ext", "add", extDir, "--yes");
  await d.cli("daemon", "stop");

  const pidFile = join(dir, "slow-start.pid");
  fs.writeFileSync(
    join(extDir, "collector.ts"),
    `import { writeFileSync } from "node:fs";
import { defineCollector } from "@sowuu/sdk";
// Outlives an abrupt daemon exit long enough to catch ` +
      "`daemon stop`" +
      ` returning before the worker dies.
process.prependListener("disconnect", () => {
  const until = Date.now() + 500;
  while (Date.now() < until) {}
});
export default defineCollector(async () => {
  writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
  await new Promise(() => {});
});\n`,
  );
  await d.cli("daemon", "start");
  const { pid: daemonPid } = (await call(d.home, "status")) as { pid: number };
  await eventually(() => expect(fs.existsSync(pidFile)).toBe(true));
  const workerPid = Number(fs.readFileSync(pidFile, "utf8"));
  expect(workerPid).toBeGreaterThan(0);
  expect(() => process.kill(workerPid, 0)).not.toThrow();

  await d.cli("daemon", "stop");
  expect(() => process.kill(daemonPid, 0)).toThrow();
  expect(() => process.kill(workerPid, 0)).toThrow();
});
test("sowuu scan and sync exit non-zero when a file could not be saved", async () => {
  if (process.platform === "win32" || process.getuid?.() === 0) return;
  const d = new Device("unsaved-exit");
  onTestFinished(async () => {
    fs.chmodSync(join(d.root, "personal/note/locked/index.md"), 0o644);
    await d.cli("daemon", "stop").catch(() => {});
  });
  await d.cli("init", "--root", d.root, "--name", "Exit Box");
  const file = join(d.root, "personal/note/locked/index.md");
  fs.mkdirSync(dirname(file), { recursive: true });
  fs.writeFileSync(file, "# Locked\n");
  fs.chmodSync(file, 0o000);
  await expect(d.cli("scan")).rejects.toThrow();
  await expect(d.cli("sync")).rejects.toThrow();
  fs.chmodSync(file, 0o644);
  await d.cli("scan");
  await d.cli("sync");
});

test("sowuu daemon status reports running state without starting it, and failed init leaves no config", async () => {
  const d = new Device("daemon-status");
  onTestFinished(async () => void (await d.cli("daemon", "stop").catch(() => {})));
  expect(await d.cli("daemon", "status")).toBe("The background process is not running");
  expect(await d.json<{ running: boolean }>("daemon", "status")).toEqual({ running: false });
  await d.cli("init", "--root", d.root, "--name", "Status Box");
  expect(await d.cli("daemon", "status")).toBe("The background process is running");
  await d.cli("daemon", "stop");
  expect(await d.cli("daemon", "status")).toBe("The background process is not running");

  const broken = new Device("broken-init");
  fs.mkdirSync(join(broken.home, "state.db"), { recursive: true });
  await expect(broken.cli("init", "--root", broken.root, "--name", "Broken")).rejects.toThrow();
  expect(fs.existsSync(join(broken.home, "config.json"))).toBe(false);
  expect(fs.existsSync(broken.root)).toBe(false);

  // If the daemon is still starting after the wait, keep config and root and tell the user how to check.
  const slow = new Device("slow-init");
  onTestFinished(async () => {
    await eventually(async () =>
      expect(await slow.cli("daemon", "status")).toBe("The background process is running"),
    ).catch(() => {});
    await slow.cli("daemon", "stop").catch(() => {});
  });
  const slowErr = await run(
    process.execPath,
    [CLI, "init", "--root", slow.root, "--name", "Slow"],
    {
      env: { ...slow.env, SOWUU_START_TIMEOUT: "1" },
    },
  ).catch((e: unknown) => e);
  expect(slowErr).toBeInstanceOf(Error);
  expect((slowErr as { stderr?: string }).stderr).toMatch(/still starting.*sowuu daemon status/);
  expect(fs.existsSync(join(slow.home, "config.json"))).toBe(true);
  expect(fs.existsSync(slow.root)).toBe(true);
  await eventually(async () =>
    expect(await slow.cli("daemon", "status")).toBe("The background process is running"),
  );
});

test("scripts state as a fact when a saved item will get a reminder, and omit it when it will not", async () => {
  const d = new Device("remind-line");
  onTestFinished(async () => void (await d.cli("daemon", "stop").catch(() => {})));
  await d.cli("init", "--root", d.root, "--name", "Desk");
  const nextYear = `${new Date().getFullYear() + 1}-05-10T18:00`;
  const reminderLine =
    "A reminder comes 4 hours before, unless they have already seen it on the Overview.";
  const script = (path: string, ...args: string[]) =>
    d.cli("run", join(d.root, "skills", path), ...args);

  // Dated open task prints the factual reminder line; undated task does not.
  const dated = await script(
    "todo/scripts/add.ts",
    "--title",
    "Return hall key",
    "--due",
    nextYear,
  );
  expect(dated).toContain(reminderLine);
  const undated = await script("todo/scripts/add.ts", "--title", "Sort nails");
  expect(undated).not.toContain(reminderLine);
  const undatedPath = undated.split("\n")[0]!;

  // Adding a due date via edit.ts prints the line; marking done does not.
  expect(await script("todo/scripts/edit.ts", "--task", undatedPath, "--due", nextYear)).toContain(
    reminderLine,
  );
  expect(await script("todo/scripts/done.ts", "--task", undatedPath)).not.toContain(reminderLine);

  // Question card with future --until keeps the line even though ask.ts replaces message; without --until omits it.
  const asked = await script(
    "questions/scripts/ask.ts",
    "--title",
    "Accept the gas offer?",
    "--otherwise",
    "The offer expires.",
    "--until",
    nextYear,
  );
  expect(asked).toContain("Asked.");
  expect(asked).toContain(reminderLine);
  const noUntil = await script(
    "questions/scripts/ask.ts",
    "--title",
    "Paint the shed green?",
    "--otherwise",
    "It stays grey.",
  );
  expect(noUntil).not.toContain(reminderLine);

  // Muting todo or pausing automatic runs suppresses the line because no reminder will come.
  await d.cli("auto", "mute", "todo");
  expect(
    await script("todo/scripts/add.ts", "--title", "Muted task", "--due", nextYear),
  ).not.toContain(reminderLine);
  await d.cli("auto", "unmute", "todo");
  await d.cli("auto", "pause");
  expect(
    await script("todo/scripts/add.ts", "--title", "Paused task", "--due", nextYear),
  ).not.toContain(reminderLine);
});
