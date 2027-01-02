import * as fs from "node:fs";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vite-plus/test";
import type { ExtensionManifest } from "@sowuu/sdk";
import { createConfig } from "../src/config.ts";
import { Core } from "../src/core.ts";
import { byRole, ROLES, roleOf } from "../src/messages.ts";
import { Settings } from "../src/settings.ts";
import { z } from "zod";
import { eventually, startCore, startServer, tempDir } from "./helpers.ts";
import { body, extension, idOf, install, met, publish, twoDevices } from "./mail.ts";

const SETTINGS: ExtensionManifest["settings"] = {
  language: { type: "enum", options: ["en", "zh"], default: "en" },
  limit: { type: "number", default: 10 },
  signature: { type: "string" },
  program: { type: "string", default: "mail", perDevice: true },
};
/** Every part says which settings it sees. */
const SEES = `
  const seen = async () => JSON.stringify({
    language: await ctx.settings.get("language"), limit: await ctx.settings.get("limit"),
    signature: await ctx.settings.get("signature"), program: await ctx.settings.get("program"),
  });`;
const COLLECTOR = `
import { defineCollector } from "@sowuu/sdk";
export default defineCollector((ctx) => {${SEES}
  ctx.source({
    id: "inbox", title: "Inbox", interval: 3600, relation: "own", writes: "mail",
    async changes() { return { items: [{ id: ctx.device.slug, version: await seen() }] }; },
    async fetch({ version }) { return { title: "Mail", body: version }; },
  });
});`;
const TYPES = `
import { defineTypes } from "@sowuu/sdk";
export default defineTypes((ctx) => {${SEES}
  ctx.type({ id: "note-to-self", title: "Note", create: {
    input: {}, async run() { return { title: "Note", body: await seen() }; },
  } });
});`;
const shape = {
  collector: COLLECTOR,
  types: TYPES,
  owns: ["mail", "note-to-self"],
  settings: SETTINGS,
};

const values = (core: Core) => extension(core)?.settings.values;
const configure = (core: Core, change: Record<string, string | number | null>) =>
  core.configureExtension({ id: "mail", values: change });
/** What the part that runs on every device sees. */
async function seenByTypes(core: Core): Promise<unknown> {
  const { uri } = await core.act({ target: "note-to-self", action: "create", input: {} });
  return JSON.parse(core.read({ uri })!.body);
}
async function seenBySource(core: Core): Promise<unknown> {
  const [subscription] = core.listSubscriptions();
  await core.runSubscription({ id: subscription!.id });
  return JSON.parse(body(core, `mail/${core.store.device.slug}`)!);
}

test("all parts of an extension see what the user has set, and defaults otherwise", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  await install(core, publish(dir, shape));
  await core.subscribe({ extension: "mail", source: "inbox" });
  const defaults = { language: "en", limit: 10, program: "mail" };
  expect(values(core)).toEqual(defaults);
  expect(await seenBySource(core)).toEqual(defaults);
  expect(await seenByTypes(core)).toEqual(defaults);

  const info = await configure(core, {
    language: "zh",
    limit: "25",
    signature: "W",
    program: "/m",
  });
  const chosen = { language: "zh", limit: 25, signature: "W", program: "/m" };
  expect(info).toMatchObject({ state: "ready", settings: { values: chosen } });
  expect(await seenBySource(core)).toEqual(chosen);
  expect(await seenByTypes(core)).toEqual(chosen);

  // One wrong value, and nothing of the change applies.
  await expect(configure(core, { limit: 5, language: "fr" })).rejects.toThrow('"language" must be');
  await expect(configure(core, { color: "red" })).rejects.toThrow("Unknown input: color");
  await expect(core.configureExtension({ id: "none", values: {} })).rejects.toThrow("No extension");
  expect(values(core)).toEqual(chosen);

  await configure(core, { language: "", signature: null, program: "" });
  expect(values(core)).toEqual({ ...defaults, limit: 25 });

  // They are no content, and survive a restart.
  expect(core.list({ prefix: "" }).filter((r) => r.uri.includes("system"))).toEqual([]);
  await core.extensions.restart();
  expect(values(core)).toEqual({ ...defaults, limit: 25 });
  expect(await seenByTypes(core)).toEqual({ ...defaults, limit: 25 });
});

