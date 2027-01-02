import { spawn } from "node:child_process";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterAll, beforeAll, expect, test, vi } from "vite-plus/test";
import { sandboxProfile } from "../src/login.ts";
import * as outside from "../src/outside.ts";
import { copyInstructions, fileTools, terminal } from "../src/outside.ts";
import { timeOf } from "../src/dates.ts";
import { Hub, planOf, SESSION_LIMIT } from "../src/hub.ts";
import type { Session } from "../src/hub.ts";
import { Records } from "../src/records.ts";
import { loadScenario } from "../src/scenario.ts";
import { Services } from "../src/services.ts";
import { StepTimeline } from "../src/story.ts";
import { Stage } from "../src/stage.ts";
import { builtAt, Version } from "../src/version.ts";
import { controlMark } from "../src/visit.ts";
import { Window } from "../src/window.ts";
import { nameToLoad, relocate, World } from "../src/world.ts";

/** With the real programs of Sowuu, but without a model. Worlds need the sandbox of macOS, and Claude Code. */
const canRun =
  process.platform === "darwin" &&
  process.env.PATH!.split(delimiter).some((dir) => existsSync(join(dir, "claude")));
const scenario = loadScenario(join(import.meta.dirname, "../people/_smoke"));
// The runner's deadline includes Electron startup and shutdown as well as the visit.
const desktopTest = { timeout: 120_000 };
const worlds: World[] = [];
const makeWorld = (sowuu: string, kind: "claude" | "codex" = "claude") => {
  const world = new World({
    person: scenario.name,
    services: ["mail", "garage"],
    worker: { kind, model: "none" },
    sowuu,
    base: realpathSync(tmpdir()),
  });
  worlds.push(world);
  return world;
};
let version: Version;
let sowuu: string;
const installed = mkdtempSync(join(realpathSync(tmpdir()), "sowuu-installed-"));
beforeAll(() => {
  if (!canRun) return;
  version = new Version(join(import.meta.dirname, "../.."));
  sowuu = version.install(join(installed, "sowuu"));
});
afterAll(async () => {
  for (const world of worlds) {
    await version.stop(world);
    world.remove();
  }
  rmSync(installed, { recursive: true, force: true });
});

test("the login client receives only the prompt, schema and bounded turn count", () => {
  expect(
    planOf("claude", ["-p", "--output-format=json", "--append-system-prompt", "x", "hi"], "", 80),
  ).toMatchObject({
    format: "json",
    more: "x",
    prompt: "hi",
    turns: 80,
  });
  expect(planOf("codex", ["exec", "-"], "hello", 80).prompt).toBe("hello");
  const read = planOf("codex", ["exec", "--sandbox=read-only", "--json", "-"], "hello", 80);
  expect(read.format).toBe("stream-json");
  expect(read.access).toBeDefined();
  expect(read.access?.shell).toBeUndefined();
  expect(read.access?.writable).toBeUndefined();
  expect(planOf("codex", ["exec", "-s", "workspace-write"], "go", 80).access?.writable).toBe(".");
  expect(
    planOf("codex", ["exec", "--dangerously-bypass-approvals-and-sandbox"], "go", 80).access,
  ).toBeUndefined();
  expect(() => planOf("claude", ["-p", "--settings", "file"], "", 80)).toThrow(
    "Settings file not found",
  );
  expect(() => planOf("claude", ["-p", "--restricted", "--mcp-config", "{}"], "", 80)).toThrow(
    "error: unknown option '--mcp-config'",
  );
  expect(() => planOf("codex", ["exec", "-c", "alt"], "", 80)).toThrow("Invalid override");
});

test("a saved world goes on under its own name, unless somebody is using it", () => {
  const base = mkdtempSync(join(tmpdir(), "world-"));
  try {
    expect(nameToLoad("habcdefgh2", base)).toBe("habcdefgh2");
    mkdirSync(join(base, "habcdefgh2"));
    const other = nameToLoad("habcdefgh2", base);
    expect(other).toMatch(/^h[a-z2-9]{9}$/);
    expect(other).not.toBe("habcdefgh2");
  } finally {
    rmSync(base, { recursive: true });
  }
});

