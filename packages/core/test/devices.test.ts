import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { dirname, join } from "node:path";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { Core } from "../src/core.ts";
import { createConfig, readConfig, writeConfig } from "../src/config.ts";
import { Db } from "../src/db.ts";
import { format } from "../src/document.ts";
import { call, serve, socketPath, subscribe } from "../src/ipc.ts";
import { Api } from "../src/sync/api.ts";
import { eventually, files, openStore, startCore, startServer, tempDir } from "./helpers.ts";

const NOTE = "sowuu://personal/note/one";
const write = (text: string) => ({ uri: NOTE, files: { "index.md": text } });

test("only named zones count, and a device can take its turn after an unfamiliar name", async () => {
  const dir = tempDir();
  const original = process.env.TZ;
  onTestFinished(() => {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  });
  const core = await startCore(dir, "desk");
  await core.connect(await startServer(dir));
  const report = (name: string, turn: number) => {
    const meta = { name: "Other", platform: "linux", version: "1", zone: { name, turn } };
    core.store.put(
      "personal/system/device/other",
      { "index.md": format(meta, "") },
      { kind: "system" },
    );
    core.store.flush();
  };
  core.here({ zone: "Europe/Berlin" });
  for (const name of ["", "../UTC", "UTC\0more", "+0530", "Nowhere/City"]) {
    report(name, 8);
    expect(core.status().zone, name).toBe("Europe/Berlin");
  }
  core.here({ zone: "Asia/Shanghai" });
  expect(core.store.db.kv("zone")).toEqual({ name: "Asia/Shanghai", turn: 9 });
  report("UTC", 1e100);
  expect(core.status().zone).toBe("Asia/Shanghai");
  report("asia/shanghai", 10);
  expect(core.status().zone).toBe("Asia/Shanghai");
  core.here({ zone: "Asia/Shanghai" });
  expect(core.store.db.kv("zone")).toEqual({ name: "Asia/Shanghai", turn: 9 });
  report("Europe/London", 11);
  core.here({ zone: "Europe/London" });
  expect(core.store.db.kv("zone")).toEqual({ name: "Asia/Shanghai", turn: 9 });
  core.store.delete("personal/system/device/other");
  core.store.flush();
  expect(core.status().zone).toBe("Europe/London");
  expect(core.store.db.kv("zone")).toEqual({ name: "Europe/London", turn: 11 });
});

test("init can retry a rejected directory but cannot replace an adopted one", () => {
  const dir = tempDir();
  const home = join(dir, "home");
  const root = join(dir, "books");
  files(root, { "book.md": "my book" });
  const before = createConfig(home, { root: join(dir, "empty") });
  writeConfig(home, { ...before, root });
  new Db(join(home, "state.db")).close();
  expect(() => createConfig(home, { root })).toThrow("not empty");
  const next = createConfig(home, { root: join(dir, "new") });
  expect(next.root).toBe(join(dir, "new"));
  openStore(dir, "oak", { home, root: next.root }).close();
  fs.renameSync(next.root, join(dir, "missing"));
  expect(createConfig(home, { root })).toEqual(next);
});

test("what a device collects has a path that older devices accept, if its name allows one", () => {
  const dir = tempDir();
  const slugOf = (name: string) =>
    createConfig(join(dir, name.replace(/\W/g, "_") + name.length), { name, root: join(dir, "c") })
      .device.slug;
  for (const [name, slug] of [
    ["MacBook-Pro", "macbook-pro"],
    ["Ann's Mac: Work / Home?", "ann-s-mac-work-home"],
    ["老裴的 MacBook", "macbook"],
    ["x".repeat(200), "x".repeat(60)],
  ] as const) {
    expect(slugOf(name)).toBe(slug);
    // The rule of the first release for each part of an address.
    expect(slug).toMatch(/^[a-z0-9][a-z0-9-]{0,99}$/);
  }
  expect(slugOf("茶庄柜台电脑")).toBe("茶庄柜台电脑");
  expect(slugOf("CON")).toBe("_CON");
  expect(slugOf("???")).toBe("device");
});

