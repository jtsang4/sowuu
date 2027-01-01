import * as fs from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { expect, onTestFinished, test } from "vite-plus/test";
import { Core } from "../src/core.ts";
import { createConfig } from "../src/config.ts";
import { events, fixture, ticks } from "./clock.ts";
import { eventually, startCore, startServer, tempDir } from "./helpers.ts";
import { met } from "./mail.ts";

test("a pause stops even the helpers of a source and leaves an action in the same collector alone", async () => {
  const dir = tempDir();
  const helper = `
    process.on("SIGTERM", () => {});
    require("node:fs").writeFileSync(${JSON.stringify(join(dir, "child"))}, String(process.pid));
    setInterval(() => {}, 1000);`;
  const child = `
    process.on("SIGTERM", () => {});
    require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(helper)}]);
    setInterval(() => {}, 1000);`;
  const core = await startCore(
    dir,
    "desk",
    fixture(
      dir,
      `
    ctx.source({ ...source, watch({signal}) {
      signal.addEventListener("abort", () => log("unwatch"));
    }, async changes({signal}) {
      signal.addEventListener("abort", () => log("cancel"));
      const child = spawn(process.execPath, ["-e", ${JSON.stringify(child)}], { detached: process.platform !== "win32" });
      log(String(child.pid));
      await wait();
      return { items: [] };
    } });
    ctx.action("tick", "finish", { title: "Finish", run: async () => {
      log("acting");
      await wait();
      return { set: { done: true } };
    } });
  `,
    ),
  );
  const uri = "sowuu://personal/tick/one";
  core.write({ uri, files: { "index.md": "One" } });
  const { id } = await core.subscribe(ticks);
  const pids = await eventually(() => {
    const ids = [Number(events(dir)[0]), Number(fs.readFileSync(join(dir, "child"), "utf8"))];
    expect(ids.every((pid) => Number.isInteger(pid) && pid > 1)).toBe(true);
    return ids;
  });
  const finish = () => fs.writeFileSync(join(dir, "finish"), "");
  onTestFinished(() => {
    finish();
    for (const pid of pids) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        /* Already gone. */
      }
    }
  });
  const acting = core.act({ target: uri, action: "finish" });
  await eventually(() => expect(events(dir)).toContain("acting"));
  try {
    expect(await core.pause()).toMatchObject({ device: "desk", stopping: false });
  } finally {
    finish();
    await acting;
  }
  expect(core.read({ uri })?.meta.done).toBe(true);
  expect(events(dir)).toEqual(expect.arrayContaining(["cancel", "unwatch"]));
  for (const pid of pids) await eventually(() => expect(() => process.kill(pid, 0)).toThrow());
  expect(core.listSubscriptions().find((s) => s.id === id)?.state).toMatchObject({
    running: false,
    lastRun: null,
    error: null,
  });
});

test("a source blocked in synchronous code cannot hold up a pause", async () => {
  const dir = tempDir();
  const options = fixture(
    dir,
    `
    ctx.source({ ...source, changes() {
      log(String(process.pid));
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60_000);
      return { items: [] };
    } });
  `,
  );
  const core = await startCore(dir, "desk", options);
  await core.subscribe(ticks);
  const pid = await eventually(() => {
    const id = Number(events(dir)[0]);
    expect(id).toBeGreaterThan(1);
    return id;
  });
  await core.pause();
  expect(() => process.kill(pid, 0)).toThrow();
  expect(core.status().notices).toEqual([]);
});

