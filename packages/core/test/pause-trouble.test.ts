import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vite-plus/test";
import { createConfig } from "../src/config.ts";
import { Core } from "../src/core.ts";
import { events, fixture, ticks } from "./clock.ts";
import { eventually, files, startCore, startServer, tempDir } from "./helpers.ts";
import { met } from "./mail.ts";

const none = (dir: string) => ({ builtinDir: join(dir, "none") });
const isAlive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

/** Starts a helper in a group of its own, and then never answers again. */
const blocked = (helper: string) => `
  ctx.source({ ...source, changes() {
    const child = spawn(process.execPath, ["-e", ${JSON.stringify(helper)}], { detached: true, stdio: "ignore" });
    log(process.pid + "\\n" + child.pid);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60_000);
    return { items: [] };
  } });`;
const pidsOf = (dir: string) =>
  eventually(() => {
    const pids = events(dir).map(Number);
    expect(pids).toHaveLength(2);
    return pids;
  });

test("a helper that has already ended does not get in the way of a pause", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "desk", fixture(dir, blocked("0")));
  await core.subscribe(ticks);
  await pidsOf(dir);
  // Long enough for it to end. The blocked source never notices that.
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(await core.pause()).toMatchObject({ stopping: false });
});

test.skipIf(process.platform === "win32")(
  "a pause ends what a crashed daemon left running",
  async () => {
    const dir = tempDir();
    const options = fixture(dir, blocked("setInterval(() => {}, 1000)"));
    const home = join(dir, "desk");
    createConfig(home, { root: join(dir, "context"), name: "desk" });
    const script = join(dir, "daemon.ts");
    fs.writeFileSync(
      script,
      `import { Core } from ${JSON.stringify(join(import.meta.dirname, "../src/core.ts"))};
      const core = new Core(${JSON.stringify(home)}, ${JSON.stringify(options)});
      await core.start();
      await core.extensions.reconcile();
      await core.subscribe(${JSON.stringify(ticks)});`,
    );
    const daemon = spawn(process.execPath, [script], { stdio: "ignore" });
    onTestFinished(() => void daemon.kill("SIGKILL"));
    const pids = await pidsOf(dir);
    onTestFinished(() => pids.filter(isAlive).forEach((pid) => process.kill(pid, "SIGKILL")));
    const ended = new Promise((resolve) => daemon.once("exit", resolve));
    daemon.kill("SIGKILL");
    await ended;
    expect(pids.map(isAlive)).toEqual([true, true]);
    const core = new Core(home, options);
    onTestFinished(() => core.stop());
    expect(await core.pause()).toMatchObject({ stopping: false });
    await eventually(() => expect(pids.map(isAlive)).toEqual([false, false]));
  },
);

test("what the user wants back during a pause comes right after it", async () => {
  const dir = tempDir();
  const core = await startCore(
    dir,
    "desk",
    fixture(
      dir,
      `ctx.source({ ...source, changes({ cursor }) {
        log("cursor " + cursor);
        return { items: cursor ? [] : [{ id: "one", version: "1" }], cursor: 1 };
      } });`,
    ),
  );
  await core.subscribe(ticks);
  await eventually(() => expect(core.listSubscriptions()[0]?.state.lastRun).toBeTruthy());
  await core.pause();
  const uri = "sowuu://personal/tick/one";
  core.remove({ uri });
  // As `undelete` does when the content is not on this device any more.
  core.store.letReturn("personal/tick/one", null);
  const { id } = core.listSubscriptions()[0]!;
  await eventually(() => expect(core.store.db.kv(`cursor:${id}`)).toBeUndefined());
  expect(events(dir)).toEqual(["cursor undefined"]);
  await core.resume();
  await eventually(() => expect(events(dir)).toEqual(["cursor undefined", "cursor undefined"]));
});

test("a device that still has an old pause cannot bring it back on another server", async () => {
  const dir = tempDir();
  const one = await startCore(dir, "one", none(dir));
  const two = await startCore(dir, "two", none(dir));
  await one.connect(await startServer(dir));
  await two.join({ invite: await one.invite() });
  await met(one, two);
  await one.pause();
  await eventually(() => expect(one.status().automaticPause?.confirmed).toBe(1));
  await two.disconnect();
  await one.resume();
  expect(two.status().automaticPause).toBeTruthy();
  await one.disconnect();
  await one.connect(await startServer(dir, "second"));
  await one.sync();
  await two.join({ invite: await one.invite() });
  for (const core of [two, one, two]) await core.sync();
  for (const core of [one, two])
    expect(core.status()).toMatchObject({ automaticPause: null, notices: [], conflicts: [] });
});

