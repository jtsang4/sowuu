import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { dirname, join } from "node:path";
import { expect, onTestFinished, test } from "vite-plus/test";
import { readConfig } from "../src/config.ts";
import { call, serve, socketPath, subscribe } from "../src/ipc.ts";
import { eventually, files, openStore, startCore, startServer, tempDir } from "./helpers.ts";

const NOTE = "sowuu://personal/note/one";
const write = (text: string) => ({ uri: NOTE, files: { "index.md": text } });

test("a device can leave, come back, and move to another server", async () => {
  const dir = tempDir();
  const first = await startServer(dir);
  const [laptop, devbox] = await Promise.all([startCore(dir, "laptop"), startCore(dir, "devbox")]);
  const body = (core: typeof laptop) => core.read({ uri: NOTE })?.body;
  laptop.write(write("one\n"));
  await laptop.connect(first);
  await devbox.join({ invite: await laptop.invite() });
  await eventually(() => expect(body(devbox)).toBe("one\n"));

  await devbox.disconnect();
  devbox.write(write("changed while away\n"));
  await devbox.join({ invite: await laptop.invite() });
  await eventually(() => expect(body(laptop)).toBe("changed while away\n"));
  expect(await laptop.devices()).toHaveLength(2);

  const second = await startServer(dir, "second");
  // The last that the other device hears is that this one left. It must not hold on to that.
  const report = `sowuu://personal/system/device/${laptop.store.device.id}`;
  await laptop.disconnect();
  await eventually(() => expect(devbox.read({ uri: report })?.meta.left).toBe(true));
  await devbox.disconnect();
  await laptop.connect(second);
  await eventually(() => expect(laptop.read({ uri: report })?.meta.left).toBe(false));
  await laptop.sync();
  const phone = await startCore(dir, "phone");
  await phone.join({ invite: await laptop.invite() });
  await eventually(() => expect(body(phone)).toBe("changed while away\n"));
  await devbox.join({ invite: await laptop.invite() });
  await devbox.sync();
  expect(devbox.status()).toMatchObject({ conflicts: [], spaces: [{ unsent: 0, error: null }] });
  expect(devbox.read({ uri: report })?.meta.left).toBe(false);
});

test("devices with the same name stay apart, and a receiving one claims nothing", async () => {
  const dir = tempDir();
  const [one, two] = await Promise.all([
    startCore(dir, "one", {}, "MacBook"),
    startCore(dir, "two", {}, "MacBook"),
  ]);
  await one.connect(await startServer(dir));
  await two.join({ invite: await one.invite() });
  expect(one.store.device.slug).toBe("macbook");
  expect(two.store.device.slug).toMatch(/^macbook-[a-z0-9]{4}$/);

  const input = { title: "Fix login" };
  const { uri } = await one.act({ target: "todo", action: "create", input });
  await eventually(() => expect(two.read({ uri })?.title).toBe("Fix login"));
  two.configure({ receiveOnly: true });
  await expect(two.act({ target: uri, action: "claim" })).rejects.toThrow("only receives");
  expect(two.read({ uri })?.meta).toMatchObject({ status: "open" });
  two.configure({ receiveOnly: false });
  await two.act({ target: uri, action: "claim", actor: "codex" });
  await eventually(() => {
    expect(one.read({ uri })?.meta.assignee).toBe(`codex@${two.store.device.slug}`);
  });

  // Another name tells them apart. What is in addresses stays.
  const { slug } = two.store.device;
  two.configure({ name: " Studio " });
  expect(() => two.configure({ name: " " })).toThrow("needs a name");
  await eventually(async () => {
    expect(one.status().devices.map(({ name }) => name)).toEqual(["MacBook", "Studio"]);
    expect((await one.devices()).map(({ name }) => name).sort()).toEqual(["MacBook", "Studio"]);
  });
  expect(two.store.device.slug).toBe(slug);
  expect(readConfig(two.home)?.device).toMatchObject({ name: "Studio", slug });
});

test("the core starts and saves other files while one is still being written", async () => {
  const dir = tempDir();
  const root = join(dir, "laptop-context");
  // Sowuu only accepts a new directory, so it has to know this one first.
  openStore(dir, "laptop", { root, home: join(dir, "laptop") }).close();
  const log = join(root, "personal/note/log/log.txt");
  files(join(root, "personal/note/log"), {
    "index.md": "log\n",
    "log.txt": "x".repeat(20_000_000),
  });
  const append = `const { appendFileSync } = require("node:fs");
    setInterval(() => appendFileSync(${JSON.stringify(log)}, "line\\n"), 1);`;
  const writer = spawn(process.execPath, ["-e", append]);
  onTestFinished(() => void writer.kill());
  await new Promise((resolve) => setTimeout(resolve, 300));
  const core = await startCore(dir, "laptop");
  files(join(root, "personal/note/one"), { "index.md": "typed\n" });
  await eventually(() => expect(core.read({ uri: NOTE })?.body).toBe("typed\n"));
  const reported = "personal/note/log/log.txt";
  expect(core.status().problems.map((p) => p.path)).toEqual([reported]);
  writer.kill();
  // Without another event for this file.
  await eventually(() => {
    expect(core.status().problems).toEqual([]);
    expect(core.read({ uri: "personal/note/log" })?.files).toHaveLength(2);
  });
});

test.runIf(process.platform !== "win32")(
  "a socket outside the home directory is private",
  async () => {
    const dir = join(tempDir(), "long-".repeat(20));
    const core = await startCore(dir, "laptop");
    const place = dirname(socketPath(core.home));
    expect(place.startsWith(dir)).toBe(false);
    const server = await serve(core, () => {});
    const stop = () => new Promise((resolve) => server.close(resolve));
    onTestFinished(async () => {
      if (server.listening) await stop();
      fs.rmSync(place, { recursive: true, force: true });
    });
    expect(fs.statSync(place).mode & 0o777).toBe(0o700);
    await expect(call(core.home, "status")).resolves.toMatchObject({ resources: 0 });

    // Someone else could have made it.
    fs.chmodSync(place, 0o777);
    await expect(call(core.home, "status")).rejects.toThrow("not running");
    await subscribe(core.home, () => expect.unreachable());
    await stop();
    await expect(serve(core, () => {})).rejects.toThrow("Another user");

    // The system can clean the directory for temporary files.
    fs.rmSync(place, { recursive: true });
    await expect(call(core.home, "status")).rejects.toThrow("not running");
    await subscribe(core.home, () => expect.unreachable());
  },
);
