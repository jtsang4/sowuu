import * as fs from "node:fs";
import { dirname, join } from "node:path";
import { expect, onTestFinished, test } from "vite-plus/test";
import { call, serve, socketPath } from "../src/ipc.ts";
import { eventually, startCore, startServer, tempDir } from "./helpers.ts";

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
  await Promise.all([laptop.disconnect(), devbox.disconnect()]);
  await laptop.connect(second);
  await laptop.sync();
  const phone = await startCore(dir, "phone");
  await phone.join({ invite: await laptop.invite() });
  await eventually(() => expect(body(phone)).toBe("changed while away\n"));
  await devbox.join({ invite: await laptop.invite() });
  await devbox.sync();
  expect(devbox.status()).toMatchObject({ conflicts: [], spaces: [{ unsent: 0, error: null }] });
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
    await stop();
    await expect(serve(core, () => {})).rejects.toThrow("Another user");
  },
);