test("readConfig fills defaults and rejects damaged files", () => {
  const dir = tempDir();
  const home = join(dir, "home");
  fs.mkdirSync(home, { recursive: true });
  const file = join(home, "config.json");
  const valid = { root: "/tmp/c", device: { id: "a", name: "Desk", slug: "desk" } };
  fs.writeFileSync(file, JSON.stringify({ ...valid, extra: 1 }));
  expect(readConfig(home)).toEqual({ ...valid, policy: {}, receiveOnly: false });
  fs.writeFileSync(
    file,
    JSON.stringify({
      ...valid,
      policy: { mirror: true, exclude: ["note"], maxFileSize: 1024 },
      receiveOnly: true,
    }),
  );
  expect(readConfig(home)).toEqual({
    ...valid,
    policy: { mirror: true, exclude: ["note"], maxFileSize: 1024 },
    receiveOnly: true,
  });
  for (const bad of [
    "{",
    JSON.stringify({ root: "/tmp/c" }),
    JSON.stringify({ ...valid, policy: null }),
    JSON.stringify({ ...valid, policy: { maxFileSize: 0 } }),
    JSON.stringify({ ...valid, policy: { maxFileSize: 1.5 } }),
    JSON.stringify({ ...valid, policy: { exclude: [1] } }),
    JSON.stringify({ ...valid, receiveOnly: "yes" }),
  ]) {
    fs.writeFileSync(file, bad);
    expect(() => readConfig(home)).toThrow("is damaged");
  }
});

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
  const hasLeft = (core: typeof laptop) =>
    core.store.list(`personal/system/device/${laptop.store.device.id}`, { system: true })[0]?.meta
      .left;
  await laptop.disconnect();
  await eventually(() => expect(hasLeft(devbox)).toBe(true));
  await devbox.disconnect();
  await laptop.connect(second);
  await eventually(() => expect(hasLeft(laptop)).toBe(false));
  await laptop.sync();
  const phone = await startCore(dir, "phone");
  await phone.join({ invite: await laptop.invite() });
  await eventually(() => expect(body(phone)).toBe("changed while away\n"));
  await devbox.join({ invite: await laptop.invite() });
  await devbox.sync();
  expect(devbox.status()).toMatchObject({ conflicts: [], spaces: [{ unsent: 0, error: null }] });
  expect(hasLeft(devbox)).toBe(false);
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

/** The daemon is listening while its first scan waits for the disk. */
async function startingDevice() {
  const dir = tempDir();
  const home = join(dir, "home");
  createConfig(home, { root: join(dir, "root"), name: "box" });
  const server = await startServer(dir);
  const original = new Core(home);
  await original.start();
  const { recoveryCode } = await original.connect(server);
  await original.sync();
  await original.stop();

  const core = new Core(home);
  const lastSync = core.status().spaces[0]?.lastSync ?? null;
  expect(lastSync).not.toBeNull();
  const resume = Promise.withResolvers<void>();
  vi.spyOn(core.store, "scan").mockReturnValueOnce(resume.promise);
  const socket = await serve(core, () => {});
  const starting = core.start();
  onTestFinished(async () => {
    resume.resolve();
    await starting;
    await new Promise((done) => socket.close(done));
    if (core.store.db.sql.isOpen) await core.stop();
  });
  return { core, server, recoveryCode, starting, resume: resume.resolve, lastSync };
}

test("the first answer already knows the space and sync waits for the scan", async () => {
  const { core, starting, resume, server, recoveryCode, lastSync } = await startingDevice();
  const { home } = core;
  await expect(call(home, "status")).resolves.toMatchObject({
    spaces: [{ server: server.server, lastSync }],
  });
  await expect(call(home, "invite")).resolves.toMatch(/^sowuu-invite-/);
  await expect(call(home, "connect", server)).rejects.toThrow("already connected");
  await expect(call(home, "join", { server: server.server, recoveryCode })).rejects.toThrow(
    "already connected",
  );
  core.write(write("offline"));
  core.store.flush();
  core.configure({ receiveOnly: false });
  const syncing = core.sync();
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(core.status().spaces).toMatchObject([{ lastSync, unsent: 1 }]);
  resume();
  await starting;
  await syncing;
  expect(core.status().spaces).toMatchObject([{ unsent: 0, error: null }]);
});