test("a mirror that was updated is not taken for an older version for ever", async () => {
  const dir = tempDir();
  const desk = await startCore(dir, "desk", none(dir));
  const box = await startCore(dir, "box", none(dir));
  await desk.connect(await startServer(dir));
  await box.join({ invite: await desk.invite() });
  await met(desk, box);
  // The last report that it sent before it became a mirror.
  const report = `personal/system/device/${box.store.device.id}`;
  const content = "---\nname: box\nversion: 0.6.1\nplatform: linux\n---\n";
  box.store.put(report, { "index.md": content }, { kind: "system" });
  await box.sync();
  box.configure({ policy: { mirror: true }, receiveOnly: true });
  await desk.sync();
  await desk.pause();
  await eventually(() =>
    expect(desk.status().automaticPause).toMatchObject({ older: [], pending: [], confirmed: 1 }),
  );
  // It went back to the older version after it had confirmed.
  desk.store.put(report, { "index.md": `${content}\nAgain` }, { kind: "system" });
  expect(desk.status().automaticPause).toMatchObject({ older: ["box"], confirmed: 0 });
});

test("the pause of a removed device holds, can be ended, and nobody waits for that device", async () => {
  const dir = tempDir();
  const start = (name: string) => startCore(dir, name, none(dir));
  const [desk, box, third] = await Promise.all([start("desk"), start("box"), start("third")]);
  await desk.connect(await startServer(dir));
  await box.join({ invite: await desk.invite() });
  await third.join({ invite: await desk.invite() });
  await met(desk, box, third);
  await box.pause();
  await eventually(() => expect(box.status().automaticPause?.confirmed).toBe(2));
  await desk.revoke({ device: box.store.device.id });
  await desk.sync();
  await third.sync();
  for (const core of [desk, third])
    expect(core.status().automaticPause).toMatchObject({
      device: "box",
      confirmed: 1,
      pending: [],
      older: [],
    });
  const late = await start("late");
  await late.join({ invite: await desk.invite() });
  await eventually(() => expect(late.status().automaticPause?.device).toBe("box"));
  await late.resume();
  await eventually(() => {
    for (const core of [desk, third, late]) expect(core.status().automaticPause).toBeNull();
  });
});

test("it says whether anything runs by itself, here or on another device", async () => {
  const dir = tempDir();
  const quiet = await startCore(dir, "quiet", none(dir));
  expect(quiet.status().runsByItself).toBe(false);
  const options = fixture(dir, `ctx.source({ ...source, changes: () => ({ items: [] }) });`);
  const desk = await startCore(dir, "desk", options);
  const box = await startCore(dir, "box", options);
  await desk.connect(await startServer(dir));
  await box.join({ invite: await desk.invite() });
  await met(desk, box);
  expect(desk.status().runsByItself).toBe(false);
  const { id } = await box.subscribe(ticks);
  await eventually(() => expect(desk.status().runsByItself).toBe(true));
  desk.updateSubscription({ id, enabled: false });
  expect(desk.status().runsByItself).toBe(false);
  desk.updateSubscription({ id, enabled: true });
  await desk.extensions.setEnabled("clock", false);
  expect(desk.status().runsByItself).toBe(false);
});

test("a source whose extension is missing runs nothing on this device", async () => {
  const dir = tempDir();
  const options = fixture(dir, `ctx.source({ ...source, changes: () => ({ items: [] }) });`);
  const desk = await startCore(dir, "desk", options);
  await desk.subscribe(ticks);
  expect(desk.status().runsByItself).toBe(true);
  await desk.stop();
  fs.rmSync(join(dir, "builtin/clock"), { recursive: true, force: true });
  const reopened = await startCore(dir, "desk", options);
  expect(reopened.status().runsByItself).toBe(false);
});

test("a processor that is on counts as something that runs by itself", async () => {
  const dir = tempDir();
  const options = fixture(dir, `ctx.processor({ id: "count", watches: ["note"], run: () => [] });`);
  const core = await startCore(dir, "desk", options);
  expect(core.status().runsByItself).toBe(true);
  await core.extensions.setEnabled("clock", false);
  expect(core.status().runsByItself).toBe(false);
});

test("a dated overview type counts as running by itself only when an open dated item exists", async () => {
  const dir = tempDir();
  const builtinDir = join(dir, "builtin");
  files(join(builtinDir, "alerts"), {
    "package.json": {
      name: "alerts",
      version: "1.0.0",
      sowuu: { title: "Alerts", api: 1, types: "types.ts", owns: ["alert"] },
    },
    "types.ts": `export default (ctx) => ctx.type({ id: "alert", title: "Alert", overview: { stage: ["open"] }, date: { field: "until" }, actions: {} });`,
  });
  const core = await startCore(dir, "desk", { builtinDir });
  expect(core.status().runsByItself).toBe(false);
  core.write({
    uri: "personal/alert/a1",
    files: { "index.md": "---\nstage: open\nuntil: 2027-02-01T10:00\n---\n# Check roof\n" },
  });
  expect(core.status().runsByItself).toBe(true);
  core.write({
    uri: "personal/alert/a1",
    files: { "index.md": "---\nstage: done\nuntil: 2027-02-01T10:00\n---\n# Check roof\n" },
  });
  expect(core.status().runsByItself).toBe(false);
});
