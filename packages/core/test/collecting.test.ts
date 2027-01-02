import * as fs from "node:fs";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import type { Core } from "../src/core.ts";
import { eventually, files, startCore, tempDir } from "./helpers.ts";
import {
  publish,
  logIn,
  loaded,
  install,
  extension,
  inbox,
  collectors,
  body,
  idOf,
  uri,
  twoDevices,
  met,
} from "./mail.ts";

test("one device collects, and the other uses everything without running the collector", async () => {
  const dir = tempDir();
  const { laptop, server, join } = await twoDevices(dir);
  logIn(dir, "laptop");
  await install(laptop, publish(dir));
  await join();
  await laptop.subscribe({ extension: "mail", source: "inbox" });
  await eventually(() => {
    expect(extension(server)?.state).toBe("ready");
    expect(body(server, "mail/one")).toBe("laptop\n");
    expect(collectors(server)).toEqual(["laptop"]);
  });
  expect(inbox(server)).toMatchObject({ here: false, title: "inbox" });
  expect((await server.sources()).map((s) => s.id)).toContain("inbox");
  await server.act({ target: uri, action: "archive" });
  expect(server.read({ uri })?.meta).toMatchObject({ archived: true });
  await eventually(() => expect(laptop.read({ uri })?.meta).toMatchObject({ archived: true }));
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(loaded(dir)).toEqual(new Set(["laptop"]));
});

test("an action that needs a login works where there is one, and says so where there is none", async () => {
  const dir = tempDir();
  const { laptop, server, join } = await twoDevices(dir);
  logIn(dir, "laptop");
  await install(laptop, publish(dir));
  await join();
  await laptop.subscribe({ extension: "mail", source: "inbox" });
  await eventually(() => {
    expect(extension(server)?.state).toBe("ready");
    expect(body(server, "mail/one")).toBe("laptop\n");
  });
  const reply = { target: uri, action: "reply", input: { text: "Yes" } };
  await expect(server.act(reply)).rejects.toThrow(
    "This device cannot do it: Nobody is logged in to Mail",
  );
  await laptop.act(reply);
  expect(fs.readFileSync(`${dir}/outbox`, "utf8")).toBe("laptop: Yes\n");
  await eventually(() => expect(server.read({ uri })?.meta).toMatchObject({ answered: true }));
});

test("a new collector takes over only after it has succeeded", async () => {
  const dir = tempDir();
  const { laptop, server, join } = await twoDevices(dir);
  logIn(dir, "laptop");
  await install(laptop, publish(dir));
  await join();
  const { id } = await laptop.subscribe({ extension: "mail", source: "inbox" });
  await met(laptop, server);
  await eventually(() => expect(body(server, "mail/one")).toBe("laptop\n"));

  laptop.updateSubscription({ id, devices: [idOf(server)] });
  const trouble = { kind: "unavailable", message: "Nobody is logged in to Mail" };
  await eventually(() => {
    expect(laptop.status().needs).toMatchObject([{ id, device: "server", ...trouble }]);
    expect(server.status().needs).toMatchObject([{ id, device: null, ...trouble }]);
  });
  for (const core of [laptop, server]) {
    expect(collectors(core)).toEqual(["laptop until then", "server"]);
  }
  logIn(dir, "laptop", "laptop goes on");
  await laptop.runSubscription({ id });
  await eventually(() => expect(body(server, "mail/one")).toBe("laptop goes on\n"));

  logIn(dir, "server");
  await server.runSubscription({ id });
  await eventually(() => {
    expect(body(laptop, "mail/one")).toBe("server\n");
    for (const core of [laptop, server]) {
      expect(collectors(core)).toEqual(["server"]);
      expect(core.status().needs).toEqual([]);
    }
  });
  await expect(laptop.runSubscription({ id })).rejects.toThrow("This device does not collect it");
  expect(() => laptop.updateSubscription({ id, devices: [] })).toThrow("at least one device");
  expect(() => laptop.updateSubscription({ id, devices: ["x"] })).toThrow('no device "x"');

  // Whoever changes their mind before that goes back to the one that works.
  fs.rmSync(`${dir}/laptop.login`);
  server.updateSubscription({ id, devices: [idOf(laptop)] });
  expect(collectors(server)).toEqual(["laptop", "server until then"]);
  server.updateSubscription({ id, devices: [idOf(server)] });
  expect(collectors(server)).toEqual(["server"]);
});