test("settings follow the user to other devices, except those of a single device", async () => {
  const dir = tempDir();
  const { laptop, server, join: connect } = await twoDevices(dir);
  await install(laptop, publish(dir, shape));
  await configure(laptop, { language: "zh", program: "/laptop" });
  await connect();
  await met(laptop, server);
  await eventually(() => {
    expect(extension(server)?.state).toBe("ready");
    expect(values(server)).toEqual({ language: "zh", limit: 10, program: "mail" });
  });
  // The process there has read them already, and gets the next change all the same.
  expect(await seenByTypes(server)).toMatchObject({ language: "zh", program: "mail" });
  await configure(server, { program: "/server" });
  await configure(laptop, { language: "en", signature: "W" });
  const expected = { language: "en", limit: 10, signature: "W", program: "/server" };
  await eventually(() => expect(values(server)).toEqual(expected));
  // Right away, while the extension is being loaded again because of the change.
  expect(await seenByTypes(server)).toEqual(expected);
  expect(values(laptop)).toMatchObject({ program: "/laptop" });
});

test("two devices that change different settings at the same time keep both", async () => {
  const dir = tempDir();
  const { laptop, server, join: connect } = await twoDevices(dir);
  await install(laptop, publish(dir, shape));
  await connect();
  await eventually(() => expect(extension(server)?.state).toBe("ready"));
  // Neither knows of the other's change when it stores its own.
  await Promise.all([configure(laptop, { language: "zh" }), configure(server, { limit: 99 })]);
  await eventually(() => {
    const both = { language: "zh", limit: 99, program: "mail" };
    expect(values(laptop)).toEqual(both);
    expect(values(server)).toEqual(both);
  });
  // Now with a common past, and one of them goes back to the default.
  await Promise.all([configure(laptop, { limit: "" }), configure(server, { signature: "W" })]);
  await eventually(() => {
    const both = { language: "zh", limit: 10, signature: "W", program: "mail" };
    expect(values(laptop)).toEqual(both);
    expect(values(server)).toEqual(both);
  });
  for (const core of [laptop, server]) expect(core.status().conflicts).toEqual([]);
});

test("another version of an extension neither trips over old settings nor drops new ones", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  const source = publish(dir, shape);
  await install(core, source);
  await configure(core, { language: "zh", limit: 25 });
  // As if a device with a newer version had set something.
  const rows = new Settings(core.store, "extension-settings", z.record(z.string(), z.json()));
  rows.set("mail", { ...rows.get("mail"), later: "kept" });

  const settings = {
    ...SETTINGS,
    language: { type: "enum", options: ["en", "de"], default: "de" },
  };
  publish(dir, { ...shape, settings: settings as ExtensionManifest["settings"] });
  await install(core, source);
  expect(values(core)).toEqual({ language: "de", limit: 25, program: "mail" });
  await configure(core, { limit: 30 });
  expect(values(core)).toMatchObject({ limit: 30 });
  expect(rows.get("mail")).toEqual({ language: "zh", limit: 30, later: "kept" });
});

test("mistakes in the settings of a manifest are found before the installation", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  const inspect = (settings: object) =>
    core.inspectExtension({
      source: publish(dir, { ...shape, settings: settings as ExtensionManifest["settings"] }),
    });
  await expect(inspect({ a: { type: "colour" } })).rejects.toThrow("sowuu.settings.a.type");
  await expect(inspect({ a: { type: "enum" } })).rejects.toThrow("An enum needs `options`");
  await expect(inspect({ a: { type: "number", default: "x" } })).rejects.toThrow(
    "must be a number",
  );
  await expect(inspect({ "a=b": { type: "string" } })).rejects.toThrow("sowuu.settings");
  // Written as text, as on the command line.
  await install(
    core,
    publish(dir, {
      ...shape,
      settings: { a: { type: "boolean", default: "false" }, b: { type: "list", default: "x, y" } },
    }),
  );
  expect(values(core)).toEqual({ a: false, b: ["x", "y"] });
  // Code that asks for a setting which the manifest does not have.
  await install(core, publish(dir, { ...shape, settings: {} }));
  await expect(seenByTypes(core)).rejects.toThrow('The manifest has no setting "language"');
});

