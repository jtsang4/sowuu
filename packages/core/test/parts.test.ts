import * as fs from "node:fs";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vite-plus/test";
import { z } from "zod";
import { Extension } from "../src/extensions/extension.ts";
import { readPackage } from "../src/extensions/manifest.ts";
import type { HostApi } from "../src/extensions/protocol.ts";
import { Settings } from "../src/settings.ts";
import { eventually, files, startCore, tempDir } from "./helpers.ts";
import {
  COLLECTOR,
  TYPES,
  publish,
  logIn,
  install,
  extension,
  inbox,
  idOf,
  uri,
  twoDevices,
} from "./mail.ts";

test("turning an extension off applies to all devices and is no trouble", async () => {
  const dir = tempDir();
  const { laptop, server, join } = await twoDevices(dir);
  logIn(dir, "laptop");
  await install(laptop, publish(dir));
  await join();
  await laptop.subscribe({ extension: "mail", source: "inbox" });
  await eventually(() => {
    expect(extension(server)?.state).toBe("ready");
    expect(server.read({ uri })).not.toBeNull();
  });
  await server.enableExtension({ id: "mail", enabled: false });
  await eventually(() => expect(extension(laptop)?.state).toBe("disabled"));
  expect(inbox(laptop)).toMatchObject({ blocked: "off" });
  await expect(server.act({ target: uri, action: "archive" })).rejects.toThrow(
    'The extension "mail" is not ready on this device: The extension is turned off',
  );
  for (const core of [laptop, server]) expect(core.status().needs).toEqual([]);
  await laptop.enableExtension({ id: "mail", enabled: true });
  await eventually(() => expect(extension(server)?.state).toBe("ready"));
});

test("an extension for another system is used here and collects there", async () => {
  const dir = tempDir();
  const { laptop, server, join } = await twoDevices(dir);
  const other = process.platform === "win32" ? "darwin" : "win32";
  logIn(dir, "laptop");
  await install(laptop, publish(dir, { os: [other] }));
  await join();
  await eventually(() => expect(extension(server)?.state).toBe("ready"));
  const { id } = await laptop.subscribe({ extension: "mail", source: "inbox" });
  await expect(laptop.runSubscription({ id })).rejects.toThrow(/It is only for (macOS|Windows)/);
  expect(laptop.status().needs).toMatchObject([{ id, device: null, kind: "unavailable" }]);
});

test("the part for every device cannot use what only some devices have", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  const types = `import { readFileSync } from "node:fs";\n${TYPES}\nreadFileSync("x");`;
  await expect(install(core, publish(dir, { types }))).rejects.toThrow(
    /types\.ts:1: "node:fs" is not possible here, because types run on every device/,
  );
  // An action of the collector is for a type of the other part.
  const collector = COLLECTOR.replace('ctx.action("mail"', 'ctx.action("letter"');
  await expect(install(core, publish(dir, { collector }))).rejects.toThrow(
    'An action is for "letter", but `types` does not define it',
  );
  expect(extension(core)).toBeUndefined();
  files(join(dir, "old"), {
    "package.json": {
      name: "old",
      sowuu: { title: "Old", api: 1, backend: "a.ts", owns: ["old"] },
    },
  });
  await expect(core.inspectExtension({ source: join(dir, "old") })).rejects.toThrow(
    "split `backend` into `collector` and `types`",
  );
});

test("a collector that crashed is started again, and settings of version 0.3 still work", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  logIn(dir, "laptop");
  const collector = COLLECTOR.replace(
    "const login =",
    'if (existsSync(join(DIR, "crash"))) process.exit(1);\n    const login =',
  );
  await install(core, publish(dir, { collector }));
  const table = new Settings<object>(core.store, "subscription", z.any());
  const old = { extension: "mail", params: {}, interval: 3600, relation: "own", enabled: true };
  table.set("inbox", { ...old, source: "inbox", device: idOf(core) });
  table.set("sent", { ...old, source: "sent", device: "*" });
  table.set("gone", { ...old, source: "inbox", params: { a: 1 }, device: "nobody" });
  const chosen = () => core.listSubscriptions().map((s) => [s.id, s.devices, s.here]);
  expect(chosen()).toEqual([
    ["gone", [], false],
    ["inbox", [idOf(core)], true],
    ["sent", "all", true],
  ]);
  await core.runSubscription({ id: "inbox" });
  fs.writeFileSync(join(dir, "crash"), "");
  await expect(core.runSubscription({ id: "inbox" })).rejects.toThrow("process stopped");
  await core.act({ target: uri, action: "archive" });
  fs.rmSync(join(dir, "crash"));
  await expect(core.runSubscription({ id: "inbox" })).resolves.toMatchObject({ error: null });
});