test("nobody collects for a device that left or was removed until the user chooses", async () => {
  const dir = tempDir();
  const { laptop, server, join } = await twoDevices(dir);
  logIn(dir, "server");
  logIn(dir, "laptop");
  await install(server, publish(dir));
  await join();
  const { id } = await server.subscribe({ extension: "mail", source: "inbox" });
  await eventually(() => expect(collectors(laptop)).toEqual(["server"]));
  await server.disconnect();
  await eventually(() => {
    expect(collectors(laptop)).toEqual([]);
    expect(laptop.status().needs).toMatchObject([{ id, device: null, kind: "nobody" }]);
    expect(laptop.status().devices).toHaveLength(1);
  });
  expect((await laptop.devices()).find((d) => d.name === "server")).toMatchObject({ left: true });
  await laptop.revoke({ device: idOf(server) });
  expect(inbox(laptop)).toMatchObject({ devices: [], collectors: [] });
  laptop.updateSubscription({ id, devices: [idOf(laptop)] });
  await eventually(() => expect(body(laptop, "mail/one")).toBe("laptop\n"));
  expect(laptop.status().needs).toEqual([]);
});

test("two devices that collect the same do not disturb each other", async () => {
  const dir = tempDir();
  const { laptop, server, join } = await twoDevices(dir);
  logIn(dir, "laptop");
  logIn(dir, "server");
  await install(laptop, publish(dir));
  await join();
  const request = { extension: "mail", source: "inbox" };
  const { id } = await laptop.subscribe(request);
  await eventually(() => {
    expect(inbox(server)?.id).toBe(id);
    expect(extension(server)?.state).toBe("ready");
  });
  expect(await server.subscribe(request)).toMatchObject({ id, here: true });
  await eventually(() => expect(collectors(laptop)).toEqual(["laptop", "server"]));

  // Both write the same address at the same time, again and again. That is no conflict, and it ends.
  for (const round of ["one", "two", "three"]) {
    logIn(dir, "laptop", `laptop ${round}`);
    logIn(dir, "server", `server ${round}`);
    await Promise.all([laptop.runSubscription({ id }), server.runSubscription({ id })]);
  }
  const settled = async () => {
    await Promise.all([laptop.sync(), server.sync()]);
    const [a, b] = [laptop.read({ uri }), server.read({ uri })];
    expect(a?.revision).toBe(b?.revision);
    expect(a?.body).toMatch(/^(laptop|server) three\n$/);
    return a?.revision;
  };
  const last = await eventually(settled);
  await laptop.runSubscription({ id });
  await server.runSubscription({ id });
  expect(await eventually(settled)).toBe(last);
  for (const core of [laptop, server]) {
    expect(core.status()).toMatchObject({ conflicts: [], notices: [] });
  }
  // Taking back local data on one of two collectors leaves the subscription turned on.
  await laptop.forgetSourceLocal({ id });
  expect(laptop.listSubscriptions().find((s) => s.id === id)?.enabled).toBe(true);
  // The one that stays has shown that it can do it, so nobody has to wait.
  laptop.updateSubscription({ id, devices: [idOf(server)] });
  expect(collectors(laptop)).toEqual(["server"]);
});