test("an action that runs while a setting changes is finished, and only once", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  const collector = `
import { defineCollector } from "@sowuu/sdk";
import { appendFileSync, existsSync } from "node:fs";
export default defineCollector((ctx) => ctx.action("mail", "send", { title: "Send", async run() {
  appendFileSync(DIR + "/outbox", "begin ");
  while (!existsSync(DIR + "/go")) await new Promise((r) => setTimeout(r, 20));
  appendFileSync(DIR + "/outbox", "end ");
  return { message: String(await ctx.settings.get("language")) };
} }));`;
  const types = `
import { defineTypes } from "@sowuu/sdk";
export default defineTypes((ctx) => ctx.type({ id: "mail", title: "Mail", create: {
  input: {}, run: () => ({ title: "Mail", body: "" }),
} }));`;
  await install(core, publish(dir, { ...shape, collector, types, owns: ["mail"] }));
  const { uri } = await core.act({ target: "mail", action: "create" });
  const outbox = () => fs.readFileSync(join(dir, "outbox"), "utf8");
  const sending = core.act({ target: uri, action: "send" });
  await eventually(() => expect(outbox()).toBe("begin "));
  expect(await configure(core, { language: "zh" })).toMatchObject({ state: "ready" });
  // The new one works already.
  await core.act({ target: "mail", action: "create" });
  fs.writeFileSync(join(dir, "go"), "");
  expect(await sending).toMatchObject({ message: "zh" });
  expect(outbox()).toBe("begin end ");
});

test("a setting can change while another one that is required has no value here", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "server");
  const settings: ExtensionManifest["settings"] = {
    path: { type: "string", required: true, perDevice: true },
    language: { type: "string", default: "en" },
  };
  await install(core, publish(dir, { ...shape, settings }));
  await configure(core, { language: "zh" });
  await configure(core, { path: "/a" });
  await expect(configure(core, { path: "" })).rejects.toThrow('"path" is required');
  expect(values(core)).toEqual({ language: "zh", path: "/a" });
});

test("a processor that is removed while it works writes nothing, and starts over later", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  const collector = `
import { defineCollector } from "@sowuu/sdk";
import { appendFileSync, existsSync } from "node:fs";
export default defineCollector((ctx) => ctx.processor({ id: "copy", title: "Copy", watches: ["note"],
  async run({ changed }) {
    appendFileSync(DIR + "/given", changed.length + " ");
    while (!existsSync(DIR + "/go")) await new Promise((r) => setTimeout(r, 20));
    return changed.map((c) => ({ path: "mail/copy", title: "Copy", body: c.title }));
  } }));`;
  const source = publish(dir, { ...shape, collector });
  await install(core, source);
  core.write({ uri: "sowuu://personal/note/one", files: { "index.md": "# One\n" } });
  const given = () => fs.readFileSync(join(dir, "given"), "utf8");
  await eventually(() => expect(given()).toBe("1 "));
  await core.removeExtension({ id: "mail" });
  fs.writeFileSync(join(dir, "go"), "");
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(body(core, "mail/copy")).toBeUndefined();
  await install(core, source);
  await eventually(() => expect(body(core, "mail/copy")).toBe("One\n"));
  expect(given()).toBe("1 1 ");
});

const isAlive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
test("no process of an extension outlives Sowuu, even a busy one that was just replaced", async () => {
  const dir = tempDir();
  const home = join(dir, "laptop");
  createConfig(home, { root: join(dir, "context"), name: "laptop" });
  const core = new Core(home);
  await core.start();
  const collector = `
import { defineCollector } from "@sowuu/sdk";
import { writeFileSync } from "node:fs";
export default defineCollector((ctx) => ctx.source({
  id: "inbox", title: "Inbox", interval: 3600, relation: "own", writes: "mail",
  async changes() {
    writeFileSync(DIR + "/busy", String(process.pid));
    // It does not notice that it was cancelled.
    for (;;);
  },
  async fetch() { return null; },
}));`;
  await install(core, publish(dir, { ...shape, collector }));
  await core.subscribe({ extension: "mail", source: "inbox" });
  const busy = () => Number(fs.readFileSync(join(dir, "busy"), "utf8"));
  await eventually(() => expect(busy()).toBeGreaterThan(0));
  const first = busy();
  onTestFinished(() => {
    for (const pid of [first, busy()]) if (isAlive(pid)) process.kill(pid, "SIGKILL");
  });
  expect(isAlive(first)).toBe(true);
  await configure(core, { limit: 5 });
  await core.stop();
  expect([isAlive(first), isAlive(busy())]).toEqual([false, false]);
});