test("stopping during the first scan starts no sync or file watcher", async () => {
  const request = vi.spyOn(globalThis, "fetch");
  try {
    const { core, starting, resume } = await startingDevice();
    request.mockClear();
    const stopping = core.stop();
    await new Promise((resolve) => setImmediate(resolve));
    resume();
    await Promise.all([starting, stopping]);
    expect(request.mock.calls).toHaveLength(0);
    expect(core.store.db.sql.isOpen).toBe(false);
  } finally {
    request.mockRestore();
  }
});

test("two simultaneous attempts to connect cannot both claim a space", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "box");
  const server = await startServer(dir);
  const first = core.connect(server);
  await expect(core.connect({ ...server, token: "wrong" })).rejects.toThrow("already connected");
  await first;
  expect(core.status().spaces).toHaveLength(1);
});

test("a file refused by name is listed and cannot be discarded by either choice", async () => {
  const core = await startCore(tempDir(), "box");
  const { store } = core;
  const path = "personal/note/one";
  const note = store.put(path, { "index.md": "one" });
  store.integrate(note);
  const files = ["draft", "DRAFT"].map((name) => store.blobs.putFile(name, Buffer.from(name)));
  const conflict = "abcdef";
  store.integrate({
    ...note,
    id: "next",
    parent: note.id,
    conflicts: [{ id: conflict, device: "laptop", files, base: [] }],
  });
  const readCopy = () => core.read({ uri: NOTE })!.conflicts[0]!;
  expect(readCopy()).toMatchObject({ unshown: ["DRAFT"] });
  for (const use of ["current", "copy"] as const) {
    expect(() => core.resolve({ uri: NOTE, conflict, use })).toThrow("not on this device");
  }
  fs.rmSync(readCopy().dir, { recursive: true });
  expect(() => core.resolve({ uri: NOTE, conflict, use: "current" })).toThrow("not on this device");
  await core.scan();
  expect(readCopy()).toMatchObject({ files: ["DRAFT"], unshown: [] });
  expect(fs.readFileSync(join(readCopy().dir, "DRAFT"), "utf8")).toBe("DRAFT");
  core.resolve({ uri: NOTE, conflict, use: "copy" });
  expect(fs.readFileSync(join(store.dirOf(path), "DRAFT"), "utf8")).toBe("DRAFT");
});

test("aborting a subscription closes the event connection promptly", async () => {
  const core = await startCore(tempDir(), "laptop");
  const server = await serve(core, () => {});
  onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const stopping = new AbortController();
  const seen: string[] = [];
  await subscribe(
    core.home,
    (event) => {
      seen.push(event.type);
      stopping.abort();
    },
    stopping.signal,
  );
  expect(seen).toEqual(["status"]);
  expect(server.listening).toBe(true);
});

test("lastSync survives an offline restart and hasOthers tracks whether another device belongs to the space", async () => {
  const dir = tempDir();
  const server = await startServer(dir);
  const homeA = join(dir, "a");
  createConfig(homeA, { root: join(dir, "root-a"), name: "Laptop" });
  const a = new Core(homeA);
  await a.start();
  await a.connect(server);
  await a.sync();
  expect(a.status().spaces[0]).toMatchObject({ hasOthers: false });
  const syncedAt = a.status().spaces[0]!.lastSync;
  expect(syncedAt).toBeTypeOf("number");

  const b = await startCore(dir, "Studio");
  await b.join({ invite: await a.invite() });
  await eventually(() => {
    expect(a.status().spaces[0]?.hasOthers).toBe(true);
    expect(b.status().spaces[0]?.hasOthers).toBe(true);
  });
  await a.stop();

  // Restart a after stopping the server: it remembers lastSync from before instead of reporting null.
  await server.close();
  const restarted = new Core(homeA);
  onTestFinished(() => restarted.stop());
  await restarted.start();
  await eventually(() => {
    expect(restarted.status().spaces[0]).toMatchObject({
      state: "offline",
      hasOthers: true,
    });
  });
  expect(restarted.status().spaces[0]!.lastSync).toBeGreaterThanOrEqual(syncedAt!);
});