test("every device collects its own data, also one that joins later, unless it is left out", async () => {
  const dir = tempDir();
  const { laptop, server, join } = await twoDevices(dir);
  logIn(dir, "laptop");
  logIn(dir, "server");
  const source = publish(dir);
  // Both had the extension and the subscription before they knew each other.
  await Promise.all([install(laptop, source), install(server, source)]);
  const request = { extension: "mail", source: "sent" };
  await Promise.all([laptop.subscribe(request), server.subscribe(request)]);
  await join();
  const own = (core: Core) =>
    new Set(core.list({ prefix: "sent" }).map((r) => r.uri.split("/").at(-1)));
  await eventually(() => {
    const [a, b] = [laptop.listSubscriptions(), server.listSubscriptions()];
    expect(a).toHaveLength(1);
    expect(b.map((s) => s.id)).toEqual(a.map((s) => s.id));
    for (const core of [laptop, server]) {
      expect(own(core)).toEqual(new Set(["laptop", "server"]));
      expect(collectors(core, "sent")).toEqual(["laptop", "server"]);
    }
  });

  const { id } = server.listSubscriptions()[0]!;
  laptop.updateSubscription({ id, devices: [idOf(laptop)] });
  await eventually(() => expect(collectors(server, "sent")).toEqual(["laptop"]));
  await expect(server.runSubscription({ id })).rejects.toThrow("does not collect it");
  await expect(laptop.runSubscription({ id })).resolves.toMatchObject({ error: null });

  // Nobody chose this one, but it has data of its own too.
  const work = await startCore(dir, "work");
  logIn(dir, "work");
  await work.join({ invite: await laptop.invite() });
  await eventually(() => {
    expect(own(laptop)).toEqual(new Set(["laptop", "server", "work"]));
    expect(collectors(laptop, "sent")).toEqual(["laptop", "work"]);
  });
  // A device that has none of this data is no problem for the user.
  fs.rmSync(`${dir}/work.login`);
  await expect(work.runSubscription({ id })).rejects.toThrow("Nobody is logged in");
  for (const core of [laptop, work]) expect(core.status().needs).toEqual([]);

  await laptop.unsubscribe({ id });
  await eventually(() => expect(server.listSubscriptions()).toEqual([]));
});

test("gone-device subscriptions name the gone device when disconnected or left", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "workshop", { builtinDir: join(dir, "none") });
  const goneId = "old-ipad-id";
  core.store.put(
    `personal/system/device/${goneId}`,
    {
      "index.md": `---\nname: Old Workshop iPad\nplatform: darwin\nversion: 0.9.2\nleft: false\n---\n`,
    },
    { kind: "system" },
  );
  core.store.put(
    "personal/system/subscription/sub-old",
    {
      "index.md": [
        "---",
        "extension: kept",
        "source: pages",
        "params: {}",
        "devices:",
        `  - ${goneId}`,
        "except: []",
        "leaving: []",
        "interval: 3600",
        "relation: followed",
        "enabled: true",
        "---",
        "",
      ].join("\n"),
    },
    { kind: "system" },
  );
  const [sub] = core.listSubscriptions();
  expect(sub).toMatchObject({
    id: "sub-old",
    collectors: [],
    goneDevices: ["Old Workshop iPad"],
  });
  expect(core.status().needs).toMatchObject([
    { id: "sub-old", kind: "nobody", message: "Old Workshop iPad is gone" },
  ]);
});