/** Pages through the items of a file and remembers where it stopped. */
const PAGED = `
import { defineCollector } from "@sowuu/sdk";
import { appendFileSync, readFileSync } from "node:fs";
export default defineCollector((ctx) => {
  const source = (id, writes, perDevice) => ctx.source({
    id, title: id, interval: 3600, relation: "own", writes, perDevice,
    params: { folder: { type: "string", required: true }, short: { type: "boolean", default: false }, hour: { type: "number", default: 8, keepsCursor: true } },
    async changes({ params, cursor }) {
      const items = readFileSync(DIR + "/" + params.folder, "utf8").trim().split("\\n");
      appendFileSync(DIR + "/asked", ctx.device.slug + " " + params.folder + " " + (cursor ?? 0) + "\\n");
      const own = perDevice ? ctx.device.slug + "/" : "";
      return { items: items.slice(cursor ?? 0).map((i) => ({ id: own + i, version: "1" })), cursor: items.length };
    },
    async fetch({ id, params }) { return { title: id, body: params.short ? "short" : "long" }; },
  });
  source("inbox", "mail", false);
  source("sent", "sent", true);
});`;
const names = (core: Core, prefix: string) =>
  core
    .list({ prefix })
    .map((r) => r.uri.split("/").at(-1))
    .toSorted((a, b) => (a! < b! ? -1 : 1));

test("a subscription with other parameters starts from the beginning, on whichever device", async () => {
  const dir = tempDir();
  fs.writeFileSync(join(dir, "work"), "a\nb\nc\n");
  fs.writeFileSync(join(dir, "home"), "x\ny\n");
  const { laptop, server, join: connect } = await twoDevices(dir);
  await install(laptop, publish(dir, { collector: PAGED }));
  await connect();
  await met(laptop, server);
  await eventually(() => expect(extension(server)?.state).toBe("ready"));
  const { id } = await laptop.subscribe({
    extension: "mail",
    source: "inbox",
    params: { folder: "work" },
    devices: [idOf(server)],
  });
  await eventually(() => expect(names(laptop, "mail")).toEqual(["a", "b", "c"]));

  // The cursor is 3 there, beyond everything that the other folder has.
  const { id: other } = await laptop.subscribe({
    extension: "mail",
    source: "inbox",
    params: { folder: "elsewhere" },
    devices: [idOf(server)],
  });
  const update = (params: Record<string, string | null>) => () =>
    laptop.updateSubscription({ id, params });
  expect(update({ folder: "" })).toThrow('"folder" is required');
  expect(update({ size: "1" })).toThrow("Unknown input: size");
  expect(update({ folder: "elsewhere" })).toThrow("already added");
  await laptop.unsubscribe({ id: other });
  update({ folder: "home", short: "true" })();
  // Without waiting for the next check, which is an hour away.
  await eventually(() => {
    expect(names(laptop, "mail")).toEqual(["a", "b", "c", "x", "y"]);
    expect(body(laptop, "mail/x")).toBe("short\n");
  });

  // The same values again change nothing, and ask nobody.
  const asked = () => fs.readFileSync(join(dir, "asked"), "utf8");
  const before = asked();
  update({ folder: "home" })();
  update({ short: "true" })();
  await new Promise((resolve) => setTimeout(resolve, 800));
  expect(asked()).toBe(before);
  expect(laptop.listSubscriptions()).toHaveLength(1);
});