test("a restart keeps the pause, a manual check works, and missed intervals are due just once", async () => {
  const dir = tempDir();
  const options = fixture(
    dir,
    `
    ctx.source({ ...source, changes({cursor = 0}) {
      log("cursor " + cursor);
      return { items: [], cursor: cursor + 1 };
    } });
    ctx.processor({ id: "count", watches: ["note"], interval: 60, async run({changed, signal}) {
      log("processing " + changed.map(r => r.title).join());
      signal.addEventListener("abort", () => log("stop"));
      await wait();
      return [{ path: "count/notes", title: "Count", body: String(changed.length) }];
    } });
  `,
  );
  const home = join(dir, "home");
  createConfig(home, { name: "desk", root: join(dir, "context") });
  let core = new Core(home, options);
  onTestFinished(() => core.stop());
  await core.start();
  const { id } = await core.subscribe(ticks);
  const uri = "sowuu://personal/note/a";
  const write = (title: string) => core.write({ uri, files: { "index.md": "# " + title } });
  write("First");
  core.processors.kick(0);
  await eventually(() =>
    expect(events(dir)).toEqual(expect.arrayContaining(["processing First", "cursor 0"])),
  );
  await eventually(() => expect(core.listSubscriptions()[0]?.state.lastRun).toBeTruthy());
  const paused = await core.pause();
  expect(events(dir)).toContain("stop");
  await core.stop();
  core = new Core(home, options);
  await core.start();
  await core.extensions.started();
  expect(core.status()).toMatchObject({ paused: null, automaticPause: paused });
  write("Second");
  write("Third");
  expect(await core.history({ uri })).toHaveLength(3);
  core.processors.kick(0);
  core.subscriptions.notify(id);
  await wait(650);
  expect(events(dir)).toHaveLength(3);
  await core.runSubscription({ id });
  expect(events(dir).at(-1)).toBe("cursor 1");
  const { state } = core.listSubscriptions()[0]!;
  core.store.db.setKv(`subscription:${id}`, { ...state, lastRun: Date.now() - 10 * 3600_000 });
  fs.writeFileSync(join(dir, "finish"), "");
  expect(await core.resume()).toBeNull();
  await eventually(() => expect(core.read({ uri: "personal/count/notes" })?.body).toBe("1\n"));
  await wait(350);
  expect(events(dir).slice(4).sort()).toEqual(["cursor 2", "processing Third"]);
  expect(core.status().notices).toEqual([]);
});

test("each device confirms this pause after stopping, even a mirror, and edits still sync", async () => {
  const dir = tempDir();
  const options = fixture(
    dir,
    `
    ctx.source({ ...source, watch({signal}) {
      log("watch");
      signal.addEventListener("abort", () => log("stop"));
    }, changes: () => ({items: []}) });
  `,
  );
  const desk = await startCore(dir, "desk", options);
  const box = await startCore(dir, "box", options);
  await desk.connect(await startServer(dir));
  await box.join({ invite: await desk.invite() });
  await met(desk, box);
  const { id } = await box.subscribe(ticks);
  await eventually(() => expect(events(dir)).toEqual(["watch"]));
  const before = box.changes({ since: "now" });
  const first = await desk.pause();
  expect(first).toMatchObject({ device: "desk", older: [] });
  await eventually(() => expect(desk.status().automaticPause?.pending).toEqual([]));
  expect(events(dir)).toEqual(["watch", "stop"]);
  expect(box.status().automaticPause?.since).toBe(first?.since);
  expect(box.changes({ since: before.mark })).toEqual(before);
  const uri = "sowuu://personal/note/one";
  desk.write({ uri, files: { "index.md": "During the pause" } });
  await eventually(() => expect(box.read({ uri })?.body).toContain("During the pause"));
  expect(box.changes({ since: before.mark }).changes).toMatchObject([{ uri, change: "new" }]);
  box.updateSubscription({ id, enabled: false });
  await box.sync();
  box.configure({ receiveOnly: true });
  box.write({ uri, files: { "index.md": "Only on the box" } });
  await box.resume();
  await eventually(() => expect(desk.status().automaticPause).toBeNull());
  expect(events(dir)).toEqual(["watch", "stop"]);
  box.configure({ policy: { mirror: true } });
  await desk.pause();
  await eventually(() => expect(desk.status().automaticPause?.pending).toEqual([]));
  expect(desk.read({ uri })?.body).toContain("During the pause");
  expect(box.status().automaticPause?.device).toBe("desk");
  const paused = box.changes({ since: "now" });
  await desk.resume();
  await eventually(() => expect(box.status().automaticPause).toBeNull());
  expect(box.changes({ since: paused.mark })).toEqual(paused);
  expect(box.listSubscriptions()[0]?.enabled).toBe(false);
});