test("source local describe/forget works lazily, while paused, and reports missing extension or forget errors on removal", async () => {
  const dir = tempDir();
  const extDir = join(dir, "local-ext");
  const flag = join(dir, "fail-forget");
  const describeLog = join(dir, "describe-calls");
  files(extDir, {
    "package.json": JSON.stringify({
      name: "local-ext",
      version: "1.0.0",
      sowuu: {
        title: "Local ext",
        api: 1,
        collector: "collector.ts",
        owns: ["item"],
      },
    }),
    "collector.ts": `
      import * as fs from "node:fs";
      import { join } from "node:path";
      import { defineCollector } from "@sowuu/sdk";
      export default defineCollector((ctx) => {
        ctx.source({
          id: "feed",
          title: "Local feed",
          writes: "item",
          relation: "followed",
          interval: 3600,
          changes: async () => ({ items: [] }),
          fetch: async () => null,
          local: {
            async describe() {
              fs.appendFileSync(${JSON.stringify(describeLog)}, "1");
              const file = join(await ctx.localDir(), "allowed.txt");
              return fs.existsSync(file) ? [fs.readFileSync(file, "utf8").trim()] : [];
            },
            async forget() {
              if (fs.existsSync(${JSON.stringify(flag)})) throw new Error("disk locked");
              fs.rmSync(join(await ctx.localDir(), "allowed.txt"), { force: true });
            },
          },
        });
      });
    `,
  });

  const core = await startCore(dir, "desk", { builtinDir: join(dir, "none") });
  const plan = await core.inspectExtension({ source: extDir });
  await core.installExtension({ token: plan.token });
  const { id } = await core.subscribe({ extension: "local-ext", source: "feed" });

  // Listing subscriptions does NOT call local.describe.
  core.listSubscriptions();
  expect(fs.existsSync(describeLog)).toBe(false);

  // Write local state, then query lazily via sourceLocal.
  const dataDir = join(fs.realpathSync.native(core.home), "extension-data", "local-ext");
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(join(dataDir, "allowed.txt"), "/usr/local/bin/demo · https://demo.example");
  expect(await core.sourceLocal({ id })).toEqual(["/usr/local/bin/demo · https://demo.example"]);
  expect(fs.readFileSync(describeLog, "utf8")).toBe("1");

  // forgetSourceLocal turns off an enabled source when this device is the only collector.
  expect(core.listSubscriptions().find((s) => s.id === id)?.enabled).toBe(true);
  await core.forgetSourceLocal({ id });
  expect(await core.sourceLocal({ id })).toEqual([]);
  expect(core.listSubscriptions().find((s) => s.id === id)?.enabled).toBe(false);

  // forgetSourceLocal also works while both automatic runs AND the subscription are paused.
  fs.writeFileSync(join(dataDir, "allowed.txt"), "/usr/local/bin/demo · https://demo.example");
  await core.pause();
  await core.forgetSourceLocal({ id });
  expect(await core.sourceLocal({ id })).toEqual([]);
  core.updateSubscription({ id, enabled: true });
  await core.resume();

  // Failure of forget at removal still removes the subscription and reports what stayed.
  fs.writeFileSync(join(dataDir, "allowed.txt"), "/usr/local/bin/demo · https://demo.example");
  fs.writeFileSync(flag, "1");
  const failedRemoval = await core.unsubscribe({ id });
  expect(core.listSubscriptions()).toEqual([]);
  expect(failedRemoval.leftBehind).toMatchObject({ dir: dataDir, error: "disk locked" });

  // Missing extension at removal reports where local data lies.
  fs.unlinkSync(flag);
  const missingDir = join(fs.realpathSync.native(core.home), "extension-data", "missing-ext");
  fs.mkdirSync(missingDir, { recursive: true });
  fs.writeFileSync(join(missingDir, "sources.db"), "sample");
  core.store.put(
    "personal/system/subscription/sub-missing",
    {
      "index.md": [
        "---",
        "extension: missing-ext",
        "source: feed",
        "params: {}",
        "devices:",
        `  - ${core.store.device.id}`,
        "except: []",
        "leaving: []",
        "interval: 3600",
        "relation: followed",
        "enabled: true",
        "---",
        "",
      ].join("\n"),
    },
    { kind: "system" },
  );
  const missingRemoval = await core.unsubscribe({ id: "sub-missing" });
  expect(core.listSubscriptions()).toEqual([]);
  expect(missingRemoval.leftBehind).toMatchObject({ dir: missingDir, reason: "missing" });
});