test("a parameter that does not change what a source offers leaves its position", async () => {
  const dir = tempDir();
  fs.writeFileSync(join(dir, "work"), "a\nb\n");
  const core = await startCore(dir, "laptop");
  await install(core, publish(dir, { collector: PAGED }));
  const params = { folder: "work" };
  const { id } = await core.subscribe({ extension: "mail", source: "inbox", params });
  await eventually(() => expect(names(core, "mail")).toEqual(["a", "b"]));
  const asked = () => fs.readFileSync(join(dir, "asked"), "utf8").trim().split("\n");
  // It is asked again at once, and not in an hour.
  core.updateSubscription({ id, params: { hour: "7" } });
  await eventually(() => expect(asked()).toEqual(["laptop work 0", "laptop work 2"]));
  // Together with one that does, it starts over, also if nobody collected in between.
  core.updateSubscription({ id, enabled: false });
  core.updateSubscription({ id, params: { hour: "6" } });
  core.updateSubscription({ id, params: { short: "true" } });
  core.updateSubscription({ id, enabled: true });
  await eventually(() => expect(asked().at(-1)).toBe("laptop work 0"));
});

test("a stored parameter from an older version whose type changed does not block other edits", async () => {
  const dir = tempDir();
  fs.writeFileSync(join(dir, "work"), "a\n");
  const core = await startCore(dir, "laptop");
  await install(core, publish(dir, { collector: PAGED }));
  const { id } = await core.subscribe({
    extension: "mail",
    source: "inbox",
    params: { folder: "work" },
  });
  // As when an extension turns an optional list parameter into text.
  const path = `personal/system/subscription/${id}`;
  const row = core.store.list("personal/system/subscription", { system: true })[0]!;
  core.store.put(
    path,
    {
      "index.md": `---\n${Object.entries({
        ...row.meta,
        params: { folder: "work", short: ["old"] },
      })
        .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
        .join("\n")}\n---\n`,
    },
    { kind: "system" },
  );
  core.updateSubscription({ id, params: { hour: "9" } });
  expect(core.listSubscriptions().find((s) => s.id === id)?.params).toMatchObject({
    folder: "work",
    hour: 9,
    short: false,
  });
});

test("a cursor from before Sowuu noted the parameters is not used for others", async () => {
  const dir = tempDir();
  fs.writeFileSync(join(dir, "work"), "a\nb\nc\n");
  fs.writeFileSync(join(dir, "home"), "x\ny\n");
  const core = await startCore(dir, "laptop");
  await install(core, publish(dir, { collector: PAGED }));
  const params = { folder: "work" };
  const { id } = await core.subscribe({ extension: "mail", source: "inbox", params });
  await eventually(() => expect(names(core, "mail")).toEqual(["a", "b", "c"]));
  core.updateSubscription({ id, enabled: false });
  core.store.db.setKv(`params:${id}`, undefined);
  core.updateSubscription({ id, params: { folder: "home" } });
  core.updateSubscription({ id, enabled: true });
  await core.runSubscription({ id });
  expect(names(core, "mail")).toEqual(["a", "b", "c", "x", "y"]);
});

test("changing what every device collects changes both entries that count as one", async () => {
  const dir = tempDir();
  fs.writeFileSync(join(dir, "work"), "a\n");
  fs.writeFileSync(join(dir, "home"), "x\n");
  const [laptop, server] = await Promise.all([startCore(dir, "laptop"), startCore(dir, "server")]);
  const source = publish(dir, { collector: PAGED });
  const sent = { extension: "mail", source: "sent", params: { folder: "work" } };
  // Each subscribes before they know each other.
  for (const core of [laptop, server]) {
    await install(core, source);
    await core.subscribe(sent);
  }
  await laptop.connect(await startServer(dir, "sync"));
  await server.join({ invite: await laptop.invite() });
  await met(laptop, server);
  const all = (core: Core) =>
    core.store.list("personal/system/subscription", { system: true }).length;
  await eventually(() => {
    expect([all(laptop), all(server)]).toEqual([2, 2]);
    expect(laptop.listSubscriptions()).toHaveLength(1);
    // A device that has not collected the old folder yet would never do it.
    for (const core of [laptop, server]) expect(names(core, "sent")).toEqual(["a", "a"]);
  });
  const [shown] = laptop.listSubscriptions();
  laptop.updateSubscription({ id: shown!.id, params: { folder: "home" } });
  await eventually(() => {
    for (const core of [laptop, server]) {
      expect(core.listSubscriptions().map((s) => s.params.folder)).toEqual(["home"]);
      expect(names(core, "sent")).toEqual(["a", "a", "x", "x"]);
    }
  });
});

