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
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, expect, test } from "vite-plus/test";
import { timeOf } from "../src/dates.ts";
import { Hub, planOf } from "../src/hub.ts";
import type { Session } from "../src/hub.ts";
import { loadScenario } from "../src/scenario.ts";
import { Services } from "../src/services.ts";
import { Version } from "../src/version.ts";
import { Window } from "../src/window.ts";
import { relocate, World } from "../src/world.ts";

/** With the real programs of Sowuu, but without a model. Worlds need the sandbox of macOS, and Claude Code. */
const canRun =
  process.platform === "darwin" &&
  process.env.PATH!.split(delimiter).some((dir) => existsSync(join(dir, "claude")));
const scenario = loadScenario(join(import.meta.dirname, "../people/_smoke"));
const worlds: World[] = [];
const makeWorld = (sowuu: string) => {
  const world = new World({
    person: scenario.name,
    services: ["mail", "garage"],
    worker: { kind: "claude", model: "none" },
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

test("an agent is told the date of the story, and its caller gets the answer it asked for", () => {
  const plan = planOf(
    "claude",
    ["-p", "--output-format=json", "--append-system-prompt", "x", "hi"],
    "NOW",
    80,
  );
  expect(plan.reply).toBe("json");
  expect(plan.args.slice(0, 2)).toEqual(["--output-format", "stream-json"]);
  expect(plan.args[plan.args.indexOf("--append-system-prompt") + 1]).toBe("x\n\nNOW");
  expect(plan.args.at(-1)).toBe("hi");
  expect(plan.args[plan.args.indexOf("--max-turns") + 1]).toBe("80");
  expect(planOf("claude", ["--version"], "NOW", 80)).toMatchObject({ isSession: false });
  expect(planOf("codex", ["exec", "-"], "NOW", 80).args).toEqual([
    "exec",
    "-c",
    'developer_instructions="NOW"',
    "-",
  ]);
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
    async () => {
      const first = makeWorld(sowuu);
      first.fill(scenario);
      first.clock.set(timeOf(-1, "19:00"));
      const run = async (world: World, ...args: string[]) => {
        const { code, out, log } = await world.run("sowuu", args);
        expect(log + out, args.join(" ")).not.toMatch(/Error/);
        expect(code, log).toBe(0);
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
      first.save(saved);
      // Not even the link to the login gets into what is kept.
      expect(
        lstatSync(join(saved, "Library/Keychains"), { throwIfNoEntry: false }),
      ).toBeUndefined();

      const second = makeWorld(sowuu);
      const file = join(saved, ".claude/.claude.json");
      writeFileSync(file, '{"oauthAccount":{"emailAddress":"real@example.com"},"other":1}');
      second.load(saved);
      // Otherwise Claude Code asks for the account of whoever runs this, and tells its address to agents.
      const known = JSON.parse(readFileSync(join(second.home, ".claude/.claude.json"), "utf8")) as {
        oauthAccount: { emailAddress: string; profileFetchedAt: number };
        other: number;
      };
      expect(known).toMatchObject({ oauthAccount: { emailAddress: "" }, other: 1 });
      expect(Date.now() - known.oauthAccount.profileFetchedAt).toBeLessThan(60_000);
      second.clock.set(timeOf(3, "16:00"));
      await version.wake(second);
      expect(await version.isBusy(second)).toBe(false);
      const status = await run(second, "status");
      expect(status).toContain("Home-Mac");
      const inside = ["-f", second.sandbox, join(second.root, "bin/sowuu"), "status"];
      expect((await second.run("/usr/bin/sandbox-exec", inside)).out).toBe(status);
      // The extensions that come with it compile, as on any computer.
      expect(await run(second, "ext", "ls")).not.toContain("failed");
      const text = await run(second, "read", "sowuu://personal/note/where");
      expect(text).toContain(`${second.home}/Notes/now.txt`);
      expect(await run(second, "search", "open", "things")).toContain(second.home);
      // Neither did the move count as an edit, nor is anything damaged.
      expect(
        (await run(second, "history", "sowuu://personal/note/where")).trim().split("\n"),
      ).toHaveLength(1);
      expect(await run(second, "status")).not.toMatch(/Problem|Conflict|PAUSED|moved aside/);
      expect(readFileSync(join(second.home, "sowuu/personal/note/LIST.md"), "utf8")).toContain(
        "2027-02-28",
      );

      const window = await Window.open(version, second, "en");
      try {
        const { text: view } = await window.look();
        expect(view).toMatch(/# 1 piece/);
        const [, mark] = /\[(\w+)\] button "Where things are/.exec(view)!;
        await window.press(mark!);
        expect((await window.look()).reading.join("\n")).toContain("The open things are in");
        const isAtEnd = async () => (await window.look()).text.includes("The end.");
        expect(await isAtEnd()).toBe(false);
        for (let n = 0; n < 9 && !(await isAtEnd()); n++) await window.scroll(true);
        expect(await isAtEnd()).toBe(true);
      } finally {
        await window.close();
      }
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
      const hub = new Hub({
        socket: world.socket,
        sandbox: world.sandbox,
        clock: world.clock,
        services,
        env: world.env,
        processes: () => world.processes(),
        milliseconds: () => 20_000,
        turns: 20,
        step: () => 2,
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

        // Claude Code refuses an unknown option before it does anything, which is enough to see who started it.
        await world.run("claude", ["-p", "--no-such-option"]);
        for (let n = 0; n < 50 && ended.length === 0; n++) await sleep(100);
        expect(ended[0]).toMatchObject({ id: "a1", startedBy: "sowuu", step: 2 });
        expect(ended[0]!.log).toContain("no-such-option");

        const inside = (command: string) =>
          world.run("/usr/bin/sandbox-exec", ["-f", world.sandbox, "/bin/sh", "-c", command]);
        const home = realpathSync(process.env.HOME!);
        expect((await inside(`ls ${home}`)).log).toContain("not permitted");
        expect((await inside(`cat ${import.meta.filename}`)).log).toContain("not permitted");
        expect((await inside(`ls ${installed}`)).log).toContain("not permitted");
        expect((await inside("echo no > /private/tmp/no")).code).not.toBe(0);
        // Nothing that an agent can look at says that this is a story.
        const own = "find bin lib -type f | xargs grep -liE 'story|invented|person|judge|scenario'";
        expect((await inside(`cd ${world.root} && ${own}`)).out).toBe("");
        expect((await inside("hostname; uname -sn")).out).toBe("Home-Mac\nDarwin Home-Mac\n");
        // Here Claude Code would keep the account of whoever runs this, and tell the next agents.
        expect((await inside("echo 1 > ~/.claude/.claude.json")).code).not.toBe(0);
        // An agent sees what runs here, and nothing else of this computer.
        const shown = (await inside("ps aux; ps -p $$ -o command=; pgrep -fl node")).out;
        expect(shown).toContain("COMMAND");
        expect(shown).toContain("/bin/sh -c ps aux");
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