test("of two extensions that write to the same place the same one runs on every device", async () => {
  const dir = tempDir();
  const { laptop, server, join } = await twoDevices(dir);
  const empty = {
    collector: `import { defineCollector } from "@sowuu/sdk"; export default defineCollector(() => {});`,
    types: `import { defineTypes } from "@sowuu/sdk"; export default defineTypes(() => {});`,
  };
  await install(laptop, publish(dir, { name: "one-crm", owns: ["crm"], ...empty }));
  await install(server, publish(dir, { name: "two-crm", owns: ["crm/person"], ...empty }));
  await join();
  await eventually(() => {
    for (const core of [laptop, server]) {
      expect(extension(core, "one-crm")).toMatchObject({ state: "ready" });
      expect(extension(core, "two-crm")).toMatchObject({
        state: "failed",
        error: expect.stringContaining("already belongs to one-crm"),
      });
    }
  });
  await server.removeExtension({ id: "one-crm" });
  await eventually(() => {
    for (const core of [laptop, server]) {
      expect(extension(core, "two-crm")).toMatchObject({ state: "ready" });
    }
  });
});

test("items that were listed before a crash are not taken for skipped ones", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  const crash = JSON.stringify(join(dir, "crash"));
  fs.writeFileSync(join(dir, "crash"), "");
  const collector = `
import { existsSync } from "node:fs";
export default (ctx) => {
  const found = new Set();
  ctx.source({
    id: "inbox", title: "inbox", interval: 3600, relation: "own", writes: "mail",
    changes() {
      const ids = Array.from({ length: 20 }, (_, i) => "m" + i);
      for (const id of ids) found.add(id);
      return { items: ids.map((id) => ({ id, version: "1" })) };
    },
    fetch({ id }) {
      if (id === "m2" && existsSync(${crash})) process.exit(1);
      return found.has(id) ? { title: id, body: id } : null;
    },
  });
};`;
  await install(core, publish(dir, { collector }));
  const { id } = await core.subscribe({ extension: "mail", source: "inbox" });
  await expect(core.runSubscription({ id })).rejects.toThrow("process stopped");
  fs.rmSync(join(dir, "crash"));
  await core.runSubscription({ id });
  expect(core.list({ prefix: "mail" })).toHaveLength(20);
});

test("the process of an extension ends when nobody needs it, and not while a source watches", async () => {
  const dir = tempDir();
  files(join(dir, "counter"), {
    "package.json": {
      name: "counter",
      sowuu: { title: "C", api: 1, collector: "collector.ts", types: "types.ts", owns: ["count"] },
    },
    "types.ts": `let n = 0;
export default (ctx) => ctx.type({
  id: "count", title: "Count",
  create: { input: {}, run: () => ({ title: String(++n), body: "" }) },
});`,
    "collector.ts": `export default (ctx) => ctx.source({
  id: "never", title: "Never", interval: 3600, relation: "own", writes: "count",
  changes: () => ({ items: [] }), fetch: () => null, watch() {},
});`,
  });
  const extension = new Extension({
    package: readPackage(join(dir, "counter")),
    dir: join(dir, "counter"),
    buildDir: join(dir, "build"),
    device: { id: "a", name: "a", slug: "a" },
    host: {} as HostApi,
    idle: 200,
  });
  onTestFinished(() => extension.stop());
  const count = async () => {
    const call = { type: "count", input: {}, actor: "test" };
    return (await extension.call("types", "create", call)).title;
  };
  const pause = () => new Promise((resolve) => setTimeout(resolve, 600));
  expect([await count(), await count()]).toEqual(["1", "2"]);
  await pause();
  expect(await count()).toBe("1");
  const abort = new AbortController();
  const watching = extension.call(
    "collector",
    "watch",
    { source: "never", params: {}, token: "t" },
    { timeout: Infinity, signal: abort.signal },
  );
  await pause();
  expect(await count()).toBe("2");
  abort.abort(new Error("enough"));
  await expect(watching).rejects.toThrow("enough");
  await pause();
  expect(await count()).toBe("1");
  // What watches by itself has a process of its own, and keeps only that one.
  const always = extension.call(
    "collector",
    "watch",
    { source: "never", params: {}, token: "t" },
    { timeout: Infinity, automatic: true },
  );
  always.catch(() => {});
  expect(await count()).toBe("2");
  await pause();
  expect(await count()).toBe("1");
});