/** Collects the names in a directory, which is another one on each device. */
const FOLDERS = `
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defineCollector } from "@sowuu/sdk";
export default defineCollector((ctx) => {
  const source = (id, writes, perDevice, required) => ctx.source({
    id, title: id, interval: 3600, relation: "own", writes, perDevice,
    params: {
      folder: { type: "string", label: "Folder", perDevice: true, required, ...(!required && { default: "usual" }) },
      short: { type: "boolean", default: false },
    },
    async changes({ params }) {
      const file = join(DIR, params.folder);
      const names = existsSync(file) ? readFileSync(file, "utf8").match(/\\w+/g) : [];
      return { items: names.map((n) => ({ id: perDevice ? ctx.device.slug + "/" + n : n, version: "1" })) };
    },
    async fetch({ id, params }) { return { title: id, body: params.folder + " " + params.short }; },
  });
  source("sent", "sent", true, false);
  source("inbox", "mail", false, true);
});`;
const folders = (dir: string) => {
  for (const name of ["usual", "a", "b", "c"]) fs.writeFileSync(join(dir, name), `${name}1`);
};
const paths = (core: Core, prefix: string) =>
  new Set(core.list({ prefix }).map((r) => r.uri.split(`/${prefix}/`)[1]));
/** What applies on each device, as `core` shows it. */
const chosen = (core: Core, source = "sent") =>
  Object.fromEntries(
    core
      .listSubscriptions()
      .find((s) => s.source === source)!
      .collectors.map(({ name, params }) => [name, params.folder]),
  );

test("a parameter of each device is seen and changed everywhere, and applies only there", async () => {
  const dir = tempDir();
  folders(dir);
  const [laptop, server] = await Promise.all([startCore(dir, "laptop"), startCore(dir, "server")]);
  const source = publish(dir, { collector: FOLDERS });
  // Both chose something before they knew each other, so there are two entries for the same thing.
  for (const [core, folder] of [
    [laptop, "a"],
    [server, "b"],
  ] as const) {
    await install(core, source);
    await core.subscribe({ extension: "mail", source: "sent", params: { folder } });
  }
  await laptop.connect(await startServer(dir, "sync"));
  await server.join({ invite: await laptop.invite() });
  await met(laptop, server);
  await eventually(() => {
    for (const core of [laptop, server]) {
      expect(core.listSubscriptions()).toMatchObject([{ params: { short: false } }]);
      expect(chosen(core)).toEqual({ laptop: "a", server: "b" });
      expect(paths(core, "sent")).toEqual(new Set(["laptop/a1", "server/b1"]));
    }
  });
  const { id } = laptop.listSubscriptions()[0]!;
  const folder = (value: string) => ({ [idOf(server)]: { folder: value } });
  laptop.updateSubscription({ id, deviceParams: folder("c") });
  await eventually(() => {
    expect(chosen(server)).toEqual({ laptop: "a", server: "c" });
    expect(paths(laptop, "sent")).toEqual(new Set(["laptop/a1", "server/b1", "server/c1"]));
  });
  // A change for all removes the second entry, and what was chosen for single devices stays.
  laptop.updateSubscription({ id, params: { short: true } });
  await eventually(() => {
    for (const core of [laptop, server]) {
      expect(core.listSubscriptions()).toMatchObject([{ params: { short: true } }]);
      expect(core.store.list("personal/system/subscription", { system: true })).toHaveLength(1);
      expect(chosen(core)).toEqual({ laptop: "a", server: "c" });
    }
  });
  server.updateSubscription({ id, params: { folder: "" } });
  await eventually(() => expect(chosen(laptop)).toEqual({ laptop: "a", server: "usual" }));

  const wrong = (deviceParams: Record<string, Record<string, string>>) => () =>
    laptop.updateSubscription({ id, deviceParams });
  expect(wrong({ nobody: { folder: "a" } })).toThrow('no device "nobody"');
  expect(wrong({ [idOf(server)]: { short: "true" } })).toThrow("the same on all devices");
  expect(wrong({ [idOf(server)]: { size: "1" } })).toThrow("Unknown input: size");

  await laptop.revoke({ device: idOf(server) });
  await laptop.unsubscribe({ id });
  const left = laptop.store.list("personal/system/subscription-device", { system: true });
  expect(left).toEqual([]);
});