test("a copy at another path has the new path everywhere, and what a link leads to stays as it is", () => {
  const dir = mkdtempSync(join(tmpdir(), "world-"));
  const hash = (content: string) => createHash("sha256").update(content).digest("hex");
  const write = (file: string, content: string) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  };
  try {
    const [home, real] = [join(dir, "home"), join(dir, "real")];
    for (const path of [home, real]) mkdirSync(path);
    const text = "see /private/tmp/hold/me";
    write(join(real, "a.txt"), text);
    const outside = new DatabaseSync(join(real, "b.db"));
    outside.exec(
      "PRAGMA journal_mode = WAL; CREATE TABLE t (x TEXT); INSERT INTO t VALUES ('hold')",
    );
    symlinkSync(real, join(home, "link"));
    write(join(home, "-tmp-hold-me/a.txt"), text);
    write(join(home, "blobs", hash(text).slice(0, 2), hash(text)), text);
    const db = new DatabaseSync(join(home, "c.db"));
    db.exec("CREATE TABLE t (x TEXT)");
    db.prepare("INSERT INTO t VALUES (?)").run(JSON.stringify({ file: hash(text), at: text }));
    db.close();
    // What a program leaves that was killed while it had a database open.
    for (const end of ["", "-wal", "-shm"])
      copyFileSync(join(real, `b.db${end}`), join(home, `k.db${end}`));
    const look = () => readdirSync(real).map((name) => [name, statSync(join(real, name)).mtimeMs]);
    const before = look();

    relocate(home, "hold", "hnew");
    const next = "see /private/tmp/hnew/me";
    expect(readFileSync(join(home, "-tmp-hnew-me/a.txt"), "utf8")).toBe(next);
    const name = hash(next);
    expect(readFileSync(join(home, "blobs", name.slice(0, 2), name), "utf8")).toBe(next);
    const moved = new DatabaseSync(join(home, "c.db"));
    const row = { x: JSON.stringify({ file: name, at: next }) };
    expect(moved.prepare("SELECT x FROM t").get()).toEqual(row);
    moved.close();
    const killed = new DatabaseSync(join(home, "k.db"));
    expect(killed.prepare("SELECT x FROM t").get()).toEqual({ x: "hnew" });
    killed.close();
    expect(look()).toEqual(before);
    expect(readFileSync(join(real, "a.txt"), "utf8")).toBe(text);
    outside.close();
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test
  .skipIf(!canRun)
  .concurrent(
    "a world can be kept and go on at another path, in the time of the story",
    desktopTest,
    async () => {
      const first = makeWorld(sowuu);
      first.fill(scenario);
      first.clock.set(timeOf(-1, "19:00"));
      const run = async (world: World, ...args: string[]) => {
        const { code, out, log } = await world.run("sowuu", args);
        expect(log + out, args.join(" ")).not.toMatch(/Error/);
        expect(code, out + log).toBe(0);
        return out;
      };
      await run(first, "init");
      const note = join(first.home, "sowuu/personal/note/where/index.md");
      mkdirSync(dirname(note), { recursive: true });
      writeFileSync(
        note,
        `# Where things are\n\nThe open things are in ${first.home}/Notes/now.txt\n\n${"One more line.\n\n".repeat(60)}The end.\n`,
      );
      await run(first, "scan");
      await version.stop(first);
      const saved = join(first.root, "saved");
      const storage = "desktop/Local Storage/leveldb";
      mkdirSync(join(first.root, storage), { recursive: true });
      writeFileSync(join(first.root, storage, "draft"), "previous visit");
      first.save(saved);
      // Not even the link to the login gets into what is kept.
      expect(
        lstatSync(join(saved, "Library/Keychains"), { throwIfNoEntry: false }),
      ).toBeUndefined();

      const second = makeWorld(sowuu);
      second.load(saved);
      expect(readFileSync(join(second.root, storage, "draft"), "utf8")).toBe("previous visit");
      expect(
        lstatSync(join(second.home, ".codex/auth.json"), { throwIfNoEntry: false }),
      ).toBeUndefined();
      second.clock.set(timeOf(3, "16:00"));
      await version.start(second);
      await vi.waitFor(async () => expect(await version.isBusy(second)).toBe(false), {
        timeout: 15_000,
      });

      // The extensions that come with it compile, as on any computer.
      expect(await run(second, "ext", "ls")).not.toContain("failed");
      const text = await run(second, "read", "sowuu://personal/note/where");
      expect(text).toContain(`${second.home}/Notes/now.txt`);
      expect(await run(second, "search", "open", "things")).toContain(second.home);
      // Neither did the move count as an edit, nor is anything damaged.
      expect(
        (await run(second, "history", "sowuu://personal/note/where")).trim().split("\n"),
      ).toHaveLength(1);
      const status = await run(second, "status");
      expect(status).toContain("Home-Mac");
      expect(status).not.toMatch(/Problem|Conflict|PAUSED|moved aside/);
      expect(readFileSync(join(second.home, "sowuu/personal/note/LIST.md"), "utf8")).toContain(
        "2027-02-28",
      );

      const window = await Window.open(version, second, "en");
      try {
        const press = async (label: RegExp) => {
          const { controls, text } = await window.look();
          const ref = [...controls].find(([, name]) => label.test(name))?.[0];
          if (!ref) throw new Error(`Missing ${label} in the window\n${text}`);
          await window.press(ref);
        };
        expect((await window.look()).text).toContain("Where things are");
        // The library contains the note even when it predates the last visit to Overview.
        await press(/^button "Notes 1"/);
        await press(/^option "Where things are\b/);
        expect((await window.look()).reading.join("\n")).toContain(
          `The open things are in ${second.home}/Notes/now.txt`,
        );
        const isAtEnd = async () => (await window.look()).text.includes("The end.");
        expect(await isAtEnd()).toBe(false);
        for (let n = 0; n < 9 && !(await isAtEnd()); n++) await window.scroll(true);
        expect(await isAtEnd()).toBe(true);
      } finally {
        await window.close();
      }
      const uri = "sowuu://personal/note/where";
      await run(second, "rm", uri);
      expect(await run(second, "--json", "history", uri)).toContain("claude-code");
    },
  );

test
  .skipIf(!canRun)
  .concurrent(
    "the commands of a world reach what is outside of it, and the log knows who used them",
    async () => {
      // A package of one file, because copying the real one is most of the time of a test.
      const small = join(installed, "small");
      mkdirSync(join(small, "dist"), { recursive: true });
      writeFileSync(join(small, "dist/main.mjs"), 'console.log("1.0");');
      const world = makeWorld(small);
      const services = new Services(scenario.services);
      const ended: Session[] = [];
      const errors: string[] = [];
      const hub = new Hub({
        socket: world.socket,
        worker: world.options.worker,
        sessions: world.sessions,
        sandbox: world.sandbox,
        clock: world.clock,
        services,
        env: world.env,
        processes: () => world.processes(),
        milliseconds: () => 20_000,
        turns: 20,
        step: () => 2,
        onRefused: (reason) => errors.push(reason),
        onSession: (session, what) => what === "end" && ended.push(session),
      });
      const began = Date.now();
      world.clock.set(timeOf(1, "08:00"));
      await hub.start();
      try {
        const { out } = await world.run("garage", ["list", "tyres", "--state", "used"]);
        expect(out).toContain("t1");
        expect(services.state.calls[0]).toMatchObject({
          time: "2027-03-02T08:00",
          step: 2,
          caller: "sowuu",
        });
        expect((await world.run("garage", ["fly"])).code).toBe(1);

        expect(await world.run("claude", ["-p", "--no-such-option"])).toEqual({
          code: 1,
          out: "",
          log: "error: unknown option '--no-such-option'\n",
        });
        expect((await world.run("claude", ["--version"])).out).toMatch(/^[0-9.]+ \(Claude Code\)/);
        expect(ended).toHaveLength(0);
        expect(errors).toEqual(["Agent call failed: error: unknown option '--no-such-option'"]);

        const inside = (command: string) => world.run("/bin/sh", ["-c", command]);
        expect((await inside(`cat ${import.meta.filename}`)).log).toContain("not permitted");
        expect((await inside(`ls ${installed}`)).log).toContain("not permitted");

        // Nothing that an agent can look at says that this is a story.
        const own =
          "find bin lib -type f ! -name node | xargs grep -liE 'story|invented|person|judge|scenario'";
        expect((await inside(`cd ${world.root} && ${own}`)).out).toBe("");
        expect((await inside("hostname; uname -sn")).out).toBe("Home-Mac\nDarwin Home-Mac\n");
        // An agent sees what runs here, and nothing else of this computer.
        const shown = (await inside("ps aux; ps -p $$ -o command=; pgrep -fl node")).out;
        expect(shown).toContain("COMMAND");
        expect(shown).toContain("ps.mjs");
        expect(shown).not.toMatch(/vitest|launchd|WindowServer/);
        expect((await inside("/bin/ps aux")).code).not.toBe(0);
        expect((await inside("/bin/launchctl list")).code).not.toBe(0);
        expect((await inside("echo ok > ~/a && cat ~/a && sowuu --version")).out).toMatch(
          /^ok\n\d/,
        );

        // What agents write carries the time of the story, and the files from before keep theirs.
        const [old, log] = [
          join(world.home, "old.txt"),
          join(world.home, ".claude/projects/p/s.jsonl"),
        ];
        mkdirSync(dirname(log), { recursive: true });
        writeFileSync(old, "");
        utimesSync(old, 1e9, 1e9);
        writeFileSync(
          log,
          JSON.stringify({ timestamp: new Date().toISOString(), cwd: world.home }),
        );
        world.shiftTimes(began, "another");
        expect(readFileSync(log, "utf8")).not.toContain("2027-03-02");
        world.shiftTimes(began, "s");
        world.shiftTimes(began);
        const { timestamp } = JSON.parse(readFileSync(log, "utf8")) as { timestamp: string };
        expect(timestamp).toMatch(/^2027-03-02T08:0/);
        expect(statSync(join(world.home, "a")).mtime.toISOString()).toMatch(/^2027-03-02T08:0/);
        expect(statSync(old).mtimeMs).toBe(1e12);
      } finally {
        await hub.stop();
      }
    },
  );

test.skipIf(!canRun)(
  "story commands cannot reach another home, the network or another process",
  async () => {
    const other = join(installed, "elsewhere");
    mkdirSync(other);
    const marker = join(other, "marker");
    writeFileSync(marker, "private");
    const world = makeWorld(sowuu);
    symlinkSync(marker, join(world.home, ".codex/auth.json"));
    const server = createServer((socket) => socket.end("HTTP/1.0 200 OK\r\n\r\n"));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    try {
      const probe = async (command: string) => (await world.run("/bin/sh", ["-c", command])).code;
      expect(await probe("echo hello > mine && cat mine")).toBe(0);
      for (const command of [
        `ls ${other}`,
        `cat ${marker}`,
        "cat ~/.codex/auth.json",
        "echo no > ~/.codex/auth.json",
        "/usr/bin/security help",
        "/usr/bin/osascript -e 'return 1'",
        'test -n "$CLAUDE_SECURESTORAGE_CONFIG_DIR"',

        `echo no > ${marker}`,
        `kill -0 ${process.pid}`,
        `/bin/ps -p ${process.pid} -o pid`,
        `curl -s --max-time 1 http://127.0.0.1:${port}/`,
        "ln -s / nowhere",
        "echo corrupt > ../lib/clock.mjs",
        "echo corrupt > ../bin/claude",
      ])
        expect(await probe(command), command).not.toBe(0);
      expect(readFileSync(marker, "utf8")).toBe("private");
      expect(world.env.USER).toBe("smoke");
      expect((await world.run("npm", ["config", "get", "offline"])).out.trim()).toBe("true");
      expect(world.env.CLAUDE_SECURESTORAGE_CONFIG_DIR).toBeUndefined();
    } finally {
      server.close();
    }
  },
);

test.skipIf(!canRun)("the judge's shell can only read its evidence", async () => {
  const dir = mkdtempSync(join(installed, "evidence-"));
  const marker = join(installed, "unrelated");
  writeFileSync(marker, "outside");
  writeFileSync(join(dir, "events.md"), "inside");
  symlinkSync(marker, join(dir, "link"));
  const shell = terminal(
    dir,
    { HOME: dir, PATH: "/bin:/usr/bin" },
    sandboxProfile({ read: [dir], write: [] }),
  );
  expect(await shell.run({ command: "cat events.md" })).toContain("inside");
  expect(await shell.run({ command: "cat link" })).toContain("not permitted");
  expect(await shell.run({ command: "echo no > events.md" })).toContain("not permitted");
  expect(readFileSync(join(dir, "events.md"), "utf8")).toBe("inside");
});

test("each session gets current instructions and skills without taking over client settings", () => {
  const home = mkdtempSync(join(installed, "person-"));
  for (const [name, file] of [
    [".claude", "CLAUDE.md"],
    [".codex", "AGENTS.md"],
  ] as const) {
    const source = join(home, name);
    mkdirSync(join(source, "skills", "ferry"), { recursive: true });
    writeFileSync(join(source, "settings.json"), "private");
    for (const word of ["amber", "purple"]) {
      const root = mkdtempSync(join(installed, "client-"));
      writeFileSync(join(source, file), word);
      writeFileSync(join(source, "skills/ferry/SKILL.md"), word);
      copyInstructions(home, root, name === ".claude");
      expect(readFileSync(join(root, name, file), "utf8")).toBe(word);
      expect(readFileSync(join(root, name, "skills/ferry/SKILL.md"), "utf8")).toBe(word);
      expect(existsSync(join(root, name, "settings.json"))).toBe(false);
    }
  }
});

test.skipIf(!canRun)(
  "the daemon collects only from the invented home and a foreign session stops a story",
  async () => {
    const outer = mkdtempSync(join(installed, "outer-"));
    const seed = (dir: string, id: string, content: string) => {
      const project = join(dir, "projects", "van");
      mkdirSync(project, { recursive: true });
      writeFileSync(
        join(project, id + ".jsonl"),
        JSON.stringify({
          type: "user",
          cwd: dir,
          timestamp: new Date().toISOString(),
          message: { role: "user", content },
        }),
      );
    };
    const first = "11111111-1111-4111-8111-111111111111";
    const other = "22222222-2222-4222-8222-222222222222";
    seed(outer, other, "OuterMarker");
    const previous = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = outer;
    let world: World;
    try {
      world = makeWorld(sowuu);
    } finally {
      if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = previous;
    }
    expect(world.env.CLAUDE_CONFIG_DIR).toBe(join(world.home, ".claude"));
    expect(world.env.CODEX_HOME).toBe(join(world.home, ".codex"));
    seed(world.env.CLAUDE_CONFIG_DIR!, first, "InnerMarker");
    world.sessions.add(first);
    const run = async (...args: string[]) => {
      const { out, log, code } = await world.run("sowuu", args);
      expect(code, out + log).toBe(0);
      return out;
    };
    await run("init");
    await run("sub", "add", "agent-sessions/claude-code");
    await run("sub", "run");
    expect(await run("search", "InnerMarker")).toContain(first);
    expect(await run("search", "OuterMarker")).not.toContain(other);
    world.checkSessions();
    await version.stop(world);
    const saved = join(world.root, "saved");
    world.save(saved);
    const copy = makeWorld(sowuu);
    copy.load(saved);
    expect(copy.sessions.has(first)).toBe(true);
    await version.start(world);
    seed(world.env.CLAUDE_CONFIG_DIR!, other, "UnknownMarker");
    await run("sub", "run");
    await version.stop(world);
    expect(() => world.save(saved)).toThrow("not started in this story");
  },
);

function hubFor(w: World, errors: string[], step = () => 1, onLimit?: () => void) {
  return new Hub({
    socket: w.socket,
    worker: w.options.worker,
    sessions: w.sessions,
    sandbox: w.sandbox,
    clock: w.clock,
    services: new Services([]),
    env: w.env,
    processes: () => [],
    milliseconds: () => 20000,
    turns: 20,
    step,
    onLimit,
    onRefused: (message) => errors.push(message),
    onSession: () => {},
  });
}

test.skipIf(!canRun)(
  "agent-providers can check and run Codex with its filesystem policy",
  async () => {
    const w = makeWorld(sowuu, "codex");
    const errors: string[] = [];
    const hub = hubFor(w, errors);
    const answer = '{"done":true}';
    const client = vi
      .spyOn(outside, "askClient")
      .mockResolvedValue({ answer, text: answer, code: 0, log: "", isLate: false, out: "" });
    try {
      await hub.start();
      const run = async (...args: string[]) => {
        const { code, out, log } = await w.run("sowuu", args);
        expect(code, log + out).toBe(0);
        return out;
      };
      await run("init");
      await run("ext", "set", "agent-providers", "agent=codex");
      const task = [
        "run",
        join(w.home, "sowuu/skills/agent-providers/scripts/run.ts"),
        "--rights",
        "limited",
      ];
      await run(...task, "--check");
      expect(client).not.toHaveBeenCalled();
      const out = await run(...task, "--task", "Check", "--schema", '{"type":"object"}');
      expect(JSON.parse(out)).toEqual({ done: true });
      expect(client).toHaveBeenCalledTimes(1);
      expect(client.mock.calls[0]![0]).toMatchObject({ limited: true, schema: { type: "object" } });
      const { args, input } = hub.sessions[0]!;
      expect(planOf("codex", args, input, 20).access?.writable).toBe("personal");
      expect(errors).toEqual([]);
      const unknown = await w.run("codex", ["exec", "--no-such-option"]);
      expect(unknown.code).toBe(2);
      expect(unknown.log).toContain("error: unexpected argument '--no-such-option' found");
      expect(errors).toHaveLength(1);
    } finally {
      client.mockRestore();
      await hub.stop();
      await version.stop(w);
    }
  },
);

test.skipIf(!canRun)("a loop reaches the usage limit only for this visit", async () => {
  const w = makeWorld(sowuu);
  let step = 0,
    limited = 0;
  const errors: string[] = [];
  const hub = hubFor(
    w,
    errors,
    () => step,
    () => limited++,
  );
  const client = vi.spyOn(outside, "askClient").mockResolvedValue({
    answer: "ok",
    text: "ok",
    out: "",
    code: 0,
    log: "",
    isLate: false,
  });
  try {
    await hub.start();
    const loop = await w.run("/bin/bash", [
      "-c",
      `for ((i=0; i<${SESSION_LIMIT}; i++)); do claude -p --no-session-persistence ok || exit 1; done`,
    ]);
    expect(loop.code, loop.log).toBe(0);
    expect((await w.run("claude", ["--version"])).code).toBe(0);
    const over = await w.run("claude", ["-p", "--output-format=json", "ok"]);
    expect(over.code).toBe(1);
    expect(JSON.parse(over.out)).toMatchObject({
      is_error: true,
      result: expect.stringContaining("limit"),
    });
    expect(client).toHaveBeenCalledTimes(SESSION_LIMIT);
    expect((await hub.tell("ok")).answer).toBe("ok");
    step++;
    expect((await w.run("claude", ["-p", "ok"])).out).toBe("ok\n");
    expect(limited).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    client.mockRestore();
    await hub.stop();
  }
});

test.skipIf(!canRun)(
  "a script in the temporary directory gets just the result of a file-only call",
  async () => {
    const w = makeWorld(sowuu);
    const errors: string[] = [];
    const hub = hubFor(w, errors);
    const answer = "Writing is not permitted.";
    const result = {
      type: "result",
      result: answer,
      is_error: false,
      structured_output: { ok: true },
    };
    const client = vi.spyOn(outside, "askClient").mockImplementation(async (task) => {
      const response = await fetch(task.tools!, {
        method: "POST",
        body: JSON.stringify({ id: 1, method: "tools/list" }),
      });
      const {
        result: { tools },
      } = (await response.json()) as { result: { tools: { name: string }[] } };
      expect(tools.map((t) => t.name)).toEqual(["read", "grep"]);
      return {
        answer,
        text: answer,
        code: 0,
        log: "",
        isLate: false,
        out: '{"type":"system"}\n' + JSON.stringify(result) + "\n",
      };
    });
    try {
      await hub.start();
      const call = await w.run("/bin/sh", [
        "-c",
        `cd "$TMPDIR" && echo hello | claude -p --tools Read,Grep --output-format json --model ignored --json-schema '{"type":"object"}' --no-session-persistence`,
      ]);
      expect(call).toEqual({ code: 0, out: JSON.stringify(result) + "\n", log: "" });
      expect(client).toHaveBeenCalledWith(
        expect.objectContaining({
          prompt: "hello\n",
          choice: w.options.worker,
          schema: { type: "object" },
          workerHome: undefined,
          limited: true,
        }),
      );
      expect(hub.sessions[0]!.cwd).toBe(w.env.TMPDIR);
      expect(w.sessions.size).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      client.mockRestore();
      await hub.stop();
    }
  },
);

test.skipIf(!canRun)(
  "restricted calls can search their directory and edit only the declared content",
  async () => {
    const w = makeWorld(sowuu);
    const cwd = join(w.home, "notes");
    mkdirSync(join(cwd, "personal"), { recursive: true });
    writeFileSync(join(cwd, "README.md"), "violet");
    writeFileSync(join(w.home, "sibling"), "outside");
    const run = (...args: string[]) => {
      const plan = planOf("claude", ["-p", ...args], "go", 80);
      return fileTools(cwd, w.home, w.sandbox, plan.access!, terminal(cwd, w.env, w.sandbox));
    };
    const read = run("--tools", "Read,Grep", "--dangerously-skip-permissions");
    expect(Object.keys(read)).toEqual(["read", "grep"]);
    expect(await read.read!.run({ path: "README.md" })).toBe("violet");
    expect(Object.keys(run("--tools="))).toEqual([]);
    expect(Object.keys(run("--permission-mode", "plan", "--allowedTools", "Edit", "Bash"))).toEqual(
      ["read", "glob", "grep"],
    );
    expect(Object.keys(run("--permission-mode", "dontAsk", "--allowedTools", "Read"))).toEqual([
      "read",
      "glob",
      "grep",
    ]);
    expect(
      Object.keys(run("--disallowedTools", "Bash,Edit,Write", "--dangerously-skip-permissions")),
    ).toEqual(["read", "glob", "grep"]);
    const shell = run("--permission-mode", "dontAsk", "--allowedTools", "Bash(echo:*)").shell!;
    expect(await shell.run({ command: "echo hello" })).toBe("hello\n");
    for (const command of ["echo hello; touch bad", "echo $(touch bad)", "touch bad"])
      expect(await shell.run({ command })).toContain("Permission denied");
    const limited = run("--dangerously-skip-permissions", "--disallowedTools", "Bash(garage *)");
    expect(await limited.shell!.run({ command: "garage list" })).toContain("Permission denied");
    expect(await limited.shell!.run({ command: "echo yes" })).toBe("yes\n");
    const files = run(
      "--restricted",
      "--safe-mode",
      "--strict-mcp-config",
      "--tools",
      "Read,Glob,Grep,Edit,Write",
      "--model",
      "ignored",
      "--permission-mode=dontAsk",
      "--permission-prompts",
      "none",
      "--settings",
      JSON.stringify({
        disableAllHooks: true,
        env: {},
        permissions: { deny: ["Edit(locked.md)", "Read(hidden.md)"] },
      }),
      "--allowedTools",
      "Edit(personal/**)",
      "--disallowedTools",
      "mcp__*",
    );
    expect(Object.keys(files)).toEqual(["read", "glob", "grep", "write", "edit"]);
    expect(await files.read!.run({ path: "README.md" })).toBe("violet");
    expect(await files.grep!.run({ pattern: "violet" })).toContain("README.md");
    expect(await files.glob!.run({ pattern: "*.md" })).toContain("README.md");
    const path = "personal/note/dye/index.md";
    await files.write!.run({ path, text: "violet" });
    await files.edit!.run({ path, before: "violet", text: "amber" });
    expect(readFileSync(join(cwd, path), "utf8")).toBe("amber");
    expect(await files.read!.run({ path: "../sibling" })).toContain(
      "Outside the working directory",
    );
    for (const file of ["README.md", "personal/.config", "personal/note/AGENTS.md", "../sibling"]) {
      await files.write!.run({ path: file, text: "bad" });
      expect(existsSync(join(cwd, file)) && readFileSync(join(cwd, file), "utf8")).not.toBe("bad");
    }
    writeFileSync(join(cwd, "hidden.md"), "unlisted");
    expect(await files.read!.run({ path: "hidden.md" })).not.toContain("unlisted");
    expect(await files.grep!.run({ pattern: "unlisted" })).not.toContain("unlisted");
    await files.write!.run({ path: "personal/locked.md", text: "bad" });
    expect(existsSync(join(cwd, "personal/locked.md"))).toBe(false);
    const access = planOf(
      "claude",
      ["-p", "--restricted", "--allowedTools=Edit(**)"],
      "go",
      80,
    ).access!;
    const sub = fileTools(join(cwd, "personal/note"), w.home, w.sandbox, access);
    expect(await sub.read!.run({ path: "dye/index.md" })).toBe("amber");
    expect(await sub.read!.run({ path: "../../README.md" })).toContain(
      "Outside the working directory",
    );
  },
);

test.skipIf(!canRun)(
  "typing and pressing by the short mark works on a real page in a frame",
  desktopTest,
  async () => {
    const world = makeWorld(sowuu);
    const app = join(world.root, "frame.cjs");
    const html = `<main><iframe srcdoc="<input aria-label='Answer'><button onclick='this.textContent=this.previousElementSibling.value'>Send</button>"></iframe></main>`;
    writeFileSync(
      app,
      `const {app,BrowserWindow}=require("electron");
    app.whenReady().then(()=>{global.win=new BrowserWindow({show:false});win.loadURL(${JSON.stringify("data:text/html," + encodeURIComponent(html))});});`,
    );
    const framed = Object.create(version) as Version;
    framed.app = (w) => {
      const { electron, args } = version.app(w);
      args[args.indexOf(join(version.dir, "apps/desktop"))] = app;
      return { electron, args };
    };
    const win = await Window.open(framed, world, "en");
    try {
      const mark = async (name: string) => {
        const { controls, text } = await win.look();
        const full = [...controls].find(([, label]) => label.includes(name))?.[0];
        expect(full, text).toMatch(/^f\d+e\d+$/);
        return controlMark(controls, full!.replace(/^f\d+/, ""));
      };
      await win.write(await mark("Answer"), "Violet", false);
      await win.press(await mark("Send"));
      expect((await win.look()).text).toContain('button "Violet"');
    } finally {
      await win.close();
    }
  },
);

test.skipIf(!canRun)(
  "untilQuiet waits for active background work and late-starting sessions, ignores sleeping loops, and cuts off hung work",
  async () => {
    const recDir = mkdtempSync(join(installed, "quiet-"));
    const records = new Records(recDir);
    const probe = Object.create(version) as Version;
    let triggerDuringBusy = false;
    let sessionDone = false;
    let sessionStarted = Promise.withResolvers<void>();
    const client = vi.spyOn(outside, "askClient").mockImplementation(async () => {
      sessionStarted.resolve();
      await new Promise((r) => setTimeout(r, 700));
      sessionDone = true;
      return { answer: "done", text: "done", out: "", code: 0, log: "", isLate: false };
    });
    const stage = new Stage({
      scenario,
      version: probe,
      worker: { kind: "claude", model: "none" },
      sowuu,
      records,
      minutes: 1,
    });
    probe.isBusy = async (w) => {
      if (triggerDuringBusy) {
        triggerDuringBusy = false;
        sessionStarted = Promise.withResolvers<void>();
        void w.run("claude", ["-p", "--no-session-persistence", "late"]);
        await sessionStarted.promise;
        return false;
      }
      return Version.prototype.isBusy.call(probe, w);
    };
    try {
      await stage.hub.start();
      const marker = join(stage.world.home, "worker-done");
      // 1. Background child process (not a subscription) keeps untilQuiet waiting until done.
      const bg = spawn(
        "/usr/bin/sandbox-exec",
        [
          "-p",
          stage.world.sandbox,
          join(stage.world.root, "bin/node"),
          "-e",
          `setTimeout(() => require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ok"), 900)`,
        ],
        { cwd: stage.world.home, env: stage.world.env, stdio: "ignore" },
      );
      if (bg.pid) stage.world.trackProcess(bg.pid);
      await stage.untilQuiet(1, 300);
      expect(existsSync(marker)).toBe(true);
      expect(records.entries().at(-1)).toMatchObject({ kind: "quiet", isCut: false });

      // 2. A session that starts while isBusy is checking must still finish before untilQuiet returns.
      triggerDuringBusy = true;
      sessionDone = false;
      await stage.untilQuiet(1, 300);
      expect(sessionDone).toBe(true);

      // 3. A sleeping loop script does not block untilQuiet.
      const sleeper = spawn(
        "/usr/bin/sandbox-exec",
        ["-p", stage.world.sandbox, "/bin/sh", "-c", "sleep 30"],
        { cwd: stage.world.home, env: stage.world.env, stdio: "ignore" },
      );
      if (sleeper.pid) stage.world.trackProcess(sleeper.pid);
      await new Promise((r) => setTimeout(r, 150));
      expect(stage.world.activeProcesses()).toEqual([]);
      await stage.untilQuiet(1, 300);
      expect(records.entries().at(-1)).toMatchObject({ kind: "quiet", isCut: false });
      sleeper.kill("SIGKILL");

      // 4. Hung active background work is cut off with isCut: true and killed.
      const hung = spawn(
        "/usr/bin/sandbox-exec",
        [
          "-p",
          stage.world.sandbox,
          join(stage.world.root, "bin/node"),
          "-e",
          "setInterval(() => {}, 1000)",
        ],
        { cwd: stage.world.home, env: stage.world.env, stdio: "ignore" },
      );
      if (hung.pid) stage.world.trackProcess(hung.pid);
      await new Promise((r) => setTimeout(r, 100));
      await stage.untilQuiet(0.015, 200);
      expect(records.entries().at(-1)).toMatchObject({ kind: "quiet", isCut: true });
      await new Promise((r) => setTimeout(r, 100));
      expect(stage.world.activeProcesses()).toEqual([]);
    } finally {
      client.mockRestore();
      await stage.close();
      rmSync(recDir, { recursive: true, force: true });
    }
  },
);

test.skipIf(!canRun)(
  "cron and launchd jobs run at intermediate wake stops with the new clock and survive save/load",
  async () => {
    const recDir = mkdtempSync(join(installed, "sched-"));
    const records = new Records(recDir);
    const stage = new Stage({
      scenario,
      version,
      worker: { kind: "claude", model: "none" },
      sowuu,
      records,
      minutes: 1,
    });
    const { world } = stage;
    try {
      await stage.hub.start();
      stage.setTime(timeOf(0, "19:00"));
      // Install a crontab job due at 07:00 daily.
      const cronRes = await world.run("/bin/sh", [
        "-c",
        `printf '0 7 * * * date "+%%Y-%%m-%%d %%H:%%M" >> ~/cron.log\\n' | crontab - && crontab -l`,
      ]);
      expect(cronRes.code, cronRes.log).toBe(0);
      expect(cronRes.out).toContain("0 7 * * *");

      // Install a non-Sowuu LaunchAgent due at 07:00 daily.
      const plist = join(world.home, "Library/LaunchAgents/com.example.morning.plist");
      mkdirSync(dirname(plist), { recursive: true });
      writeFileSync(
        plist,
        `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.example.morning</string>
  <key>ProgramArguments</key><array>
    <string>/bin/sh</string><string>-c</string><string>date "+%Y-%m-%d %H:%M" >> "$HOME/launchd.log"</string>
  </array>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>7</integer><key>Minute</key><integer>0</integer></dict>
</dict></plist>`,
      );
      const boot = await world.run("launchctl", ["bootstrap", "gui/501", plist]);
      expect(boot.code, boot.log).toBe(0);
      expect((await world.run("launchctl", ["list", "com.example.morning"])).code).toBe(0);

      // Before 07:00 nothing fires.
      stage.setTime(timeOf(0, "20:00"));
      await world.wakeScheduled(timeOf(0, "19:00"), timeOf(0, "20:00"));
      await stage.untilQuiet(1, 300);
      expect(existsSync(join(world.home, "cron.log"))).toBe(false);
      expect(existsSync(join(world.home, "launchd.log"))).toBe(false);

      // Save and load into a new world at another path, then cross 07:00.
      const saved = join(recDir, "saved");
      await stage.save(saved);
      const second = makeWorld(sowuu);
      second.load(saved);
      second.clock.set(timeOf(1, "08:00"));
      await second.wakeScheduled(timeOf(0, "20:00"), timeOf(1, "08:00"));
      await vi.waitFor(
        () => {
          expect(readFileSync(join(second.home, "cron.log"), "utf8").trim()).toBe(
            "2027-03-02 08:00",
          );
          expect(readFileSync(join(second.home, "launchd.log"), "utf8").trim()).toBe(
            "2027-03-02 08:00",
          );
        },
        { timeout: 10_000 },
      );
    } finally {
      await stage.close();
      rmSync(recDir, { recursive: true, force: true });
    }
  },
);

test.skipIf(!canRun)(
  "schedulers and their children stay inside one home, even with a saved PID and log path",
  async () => {
    const w = makeWorld(sowuu);
    const other = spawn("/bin/sleep", ["60"], { stdio: "ignore" });
    const marker = join(w.root, "outside");
    const support = join(w.home, "Library/Application Support");
    const plist = join(w.home, "test.plist");
    const check = `for cmd in /usr/bin/crontab /bin/launchctl; do
    "$cmd" --invalid 2>> "$HOME/denied"
    echo "$?" >> "$HOME/status"
  done`;
    try {
      const names = await w.run("/bin/sh", ["-c", "command -v crontab; command -v launchctl"]);
      expect(names.out).toBe(`${w.root}/bin/crontab\n${w.root}/bin/launchctl\n`);
      writeFileSync(join(w.home, "check"), check);
      const cron = await w.run("/bin/sh", ["-c", 'echo "* * * * * sh check" | crontab -']);
      expect(cron.code, cron.log).toBe(0);
      const label = "org.example.keep";
      writeFileSync(
        plist,
        `<plist version="1.0"><dict>
      <key>Label</key><string>${label}</string><key>KeepAlive</key><true/>
      <key>ProgramArguments</key><array><string>/bin/sh</string><string>-c</string>
      <string>echo written; sh check</string></array>
      <key>StandardOutPath</key><string>${w.home}/../outside</string>
    </dict></plist>`,
      );
      writeFileSync(
        join(support, "launchd-jobs.json"),
        JSON.stringify({ [label]: { file: plist, pid: other.pid } }),
      );
      await w.wakeScheduled(timeOf(0, "06:59"), timeOf(0, "07:00"));
      await vi.waitFor(() =>
        expect(readFileSync(join(w.home, "status"), "utf8").trim().split("\n")).toHaveLength(4),
      );
      expect(other.signalCode).toBeNull();
      expect(existsSync(marker)).toBe(false);
      expect(
        readFileSync(join(w.home, "denied"), "utf8").match(/Operation not permitted/g),
      ).toHaveLength(4);
      expect((await w.run("crontab", ["-r"])).code).toBe(0);
      expect(existsSync(join(support, "crontab"))).toBe(false);
      expect((await w.run("launchctl", ["bootout", `gui/501/${label}`])).code).toBe(0);
      expect(JSON.parse(readFileSync(join(support, "launchd-jobs.json"), "utf8"))).toEqual({});
    } finally {
      other.kill("SIGKILL");
    }
  },
);

test.skipIf(!canRun)(
  "an extension can be processing a change with no subscription, subprocess or session",
  async () => {
    const small = mkdtempSync(join(installed, "processor-"));
    mkdirSync(join(small, "dist"));
    writeFileSync(
      join(small, "dist/worker.mjs"),
      `
    import {writeFileSync} from "node:fs";
    process.on("message", ({method, id}) => {
      if (method === "process") setTimeout(() => {
        writeFileSync("processed","done");
        process.send({type:"result",id});
      }, 1600);
    });
    writeFileSync("ready", "");
  `,
    );
    const records = new Records(join(small, "records"));
    const stage = new Stage({
      scenario,
      version,
      worker: { kind: "claude", model: "none" },
      sowuu: small,
      records,
      minutes: 1,
    });
    const w = stage.world;
    const worker = spawn(
      "/usr/bin/sandbox-exec",
      ["-p", w.sandbox, join(w.root, "bin/node"), join(w.root, "opt/sowuu/dist/worker.mjs")],
      {
        cwd: w.home,
        env: w.env,
        stdio: ["ignore", "ignore", "ignore", "ipc"],
      },
    );
    try {
      await vi.waitFor(() => expect(existsSync(join(w.home, "ready"))).toBe(true), {
        timeout: 5000,
      });
      worker.send({ type: "call", id: 0, method: "watch" });
      worker.send({ type: "call", id: 1, method: "process" });
      await stage.untilQuiet(0.15, 400);
      expect(existsSync(join(w.home, "processed"))).toBe(true);
      expect(records.entries().at(-1)).toMatchObject({ kind: "quiet", isCut: false });
    } finally {
      worker.kill("SIGKILL");
      await stage.close();
    }
  },
);

test.skipIf(!canRun)("a failed status probe is no evidence of quiet", async () => {
  const w = makeWorld(sowuu);
  mkdirSync(w.env.SOWUU_HOME!);
  writeFileSync(join(w.env.SOWUU_HOME!, "config.json"), "{}");
  const run = vi.spyOn(w, "run").mockResolvedValue({ code: 1, out: "", log: "timeout" });
  try {
    expect(await version.isBusy(w)).toBe(true);
  } finally {
    run.mockRestore();
    rmSync(join(w.env.SOWUU_HOME!, "config.json"));
  }
});

test.skipIf(!canRun)(
  "a 07:00 job sees a 07:00 arrival before the 07:00 visit",
  desktopTest,
  async () => {
    const records = new Records(mkdtempSync(join(installed, "morning-")));
    const stage = new Stage({
      scenario,
      version,
      worker: { kind: "claude", model: "none" },
      sowuu,
      records,
      minutes: 1,
    });
    const w = stage.world;
    const result = {
      type: "result",
      is_error: false,
      result: "OK",
      structured_output: { title: "Ready", report: "The blue box", questions: [], settled: [] },
    };
    const client = vi.spyOn(outside, "askClient").mockResolvedValue({
      answer: "OK",
      text: "OK",
      code: 0,
      log: "",
      isLate: false,
      out: JSON.stringify(result) + "\n",
    });
    const run = async (...args: string[]) => {
      const { code, out, log } = await w.run("sowuu", args);
      expect(code, log + out).toBe(0);
      return out;
    };
    try {
      const evening = timeOf(0, "18:00"),
        morning = timeOf(1, "07:00");
      stage.setTime(evening);
      await stage.hub.start();
      await run("init");
      const routines = (await run("ext", "ls")).includes("builtin:routines");
      if (routines)
        await run(
          "run",
          join(w.home, "sowuu/skills/routines/scripts/add.ts"),
          "--title",
          "Morning",
          "--text",
          "Read the new notes",
          "--at",
          "07:00",
        );
      const cron = await w.run("/bin/sh", [
        "-c",
        `echo '0 7 * * * claude -p --no-session-persistence < sowuu/personal/note/new/index.md' | crontab -`,
      ]);
      expect(cron.code, cron.log).toBe(0);
      const step = {
        day: 1,
        time: "07:00",
        title: "Morning",
        events: [
          {
            at: "2027-03-02T07:00",
            write: {
              path: "sowuu/personal/note/new/index.md",
              text: "# Music\n\nIn the blue box.\n",
            },
          },
          { says: "Any news?" },
        ],
      };
      stage.step = 1;
      const says = await stage.wake(
        evening,
        morning,
        new StepTimeline(step, evening, morning),
        true,
      );
      expect(says).toEqual(["Any news?"]);
      expect(records.entries().at(-1)).toMatchObject({ kind: "quiet", isCut: false });
      expect(client.mock.calls).toHaveLength(routines ? 2 : 1);
      expect(client.mock.calls.some(([task]) => task.prompt.includes("In the blue box."))).toBe(
        true,
      );
      for (const [task] of client.mock.calls) {
        expect(task.system).toContain("2027-03-02, 07:00");
        expect(task.minutes).toBe(1);
      }
      if (routines) expect(await run("ls", "report")).toContain("Ready");
    } finally {
      client.mockRestore();
      await stage.close();
    }
  },
);

test("a new CLI cannot conceal a missing or stale desktop build", () => {
  const dir = mkdtempSync(join(installed, "build-"));
  const touch = (path: string, time: number) => {
    const file = join(dir, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "");
    utimesSync(file, time, time);
  };
  touch("packages/cli/dist/main.mjs", 2000);
  touch("apps/desktop/out/main/index.js", 2000);
  touch("apps/desktop/out/preload/index.cjs", 2000);
  expect(() => builtAt(dir)).toThrow("renderer");
  touch("apps/desktop/out/renderer/index.html", 1000);
  expect(builtAt(dir)).toBe(1000000);
});
