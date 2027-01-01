import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vite-plus/test";
import { createConfig } from "../src/config.ts";
import { Core } from "../src/core.ts";
import { events, fixture, ticks } from "./clock.ts";
import { eventually, startCore, startServer, tempDir } from "./helpers.ts";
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