test("a value from when all devices shared it applies until a device gets its own", async () => {
  const dir = tempDir();
  folders(dir);
  const core = await startCore(dir, "laptop");
  await install(core, publish(dir, { collector: FOLDERS }));
  const { id } = await core.subscribe({ extension: "mail", source: "sent" });
  expect(chosen(core)).toEqual({ laptop: "usual" });
  await eventually(() => expect(paths(core, "sent")).toEqual(new Set(["laptop/usual1"])));
  // As Sowuu 0.6 wrote it.
  const rows = new Settings(core.store, "subscription", z.record(z.string(), z.json()));
  rows.set(id, { ...rows.get(id), params: { folder: "a", short: false } });
  await eventually(() => {
    expect(chosen(core)).toEqual({ laptop: "a" });
    expect(paths(core, "sent")).toEqual(new Set(["laptop/usual1", "laptop/a1"]));
  });
  core.updateSubscription({ id, params: { short: "true" } });
  expect(chosen(core)).toEqual({ laptop: "a" });
  // The default, although the old value is still there for the other devices.
  core.updateSubscription({ id, params: { folder: "" } });
  expect(chosen(core)).toEqual({ laptop: "usual" });
  expect(rows.get(id)?.params).toEqual({ folder: "a", short: true });
});

test("values of single devices survive an older Sowuu, and offline changes on both sides", async () => {
  const dir = tempDir();
  folders(dir);
  const [laptop, server] = await Promise.all([startCore(dir, "laptop"), startCore(dir, "server")]);
  const source = publish(dir, { collector: FOLDERS });
  for (const core of [laptop, server]) await install(core, source);
  const { id: one } = await laptop.subscribe({ extension: "mail", source: "sent" });
  await server.subscribe({ extension: "mail", source: "sent", params: { folder: "b" } });
  // Sowuu 0.6 stored the default too. That is no other choice.
  const rows = (core: Core) =>
    new Settings(core.store, "subscription", z.record(z.string(), z.json()));
  rows(laptop).set(one, { ...rows(laptop).get(one), params: { folder: "usual", short: false } });
  await laptop.connect(await startServer(dir, "sync"));
  await server.join({ invite: await laptop.invite() });
  await met(laptop, server);
  const agree = (expected: object) =>
    eventually(() => {
      for (const core of [laptop, server]) {
        expect(core.listSubscriptions()).toHaveLength(1);
        expect(chosen(core)).toEqual(expected);
      }
    });
  await agree({ laptop: "usual", server: "b" });
  // They can agree on the settings while the server still collects.
  await eventually(() =>
    expect(paths(laptop, "sent")).toEqual(new Set(["laptop/usual1", "server/b1"])),
  );

  // The server is away. Here somebody changes what counts for all, and there its own value.
  const invite = await laptop.invite();
  await server.disconnect();
  const { id } = laptop.listSubscriptions()[0]!;
  laptop.updateSubscription({ id, params: { short: true } });
  server.updateSubscription({ id: server.listSubscriptions()[0]!.id, params: { folder: "c" } });
  await server.join({ invite });
  await met(laptop, server);
  await agree({ laptop: "usual", server: "c" });

  // An older Sowuu knows nothing of these values when it changes or removes a subscription.
  laptop.updateSubscription({ id, deviceParams: { [idOf(laptop)]: { folder: "a" } } });
  await agree({ laptop: "a", server: "c" });
  const row = rows(laptop).get(id)!;
  for (const old of rows(laptop).all().keys()) rows(laptop).delete(old);
  rows(laptop).set("fromolder", { ...row, params: { folder: "usual", short: false } });
  await agree({ laptop: "a", server: "c" });
  rows(laptop).delete("fromolder");
  await eventually(() => expect(server.listSubscriptions()).toEqual([]));
  await laptop.subscribe({ extension: "mail", source: "sent" });
  await agree({ laptop: "usual", server: "usual" });
});

test("a second subscription does not silently replace the value of a device", async () => {
  const dir = tempDir();
  folders(dir);
  const core = await startCore(dir, "laptop");
  await install(core, publish(dir, { collector: FOLDERS }));
  const add = (source: string, folder: string) =>
    core.subscribe({ extension: "mail", source, params: { folder } });
  for (const source of ["inbox", "sent"]) {
    const { id } = await add(source, "a");
    await expect(add(source, "b")).rejects.toThrow(`auto set ${id}`);
    expect((await add(source, "a")).id).toBe(id);
    expect(chosen(core, source)).toEqual({ laptop: "a" });
  }
});