test("a simultaneous resume cannot clear a pause the other device hasn't seen", async () => {
  const dir = tempDir();
  const options = { builtinDir: join(dir, "none") };
  const one = await startCore(dir, "one", options);
  const two = await startCore(dir, "two", options);
  await one.connect(await startServer(dir));
  await two.join({ invite: await one.invite() });
  await met(one, two);
  await one.pause();
  await eventually(() => expect(one.status().automaticPause?.confirmed).toBe(1));
  await Promise.all([two.pause(), one.resume()]);
  await eventually(() => {
    for (const device of [one, two]) {
      expect(device.status().automaticPause).toMatchObject({
        device: "two",
        confirmed: 1,
        sending: false,
      });
    }
  });
  await Promise.all([one.resume(), two.resume()]);
  await Promise.all([one.sync(), two.sync()]);
  for (const device of [one, two]) {
    expect(device.status()).toMatchObject({ automaticPause: null, conflicts: [], notices: [] });
  }
});

test("a device that was off hears the pause before restarting its watches", async () => {
  const dir = tempDir();
  const options = fixture(
    dir,
    `
    ctx.source({ ...source, watch() { log("watch"); }, changes: () => ({ items: [] }) });
  `,
  );
  const desk = await startCore(dir, "desk", options);
  await desk.connect(await startServer(dir));
  const home = join(dir, "box");
  createConfig(home, { root: join(dir, "box-context"), name: "box" });
  let box = new Core(home, options);
  onTestFinished(async () => {
    if (box.store.db.sql.isOpen) await box.stop();
  });
  await box.start();
  await box.join({ invite: await desk.invite() });
  await box.subscribe(ticks);
  await eventually(() => expect(events(dir)).toEqual(["watch"]));
  await box.sync();
  await box.stop();
  await desk.pause();
  await desk.sync();
  box = new Core(home, options);
  await box.start();
  await box.extensions.started();
  await eventually(() => expect(desk.status().automaticPause?.confirmed).toBe(1));
  expect(events(dir)).toEqual(["watch"]);
  await desk.resume();
  await eventually(() => expect(events(dir)).toEqual(["watch", "watch"]));
});

test("what arrives while the program ends starts no watch again", async () => {
  const dir = tempDir();
  const options = fixture(
    dir,
    `
    ctx.source({ ...source, watch() { log("watch"); }, changes: () => ({ items: [] }) });
  `,
  );
  const core = await startCore(dir, "desk", options);
  await core.subscribe(ticks);
  await eventually(() => expect(events(dir)).toEqual(["watch"]));
  await core.subscriptions.stop();
  // Sync ends last and can still deliver a change of a setting, or the end of a pause.
  core.subscriptions.reconcile();
  await core.pause();
  await core.resume();
  await core.extensions.started();
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(events(dir)).toEqual(["watch"]);
});

test("resuming automatic runs never confirms missing files as deletions", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "desk", { builtinDir: join(dir, "none") });
  fs.renameSync(core.store.root, join(dir, "away"));
  await core.scan();
  expect(core.status().paused?.reason).toBe("root-missing");
  await core.pause();
  expect(core.status().automaticPause?.device).toBe("desk");
  await core.resume();
  expect(core.status()).toMatchObject({ paused: { reason: "root-missing" }, automaticPause: null });
});