test("serverSpaces counts existing spaces with token auth and KnownDevice reports each device's zone", async () => {
  const dir = tempDir();
  const server = await startServer(dir);
  const a = await startCore(dir, "Laptop");
  await expect(a.serverSpaces({ server: server.server, token: "wrong" })).rejects.toThrow(
    "Wrong access token",
  );
  expect(await a.serverSpaces(server)).toEqual({ count: 0 });
  await a.connect(server);
  expect(await a.serverSpaces(server)).toEqual({ count: 1 });
  expect(a.status().devices[0]?.zone).toBeTruthy();

  const b = await startCore(dir, "Remote");
  await b.join({ invite: await a.invite() });
  await eventually(() => {
    const peer = a.status().devices.find((d) => !d.here);
    expect(peer?.name).toBe("Remote");
    expect(peer?.zone).toBeTruthy();
  });
});

test("spaceCount treats 404 and 405 from older servers as 0 and surfaces 401", async () => {
  const mk = (status: number, body: unknown) =>
    new Api("http://old.example", async (url) => {
      if (url.endsWith("/v1")) {
        return new Response(JSON.stringify({ service: "sowuu", protocol: 1, minProtocol: 1 }), {
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(typeof body === "string" ? body : JSON.stringify(body), {
        status,
        headers: typeof body === "string" ? {} : { "content-type": "application/json" },
      });
    });

  expect(await mk(404, "404 Not Found").spaceCount("tok")).toBe(0);
  expect(await mk(405, "Method Not Allowed").spaceCount("tok")).toBe(0);
  await expect(mk(401, { error: "Wrong access token" }).spaceCount("tok")).rejects.toThrow(
    "Wrong access token",
  );
});

test("status names older peers when this space has format-2 pages, and clears once they update or disconnect", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "Studio Mac");
  await core.connect(await startServer(dir));
  const setPeer = (id: string, meta: Parameters<typeof format>[0]) => {
    core.store.put(
      `personal/system/device/${id}`,
      { "index.md": format(meta, "") },
      { kind: "system" },
    );
    core.store.flush();
  };
  // An older 0.9.1 peer (no canPause) and an up-to-date peer (canPause: true).
  setPeer("old-mac", { name: "Home MacBook", platform: "darwin", version: "0.9.1" });
  setPeer("new-box", { name: "Linux Box", platform: "linux", version: "0.10.0", canPause: true });

  // Only legacy ASCII pages: no warning yet.
  core.write({ uri: "sowuu://personal/note/plain", files: { "index.md": "# Plain\n" } });
  expect(core.status().olderFormat).toEqual([]);

  // Creating a Chinese-named page (format 2) flags only the older active peer.
  core.write({
    uri: "sowuu://personal/note/上海家具展搭建备忘",
    files: { "index.md": "# 上海家具展搭建备忘\n" },
  });
  expect(core.status().olderFormat).toEqual([{ id: "old-mac", name: "Home MacBook" }]);

  // Once that peer updates (canPause: true) or leaves, the warning disappears.
  setPeer("old-mac", {
    name: "Home MacBook",
    platform: "darwin",
    version: "0.10.0",
    canPause: true,
  });
  expect(core.status().olderFormat).toEqual([]);

  setPeer("old-linux", { name: "Old NAS", platform: "linux", version: "0.9.1", left: true });
  expect(core.status().olderFormat).toEqual([]);
});