test("a device that lacks a required value of its own says so, and another one can enter it", async () => {
  const dir = tempDir();
  folders(dir);
  const { laptop, server, join: connect } = await twoDevices(dir);
  await install(laptop, publish(dir, { collector: FOLDERS }));
  await connect();
  await met(laptop, server);
  await eventually(() => expect(extension(server)?.state).toBe("ready"));
  const { id } = await laptop.subscribe({
    extension: "mail",
    source: "inbox",
    params: { folder: "a" },
  });
  await eventually(() => expect(paths(laptop, "mail")).toEqual(new Set(["a1"])));
  laptop.updateSubscription({ id, devices: [idOf(server)] });
  const trouble = () =>
    laptop.listSubscriptions()[0]!.collectors.find(({ here }) => !here)?.trouble;
  await eventually(() =>
    expect(trouble()).toMatchObject({
      kind: "unavailable",
      message: expect.stringContaining(`auto set ${id} folder=… --for "server"`) as string,
    }),
  );
  laptop.updateSubscription({ id, deviceParams: { [idOf(server)]: { folder: "b" } } });
  await eventually(() => {
    expect(paths(laptop, "mail")).toEqual(new Set(["a1", "b1"]));
    expect(trouble()).toBeNull();
    expect(chosen(laptop, "inbox")).toEqual({ server: "b" });
  });
  // It would be stored here and do nothing.
  expect(() => laptop.updateSubscription({ id, params: { folder: "c" } })).toThrow(
    "does not collect it",
  );
});

test("content that each device has for itself says where it is from", async () => {
  const dir = tempDir();
  folders(dir);
  const { laptop, server, join: connect } = await twoDevices(dir);
  await install(laptop, publish(dir, { collector: FOLDERS }));
  await laptop.subscribe({ extension: "mail", source: "sent" });
  await connect();
  await met(laptop, server);
  await eventually(() => {
    const from = laptop.list({ prefix: "sent" }).map((r) => r.meta.device);
    expect(new Set(from)).toEqual(new Set(["laptop", "server"]));
  });
  server.configure({ name: "Home" });
  await eventually(() =>
    expect(laptop.status().devices).toMatchObject([
      { name: "laptop", slug: "laptop" },
      { name: "Home", slug: "server" },
    ]),
  );
});

test("extensions cannot read what Sowuu keeps for itself as content", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  await install(core, publish(dir, shape));
  await configure(core, { language: "zh" });
  const address = "personal/system/extension-settings/mail";
  expect(core.store.list(address, { system: true })).toHaveLength(1);
  expect(core.read({ uri: address })).toBeNull();
  const { host } = await core.extensions.whenReady("mail");
  expect(host.read(`sowuu://${address}`)).toBeNull();
});

test("multi-line parameter values never enter a source label, and a missing extension is not said to bring content in", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  core.store.put(
    "personal/system/subscription/missing1",
    {
      "index.md": `---\n${Object.entries({
        extension: "gone-ext",
        source: "runner",
        params: {
          schedule: "08:00",
          notes: "Line one\n\nLine two",
          windows: "Line one\r\nLine two",
        },
        devices: [core.store.device.id],
        enabled: true,
        interval: 300,
        relation: "own",
      })
        .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
        .join("\n")}\n---\n`,
    },
    { kind: "system" },
  );
  const sub = core.listSubscriptions().find((s) => s.id === "missing1")!;
  expect(sub.blocked).toBe("missing");
  expect(sub.values).toEqual(["08:00"]);
  expect(core.status().needs.find((n) => n.id === "missing1")?.values).toEqual(["08:00"]);
  expect(roleOf(sub)).toBe(ROLES.missing);
  const groups = byRole([sub]);
  expect(groups.find((g) => g.title === ROLES.content.title)?.items).toEqual([]);
  expect(groups.find((g) => g.title === ROLES.missing.title)?.items.map((s) => s.id)).toEqual([
    "missing1",
  ]);
  // A missing notifier still stays under Messages to you.
  expect(roleOf({ notifies: true, startsAgent: false, blocked: "missing" })).toBe(ROLES.message);
});