test("an older device is named separately from devices that have yet to confirm", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "one", { builtinDir: join(dir, "none") });
  await core.connect(await startServer(dir));
  for (const [name, flags] of [
    ["older", ""],
    ["away", "canPause: true"],
    ["gone", "left: true"],
  ] as const) {
    core.store.put(
      `personal/system/device/${name}`,
      {
        "index.md": `---\nname: ${name}\nversion: 0.6.1\nplatform: linux\n${flags}\n---\n`,
      },
      { kind: "system" },
    );
  }
  expect(await core.pause()).toMatchObject({ older: ["older"], pending: ["away"] });
});

test("pause stops a manual startsAgent run, blocks starting while paused, and concurrent manual runs start once", async () => {
  const dir = tempDir();
  const core = await startCore(
    dir,
    "desk",
    fixture(
      dir,
      `
    ctx.source({
      ...source,
      startsAgent: true,
      interval: 3600,
      async changes({ signal }) {
        log("start");
        signal.addEventListener("abort", () => log("aborted"));
        if (existsSync(${JSON.stringify(join(dir, "block"))})) {
          await new Promise((_, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          });
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
        log("done");
        return { items: [] };
      },
    });
  `,
    ),
  );
  const { id } = await core.subscribe(ticks);
  await eventually(() => expect(events(dir)).toContain("done"));
  fs.writeFileSync(join(dir, "events"), "");

  // (c) Two manual runs at once start the agent only once.
  const [first, second] = await Promise.all([
    core.runSubscription({ id }),
    core.runSubscription({ id }),
  ]);
  expect(first.error).toBeNull();
  expect(second.error).toBeNull();
  expect(events(dir)).toEqual(["start", "done"]);

  // (b) Pause all stops an in-flight manual run, refuses a new one while paused, and resume lets it run again.
  fs.writeFileSync(join(dir, "events"), "");
  fs.writeFileSync(join(dir, "block"), "");
  const inFlight = core.runSubscription({ id });
  const stopped = expect(inFlight).rejects.toThrow("Automatic runs are paused");
  await eventually(() => expect(events(dir)).toEqual(["start"]));
  await core.pause();
  await stopped;
  await eventually(() => expect(events(dir)).toContain("aborted"));
  await expect(core.runSubscription({ id })).rejects.toThrow("Automatic runs are paused");
  expect(events(dir).filter((e) => e === "start")).toHaveLength(1);

  fs.rmSync(join(dir, "block"));
  await core.resume();
  await eventually(() => expect(events(dir).filter((e) => e === "done").length).toBeGreaterThan(0));
  const beforeManual = events(dir).filter((e) => e === "start").length;
  await core.runSubscription({ id });
  expect(events(dir).filter((e) => e === "start")).toHaveLength(beforeManual + 1);
});

test("two manual runs arriving during a scheduled run start the source only once more", async () => {
  const dir = tempDir();
  const gate = join(dir, "hold");
  fs.writeFileSync(gate, "");
  const core = await startCore(
    dir,
    "desk",
    fixture(
      dir,
      `
    ctx.source({
      ...source,
      startsAgent: true,
      interval: 3600,
      async changes() {
        log("start");
        while (existsSync(${JSON.stringify(gate)})) {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
        log("done");
        return { items: [] };
      },
    });
  `,
    ),
  );
  const { id } = await core.subscribe(ticks);
  await eventually(() => expect(events(dir)).toEqual(["start"]));

  // Both manual requests arrive while the scheduled run is held open.
  const first = core.runSubscription({ id });
  const second = core.runSubscription({ id });
  // Give both requests a turn to enter run() and wait on the scheduled run.
  await new Promise((resolve) => setTimeout(resolve, 50));
  fs.rmSync(gate);
  const [a, b] = await Promise.all([first, second]);
  expect(a.error).toBeNull();
  expect(b.error).toBeNull();
  // One scheduled run plus one shared manual run, never two manual runs.
  expect(events(dir).filter((e) => e === "start")).toHaveLength(2);
});
