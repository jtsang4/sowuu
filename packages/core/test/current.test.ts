import * as fs from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { Core } from "../src/core.ts";
import { TROUBLES } from "../src/messages.ts";
import { DeviceReports } from "../src/reports.ts";
import { unseenLines } from "../src/messages.ts";
import type { DeviceReport } from "../src/reports.ts";
import { eventually, openStore, read, savedEdits, startCore, tempDir, write } from "./helpers.ts";
import { extension, idOf, install, met, publish, twoDevices } from "./mail.ts";

/** Each device has its own instrument. It says only once that something is gone, as many services do. */
const COLLECTOR = `
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { defineCollector } from "@sowuu/sdk";
export default defineCollector((ctx) => ctx.source({
  id: "scale", title: "Scale", interval: 3600, relation: "own", writes: "mail",
  params: { place: { type: "string", default: "meadow" } },
  async changes({ params, cursor }) {
    let all;
    try {
      all = JSON.parse(readFileSync(join(DIR, ctx.device.slug + "." + params.place), "utf8"));
    } catch {
      throw new Error("The scale did not answer");
    }
    const ids = Object.keys(all);
    const deleted = (cursor ?? []).filter((id) => !ids.includes(id));
    return { items: ids.map((id) => ({ id, version: all[id] })), deleted, cursor: ids };
  },
  async fetch({ id, version, stored }) {
    return { title: id, body: version, meta: { ...stored?.meta, ...(id === "own" && { gone: "at its source" }) } };
  },
}));`;
const SCALE = { extension: "mail", source: "scale" };
const FAILED = { kind: "error", message: "The scale did not answer" };
const says = (dir: string, device: string, items: object | null, place = "meadow") => {
  const file = join(dir, `${device}.${place}`);
  if (items) fs.writeFileSync(file, JSON.stringify(items));
  else fs.rmSync(file);
};
const old = (core: Core, ...ids: string[]) =>
  core.outdated({ uris: ids.map((id) => `sowuu://personal/mail/${id}`) }).sources;
const stateOf = (core: Core, id: string) =>
  core.listSubscriptions().find((s) => s.id === id)!.state;
const fails = (core: Core, id: string) =>
  expect(core.runSubscription({ id })).rejects.toThrow("The scale did not answer");

test("the file and the list say what is gone at its source, once, until it is back", async () => {
  const dir = tempDir();
  says(dir, "laptop", { a: "Saturday", b: "Sunday", own: "x" });
  const core = await startCore(dir, "laptop");
  await install(core, publish(dir, { collector: COLLECTOR }));
  const { id } = await core.subscribe(SCALE);
  await core.runSubscription({ id });
  const index = () => read(core.store, "personal/mail/a/index.md");
  const line = async (item: string) => {
    await eventually(() => expect(read(core.store, "personal/mail/LIST.md")).toContain("[a]"));
    core.store.flush();
    return read(core.store, "personal/mail/LIST.md")!
      .split("\n")
      .find((l) => l.startsWith(`- [${item}]`));
  };
  const before = index();
  expect(before).not.toContain("gone");
  const original = core.store.head("personal/mail/a")!.files;
  const own = () => core.read({ uri: "sowuu://personal/mail/own" })?.meta;
  expect(own()?.gone).toBe("at its source");

  says(dir, "laptop", { b: "Sunday" });
  await core.runSubscription({ id });
  expect(index()).toBe("---\n# gone at its source\ntitle: a\n---\nSaturday\n");
  expect(core.store.head("personal/mail/a")!.files).toEqual(original);
  expect(core.read({ uri: "sowuu://personal/mail/a" })?.meta).toEqual({ title: "a" });
  expect(await line("a")).toContain("gone at its source");
  expect(await line("b")).not.toContain("gone");
  expect(core.search({ query: "Saturday" })).toMatchObject([{ gone: true }]);
  const { changes } = core.changes({ prefix: "mail" });
  expect(changes.filter((r) => r.gone).map((r) => r.title)).toEqual(["own", "a"]);
  expect(read(core.store, "personal/mail/own/index.md")).toContain("# gone at its source");
  expect(own()?.gone).toBe("at its source");

  // Further checks change nothing, or each one would be synced.
  const { revision } = core.read({ uri: "sowuu://personal/mail/a" })!;
  await core.runSubscription({ id });
  await core.runSubscription({ id });
  expect(core.read({ uri: "sowuu://personal/mail/a" })).toMatchObject({ revision });

  says(dir, "laptop", { a: "Saturday", b: "Sunday", own: "x" });
  await core.runSubscription({ id });
  expect(index()).toBe(before);
  expect(await line("a")).not.toContain("gone");
  expect(own()?.gone).toBe("at its source");

  // It is back with another text, and the extension passes on the fields that it had.
  says(dir, "laptop", { b: "Sunday" });
  await core.runSubscription({ id });
  says(dir, "laptop", { a: "Monday", b: "Sunday" });
  await core.runSubscription({ id });
  expect(index()).toBe("---\ntitle: a\n---\nMonday\n");
});

test("a receiver shows and clears the mark even when an older collector only changes the origin", async () => {
  const store = openStore(tempDir());
  const path = "personal/mail/a";
  const index = path + "/index.md";
  const origin = { extension: "mail", source: "scale" };
  const files = { "index.md": "# a\n" };
  const gone = store.put(path, files, {
    kind: "synced",
    origin: { ...origin, goneUpstream: true },
  });
  const marked = "---\n# gone at its source\n---\n# a\n";
  expect(read(store, index)).toBe(marked);
  // The unmarked file of an earlier installation.
  write(store, index, files["index.md"]);
  await store.scan();
  expect(read(store, index)).toBe(marked);
  store.collectGarbage();
  await store.scan();
  expect(store.head(path)?.id).toBe(gone.id);
  expect(store.notices()).toEqual([]);
  store.put(path, files, { kind: "synced", origin });
  expect(read(store, index)).toBe(files["index.md"]);
  expect(savedEdits(store)).toEqual({});

  store.markGone(path);
  write(store, index, "My own text");
  store.markGone(path, false);
  expect(Object.values(savedEdits(store))).toEqual(["My own text"]);
  expect(read(store, index)).toBe(files["index.md"]);
});

test("an omitted item stays put and a listed one is back even when fetching its new text fails", async () => {
  const dir = tempDir();
  says(dir, "laptop", { a: "Monday", b: "Tuesday" });
  const core = await startCore(dir, "laptop");
  const collector = COLLECTOR.replace(
    "!ids.includes(id)",
    "id === 'a' && !ids.includes(id)",
  ).replace(
    "return { title: id",
    "if (version === 'broken') throw new Error('No text'); return { title: id",
  );
  await install(core, publish(dir, { collector }));
  const { id } = await core.subscribe(SCALE);
  await core.runSubscription({ id });
  const item = (key: string) => core.read({ uri: `sowuu://personal/mail/${key}` })!;
  const before = item("b").revision;
  says(dir, "laptop", {});
  await core.runSubscription({ id });
  expect(item("a").gone).toBe(true);
  expect(item("b").revision).toBe(before);
  const since = stateOf(core, id).lastSuccess;

  says(dir, "laptop", { a: "broken", b: "Wednesday" });
  await expect(core.runSubscription({ id })).rejects.toThrow("No text");
  expect(item("a").gone).toBeUndefined();
  expect(item("a").body).toBe("Monday\n");
  expect(item("b").body).toBe("Wednesday\n");
  expect(old(core, "a", "b")).toMatchObject([{ kind: "error", since }]);
  says(dir, "laptop", { a: "Thursday" });
  await core.runSubscription({ id });
  expect(old(core, "a")).toEqual([]);
  expect(item("a").body).toBe("Thursday\n");
});

test("one failure is told to whoever asks, and only the second one needs the user", async () => {
  const dir = tempDir();
  says(dir, "laptop", { a: "41 kg" });
  const core = await startCore(dir, "laptop");
  await install(core, publish(dir, { collector: COLLECTOR }));
  const { id } = await core.subscribe(SCALE);
  const { lastSuccess: since } = await core.runSubscription({ id });
  expect(since).toEqual(expect.any(Number));
  write(core.store, "personal/note/mine/index.md", "# Mine\n");
  await core.scan();
  expect(old(core, "a")).toEqual([]);
  expect(core.status()).toMatchObject({ needs: [], retrying: [] });

  says(dir, "laptop", null);
  await fails(core, id);
  expect(stateOf(core, id)).toMatchObject({ lastSuccess: since, failures: 1 });
  const about = { title: "Scale", values: ["meadow"], device: null, since, ...FAILED };
  expect(core.status()).toMatchObject({ needs: [], retrying: [{ id, ...about }] });
  // Once, however many there are, and not for what nobody collected.
  const uris = ["mail/a", "mail/a", "note/mine"].map((path) => `sowuu://personal/${path}`);
  expect(core.outdated({ uris }).sources).toEqual([{ subscription: id, ...about }]);

  await fails(core, id);
  expect(core.status()).toMatchObject({ needs: [{ id, ...about }], retrying: [] });
  expect(old(core, "a")).toMatchObject([{ since }]);

  says(dir, "laptop", { a: "42 kg" });
  await core.runSubscription({ id });
  expect(old(core, "a")).toEqual([]);
  expect(core.status()).toMatchObject({ needs: [], retrying: [] });
});

test("a next step for a login that is missing is told only on that device", async () => {
  const dir = tempDir();
  says(dir, "laptop", { a: "41 kg" });
  const { laptop: core, server, join: connect } = await twoDevices(dir);
  const collector = COLLECTOR.replace(
    "{ defineCollector",
    "{ Unavailable, defineCollector",
  ).replace(
    'new Error("The scale did not answer")',
    'new Unavailable("Nobody is logged in", "sowuu skills mail")',
  );
  await install(core, publish(dir, { collector }));
  await connect();
  await met(core, server);
  const { id } = await core.subscribe(SCALE);
  await core.runSubscription({ id });
  says(dir, "laptop", null);
  await expect(core.runSubscription({ id })).rejects.toThrow("Nobody is logged in");
  const failure = { kind: "unavailable", message: "Nobody is logged in" };
  expect(core.status()).toMatchObject({ needs: [{ ...failure, hint: "sowuu skills mail" }] });
  await eventually(() =>
    expect(old(server, "a")).toMatchObject([
      { ...failure, hint: expect.stringContaining("sowuu auto ls") },
    ]),
  );
});

test("every device hears with what a source could go on, and approving it there is enough", async () => {
  const dir = tempDir();
  says(dir, "laptop", { a: "41 kg" }, "forest");
  const { laptop: core, server, join: connect } = await twoDevices(dir);
  const collector = COLLECTOR.replace(
    "{ defineCollector",
    "{ Unavailable, defineCollector",
  ).replace(
    'new Error("The scale did not answer")',
    `new Unavailable("The scale was moved", undefined, {
        place: readFileSync(join(DIR, "sign"), "utf8") })`,
  );
  const sign = (text: string) => fs.writeFileSync(join(dir, "sign"), text);
  sign("river");
  await install(core, publish(dir, { collector }));
  await connect();
  await met(core, server);
  const { id } = await core.subscribe(SCALE);
  const moved = { id, kind: "unavailable", message: "The scale was moved" };
  await expect(core.runSubscription({ id })).rejects.toThrow("The scale was moved");
  expect(core.status()).toMatchObject({ needs: [{ ...moved, offer: { place: "river" } }] });
  await eventually(() =>
    expect(server.status()).toMatchObject({ needs: [{ ...moved, offer: { place: "river" } }] }),
  );
  // Nothing else is new then, and the others must not show the old one.
  sign("forest");
  await expect(core.runSubscription({ id })).rejects.toThrow("The scale was moved");
  await eventually(() =>
    expect(server.status()).toMatchObject({ needs: [{ ...moved, offer: { place: "forest" } }] }),
  );
  // Nothing is taken over before somebody approves it.
  expect(core.listSubscriptions()).toMatchObject([{ params: { place: "meadow" } }]);
  server.updateSubscription({ id, params: { place: "forest" } });
  // The other device has not heard of it yet, and the person has nothing left to do.
  expect(server.status().needs).toEqual([]);
  await eventually(() => expect(core.status().needs).toEqual([]));
  expect(stateOf(core, id).offer).toBeUndefined();
  await eventually(() => expect(server.status().needs).toEqual([]));
  await eventually(() =>
    expect(core.read({ uri: "sowuu://personal/mail/a" })?.body).toContain("41 kg"),
  );
});

test("invalid, empty or per-device offers are ignored without hiding the message on other devices", async () => {
  const dir = tempDir();
  const { laptop: core, server, join: connect } = await twoDevices(dir);
  const collector = COLLECTOR.replace("{ defineCollector", "{ Unavailable, defineCollector")
    .replace(
      'params: { place: { type: "string", default: "meadow" } },',
      'params: { place: { type: "string", default: "meadow" }, count: { type: "number" }, local: { type: "string", perDevice: true } },',
    )
    .replace(
      'new Error("The scale did not answer")',
      'new Unavailable("Needs a look", undefined, JSON.parse(readFileSync(join(DIR, "offer"), "utf8")))',
    );
  const offer = (value: unknown) => fs.writeFileSync(join(dir, "offer"), JSON.stringify(value));
  await install(core, publish(dir, { collector }));
  await connect();
  await met(core, server);
  const { id } = await core.subscribe(SCALE);

  // Empty, unknown, or perDevice offers must never hide the trouble or offer broken approvals.
  for (const bad of [{}, { bogus: "x" }, { local: "here" }, { count: "not-a-number" }]) {
    offer(bad);
    await expect(core.runSubscription({ id })).rejects.toThrow("Needs a look");
    expect(core.status().needs[0]).toMatchObject({
      id,
      kind: "unavailable",
      message: "Needs a look",
    });
    expect(core.status().needs[0]?.offer).toBeUndefined();
  }
  await eventually(() =>
    expect(server.status().needs).toMatchObject([
      { id, kind: "unavailable", message: "Needs a look" },
    ]),
  );
  expect(server.status().needs[0]?.offer).toBeUndefined();

  // A valid offer is normalized so approving it clears the trouble on the approving device at once.
  offer({ count: "5" });
  await expect(core.runSubscription({ id })).rejects.toThrow("Needs a look");
  expect(core.status().needs[0]?.offer).toEqual({ count: 5 });
  await eventually(() => expect(server.status().needs[0]?.offer).toEqual({ count: 5 }));
  server.updateSubscription({ id, params: server.status().needs[0]!.offer });
  expect(server.status().needs).toEqual([]);
});

test("the repair hint stays on the collecting device and clears on recovery", async () => {
  const dir = tempDir();
  says(dir, "laptop", { a: "41 kg" });
  const { laptop: core, server, join: connect } = await twoDevices(dir);
  const collector = COLLECTOR.replace(
    "import { defineCollector",
    "import { SourceError, defineCollector",
  ).replace(
    'new Error("The scale did not answer")',
    'new SourceError("The scale did not answer", "sowuu skills mail")',
  );
  await install(core, publish(dir, { collector }));
  await connect();
  await met(core, server);
  const { id } = await core.subscribe(SCALE);
  await core.runSubscription({ id });
  says(dir, "laptop", null);
  await fails(core, id);
  const failure = { ...FAILED, kind: "agent", hint: "sowuu skills mail" };
  expect(old(core, "a")).toMatchObject([failure]);
  expect(core.status()).toMatchObject({ needs: [], retrying: [], forAgent: [failure] });
  await fails(core, id);
  expect(core.status()).toMatchObject({ needs: [], retrying: [], forAgent: [failure] });
  await eventually(() =>
    expect(old(server, "a")).toMatchObject([
      { ...FAILED, kind: "agent", hint: expect.stringContaining("sowuu auto ls") },
    ]),
  );
  // Synced in `quiet`, not `subscriptions`, so an older device does not alarm the person.
  expect(server.status()).toMatchObject({
    needs: [],
    forAgent: [{ id, device: "laptop", kind: "agent" }],
  });
  const report = server.store.list(`personal/system/device/${core.status().device.id}`, {
    system: true,
  })[0]?.meta as {
    subscriptions: Record<string, unknown>;
    quiet: Record<string, { kind: string }>;
  };
  expect(report.subscriptions[id]).toBeUndefined();
  expect(report.quiet[id]?.kind).toBe("agent");
  expect(old(server, "a")[0]?.hint).not.toContain("sowuu skills mail");
  says(dir, "laptop", { a: "42 kg" });
  await core.runSubscription({ id });
  expect(stateOf(core, id).hint).toBeUndefined();
  expect(core.status().forAgent).toEqual([]);
});

test("content of a source that is paused or removed can be old, until it is collected again", async () => {
  const dir = tempDir();
  says(dir, "laptop", { a: "41 kg" });
  const core = await startCore(dir, "laptop");
  await install(core, publish(dir, { collector: COLLECTOR }));
  const { id } = await core.subscribe(SCALE);
  const { lastSuccess: since } = await core.runSubscription({ id });
  core.updateSubscription({ id, enabled: false });
  expect(old(core, "a")).toEqual([
    { subscription: id, title: "Scale", values: ["meadow"], device: null, kind: "paused", since },
  ]);
  expect(core.status()).toMatchObject({ needs: [], retrying: [] });
  await core.unsubscribe({ id });
  expect(old(core, "a")).toEqual([
    { subscription: null, title: "Scale", device: null, kind: "removed" },
  ]);
  const again = await core.subscribe(SCALE);
  await core.runSubscription({ id: again.id });
  expect(old(core, "a")).toEqual([]);
});

test("of two subscriptions to one source, only the content of the one that fails can be old", async () => {
  const dir = tempDir();
  says(dir, "laptop", { a: "41 kg" });
  says(dir, "laptop", { b: "39 kg" }, "forest");
  const core = await startCore(dir, "laptop");
  await install(core, publish(dir, { collector: COLLECTOR }));
  const meadow = await core.subscribe(SCALE);
  const forest = await core.subscribe({ ...SCALE, params: { place: "forest" } });
  await core.runSubscription({ id: meadow.id });
  await core.runSubscription({ id: forest.id });
  says(dir, "laptop", null, "forest");
  await fails(core, forest.id);
  expect(old(core, "a")).toEqual([]);
  expect(old(core, "a", "b")).toMatchObject([{ subscription: forest.id }]);
});

test("another subscription to the same source cannot vouch for what a removed one collected", async () => {
  const dir = tempDir();
  says(dir, "laptop", { a: "41 kg" });
  says(dir, "laptop", { b: "39 kg" }, "forest");
  const core = await startCore(dir, "laptop");
  await install(core, publish(dir, { collector: COLLECTOR }));
  const meadow = await core.subscribe(SCALE);
  const forest = await core.subscribe({ ...SCALE, params: { place: "forest" } });
  await core.runSubscription({ id: meadow.id });
  await core.runSubscription({ id: forest.id });
  await core.unsubscribe({ id: meadow.id });
  expect(old(core, "a")).toMatchObject([{ kind: "removed" }]);
  expect(old(core, "b")).toEqual([]);
  const again = await core.subscribe(SCALE);
  await core.runSubscription({ id: again.id });
  expect(old(core, "a")).toEqual([]);
  says(dir, "laptop", null);
  await fails(core, again.id);
  expect(old(core, "a")).toMatchObject([{ subscription: again.id, kind: "error" }]);
});

test("another device's name in an item ID does not make it a collector", async () => {
  const dir = tempDir();
  const { laptop, server, join: connect } = await twoDevices(dir);
  says(dir, "laptop", { "laptop/server": "41 kg" });
  says(dir, "server", { "server/laptop": "39 kg" });
  const collector = COLLECTOR.replace('writes: "mail"', 'writes: "mail", perDevice: true');
  await install(laptop, publish(dir, { collector }));
  await connect();
  await met(laptop, server);
  const { id } = await laptop.subscribe(SCALE);
  await eventually(() => expect(laptop.list({ prefix: "mail" })).toHaveLength(2));
  says(dir, "laptop", null);
  await fails(laptop, id);
  expect(old(laptop, "laptop/server")).toMatchObject([{ ...FAILED }]);
  expect(old(laptop, "server/laptop")).toEqual([]);
  await eventually(() =>
    expect(old(server, "laptop/server")).toMatchObject([{ device: "laptop" }]),
  );
  // The device is still here. The user only stopped collecting its data.
  laptop.updateSubscription({ id, devices: [idOf(server)] });
  const stopped = old(laptop, "laptop/server")[0]!;
  expect(TROUBLES[stopped.kind]).toBe("No device does this now");
  laptop.updateSubscription({ id, enabled: false });
  expect(old(laptop, "laptop/server")).toMatchObject([{ kind: "paused" }]);
});

test("a state from an older version does not say when it succeeded if it failed since", async () => {
  const dir = tempDir();
  says(dir, "laptop", { a: "41 kg" });
  const core = await startCore(dir, "laptop");
  await install(core, publish(dir, { collector: COLLECTOR }));
  const { id } = await core.subscribe(SCALE);
  await core.runSubscription({ id });
  const before = { lastRun: 5000, lastChange: 4000, stored: 1, unavailable: false };
  core.store.db.setKv(`subscription:${id}`, { ...before, error: null, failures: 0 });
  expect(stateOf(core, id).lastSuccess).toBe(5000);
  expect(old(core, "a")).toEqual([]);
  core.store.db.setKv(`subscription:${id}`, { ...before, error: "No answer", failures: 1 });
  expect(old(core, "a")).toEqual([
    {
      subscription: id,
      title: "Scale",
      values: ["meadow"],
      device: null,
      kind: "error",
      message: "No answer",
    },
  ]);
});

test("the result of a check survives a stopped clock and a failure just to watch", async () => {
  const dir = tempDir();
  says(dir, "laptop", { a: "41 kg" });
  const core = await startCore(dir, "laptop");
  await install(core, publish(dir, { collector: COLLECTOR }));
  const { id } = await core.subscribe(SCALE);
  const state = await core.runSubscription({ id });
  const set = (change: object) =>
    core.store.db.setKv(`subscription:${id}`, { ...state, ...change });
  set({ error: "No answer", failures: 1 });
  expect(old(core, "a")).toMatchObject([{ kind: "error", since: state.lastSuccess }]);
  set({ error: "No login", unavailable: true });
  expect(old(core, "a")).toMatchObject([{ kind: "unavailable", since: state.lastSuccess }]);
  // A version that did not record lastSuccess can have collected since.
  set({ error: "Watching failed", lastSuccess: 1 });
  expect(old(core, "a")).toEqual([]);
  set({ lastSuccess: 1 });
  expect(stateOf(core, id).lastSuccess).toBe(state.lastRun);

  core.updateSubscription({ id, params: { place: "forest" } });
  await fails(core, id);
  expect(stateOf(core, id).lastSuccess).toBeNull();
  expect(core.status().retrying).toMatchObject([{ id, neverSucceeded: true }]);
});

test("a folder is called after a subscription only if that one filled it", () => {
  const store = openStore(tempDir());
  const origin = { extension: "mail", source: "scale", subscription: "a1b2c3d4" };
  for (const folder of ["a1b2c3d4", "opencode"])
    store.put(`personal/mail/${folder}/x`, { "index.md": "x" }, { kind: "synced", origin });
  store.put("personal/note/projects/x", { "index.md": "x" });
  expect(store.groups().map(({ subscription }) => subscription)).toEqual([
    "a1b2c3d4",
    undefined,
    undefined,
  ]);
});

test("never up to date is said only of a source that nobody ever brought up to date", async () => {
  const dir = tempDir();
  says(dir, "laptop", { a: "41 kg" });
  const { laptop, server, join: connect } = await twoDevices(dir);
  await install(laptop, publish(dir, { collector: COLLECTOR }));
  await connect();
  await met(laptop, server);
  await eventually(() => expect(extension(server)?.state).toBe("ready"));
  const { id } = await laptop.subscribe(SCALE);
  await laptop.runSubscription({ id });
  await eventually(() => expect(server.read({ uri: "sowuu://personal/mail/a" })).not.toBeNull());
  const trouble = (core: Core) =>
    [...core.status().retrying, ...core.status().needs].find((need) => need.id === id);

  // The person lets another computer collect it. It fails there, and still worked until today.
  await laptop.updateSubscription({ id, devices: [idOf(server)] });
  await eventually(() => expect(trouble(server)).toBeDefined());
  expect(trouble(server)).not.toHaveProperty("neverSucceeded");

  // Nobody has seen anything of this one.
  const other = await server.subscribe({ ...SCALE, params: { place: "attic" } });
  await fails(server, other.id);
  const never = [...server.status().retrying, ...server.status().needs];
  expect(never.find((need) => need.id === other.id)).toMatchObject({ neverSucceeded: true });
});

test("a source that had failed before the update is not called one that never worked", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  await install(core, publish(dir, { collector: COLLECTOR }));
  const { id } = await core.subscribe(SCALE);
  await eventually(() => expect(stateOf(core, id).failures).toBeGreaterThan(0));
  // Versions until 0.9.1 did not note when it worked.
  const { lastSuccess: _, running: __, ...before } = stateOf(core, id);
  core.store.db.setKv(`subscription:${id}`, before);
  for (let n = 0; n < 2; n++) {
    await fails(core, id);
    expect(core.status().needs[0]).not.toHaveProperty("neverSucceeded");
  }
});

test("a failed source keeps its last success time, says when it never worked, and remembers failures across restart", async () => {
  const dir = tempDir();
  says(dir, "laptop", { a: "41 kg" });
  let core = await startCore(dir, "laptop");
  await install(core, publish(dir, { collector: COLLECTOR }));
  const { id } = await core.subscribe(SCALE);
  const first = await core.runSubscription({ id });
  const workedAt = first.lastSuccess!;
  expect(workedAt).toBeGreaterThan(0);

  // An empty error message must still be treated as a failure and never turn lastRun into lastSuccess.
  const failedAt = workedAt + 60_000;
  core.store.db.setKv(`subscription:${id}`, {
    ...first,
    lastRun: failedAt,
    error: "",
    unavailable: true,
    failures: 0,
  });
  expect(stateOf(core, id).lastSuccess).toBe(workedAt);
  expect(core.status().needs).toMatchObject([{ id, kind: "unavailable", since: workedAt }]);
  expect(core.status().needs[0]?.message).toBeUndefined();

  // Before any check has worked, lastSuccess stays null and the trouble says it never succeeded.
  core.store.db.setKv(`subscription:${id}`, {
    ...first,
    lastRun: failedAt,
    lastSuccess: null,
    error: "",
    unavailable: true,
    failures: 0,
  });
  expect(stateOf(core, id).lastSuccess).toBeNull();
  expect(core.status().needs).toMatchObject([{ id, kind: "unavailable", neverSucceeded: true }]);
  expect(core.status().needs[0]?.since).toBeUndefined();

  // Failing twice keeps the source in needs even after a restart and another failure.
  says(dir, "laptop", null);
  core.store.db.setKv(`subscription:${id}`, {
    ...first,
    lastRun: workedAt,
    lastSuccess: workedAt,
    error: null,
    unavailable: false,
    failures: 0,
  });
  await fails(core, id);
  await fails(core, id);
  expect(core.status().needs).toMatchObject([{ id, kind: "error", since: workedAt }]);
  const { failures } = stateOf(core, id);
  await core.stop();
  core = await startCore(dir, "laptop");
  await eventually(() => expect(extension(core)?.state).toBe("ready"));
  await fails(core, id);
  expect(stateOf(core, id).failures).toBeGreaterThan(failures);
  expect(core.status().needs).toMatchObject([{ id, kind: "error", since: workedAt }]);
  expect(core.status().retrying).toEqual([]);
});

test("every device knows when none that collects succeeds, and one that does is enough", async () => {
  const dir = tempDir();
  const { laptop, server, join: connect } = await twoDevices(dir);
  says(dir, "laptop", { a: "41 kg" });
  says(dir, "server", { a: "41 kg" });
  await install(laptop, publish(dir, { collector: COLLECTOR }));
  await connect();
  await met(laptop, server);
  const { id } = await laptop.subscribe({ ...SCALE, devices: [idOf(server)] });
  await eventually(() => {
    expect(extension(laptop)?.state).toBe("ready");
    expect(laptop.read({ uri: "sowuu://personal/mail/a" })).not.toBeNull();
  });

  // The laptop only receives. It hears of the first failure, and of the end of it.
  const first = stateOf(server, id).lastSuccess;
  says(dir, "server", null);
  await fails(server, id);
  const theirs = {
    subscription: id,
    title: "Scale",
    values: ["meadow"],
    device: "server",
    ...FAILED,
  };
  await eventually(() => expect(old(laptop, "a")).toEqual([{ ...theirs, since: first }]));
  expect(laptop.status()).toMatchObject({ needs: [], retrying: [{ id, device: "server" }] });
  says(dir, "server", { a: "41 kg" });
  await server.runSubscription({ id });
  await eventually(() => expect(old(laptop, "a")).toEqual([]));

  // Both collect, and one of them still succeeds.
  laptop.updateSubscription({ id, devices: [idOf(laptop), idOf(server)] });
  await eventually(() => expect(stateOf(server, id).running).toBe(false));
  await laptop.runSubscription({ id });
  await eventually(() => expect(server.listSubscriptions()[0]!.here).toBe(true));
  says(dir, "server", null);
  await fails(server, id);
  await fails(server, id);
  await eventually(() => expect(laptop.status().needs).toMatchObject([{ device: "server" }]));
  for (const core of [laptop, server]) expect(old(core, "a")).toEqual([]);

  // Then neither does, and the later success counts.
  await laptop.runSubscription({ id });
  const last = stateOf(laptop, id).lastSuccess;
  says(dir, "laptop", null);
  await fails(laptop, id);
  const all = { subscription: id, title: "Scale", values: ["meadow"], since: last, ...FAILED };
  expect(old(laptop, "a")).toEqual([{ ...all, device: null }]);
  await eventually(() => expect(old(server, "a")).toEqual([{ ...all, device: "laptop" }]));

  server.updateSubscription({ id, enabled: false });
  await eventually(() =>
    expect(old(laptop, "a")).toMatchObject([{ kind: "paused", since: last, device: null }]),
  );
});

const from = (core: Core, id: string) => core.sourceOf({ uri: `sowuu://personal/mail/${id}` });

test("an item names its source in words, and what can be done about it here", async () => {
  const dir = tempDir();
  says(dir, "laptop", { a: "41 kg" });
  const core = await startCore(dir, "laptop");
  write(core.store, "personal/note/plan/index.md", "# Garden plan\n");
  await core.scan();
  const collector = COLLECTOR.replace("params: {", 'params: { about: { type: "resource" },');
  const repo = publish(dir, { collector });
  await install(core, repo);
  const about = "sowuu://personal/note/plan";
  const { id } = await core.subscribe({ ...SCALE, params: { about } });
  await core.runSubscription({ id });
  const healthy = { subscription: id, title: "Scale", stopped: null, canCheck: true };
  expect(from(core, "a")).toMatchObject({ ...healthy, reach: "everywhere" });
  expect(from(core, "a")?.values.toSorted()).toEqual(["Garden plan", "meadow"]);
  expect(from(core, "a")?.checked).toBe(stateOf(core, id).lastSuccess);
  expect(core.sourceOf({ uri: about })).toBeNull();

  core.updateSubscription({ id, enabled: false });
  const paused = {
    stopped: { kind: "paused" },
    canCheck: false,
    checked: null,
    reach: "everywhere",
  };
  expect(from(core, "a")).toMatchObject(paused);
  core.updateSubscription({ id, enabled: true });
  // Removing only the extension (as an older Sowuu did) leaves the subscription missing its extension.
  await core.extensions.remove("mail");
  const missing = from(core, "a");
  expect(missing).toMatchObject({
    title: "mail/scale",
    subscription: id,
    stopped: { kind: "missing" },
    checked: null,
    collected: null,
    canCheck: false,
    reach: "everywhere",
  });
  expect(missing?.stopped?.since).toBeUndefined();
  expect(core.status().needs).toMatchObject([{ id, kind: "missing" }]);
  expect(core.status().needs[0]?.since).toBeUndefined();
  expect(core.status().runsByItself).toBe(false);
  // Re-installing and removing through core.removeExtension removes the subscription along with it.
  await install(core, repo);
  await core.removeExtension({ id: "mail" });
  const removed = { subscription: null, stopped: { kind: "removed" }, reach: null };
  expect(from(core, "a")).toMatchObject(removed);
});

test("a source that looks at only some items says nothing about the time of one", async () => {
  const dir = tempDir();
  says(dir, "laptop", { a: "41 kg" });
  const core = await startCore(dir, "laptop");
  const collector = COLLECTOR.replace("params: {", "selective: true, params: {");
  await install(core, publish(dir, { collector }));
  const { id } = await core.subscribe(SCALE);
  await core.runSubscription({ id });
  const silent = { title: "Scale", canCheck: true, checked: null, collected: null };
  expect(from(core, "a")).toMatchObject({ ...silent, stopped: null });
  says(dir, "laptop", null);
  await fails(core, id);
  const { stopped, ...others } = from(core, "a")!;
  expect(others).toMatchObject(silent);
  expect(stopped).toMatchObject(FAILED);
  expect(stopped?.since).toBeUndefined();
  // The source itself is as old as its last run.
  expect(old(core, "a")).toMatchObject([{ since: stateOf(core, id).lastSuccess }]);
});

test("an item that two subscriptions list goes on with the other one when its own is paused", async () => {
  const dir = tempDir();
  says(dir, "laptop", { a: "41 kg" });
  says(dir, "laptop", { a: "41 kg" }, "forest");
  const core = await startCore(dir, "laptop");
  await install(core, publish(dir, { collector: COLLECTOR }));
  const meadow = await core.subscribe(SCALE);
  await core.runSubscription({ id: meadow.id });
  const forest = await core.subscribe({ ...SCALE, params: { place: "forest" } });
  await core.runSubscription({ id: forest.id });
  expect(from(core, "a")).toMatchObject({ subscription: meadow.id });

  // Content from an older version does not say which one it was.
  const { origin, files } = core.store.head("personal/mail/a")!;
  const { subscription: _, ...unknown } = origin!;
  const same = Object.fromEntries(files.map((file) => [file.path, file]));
  core.store.put("personal/mail/a", same, { kind: "synced", origin: unknown });
  expect(from(core, "a")).toMatchObject({ subscription: null, stopped: null, reach: null });
  core.store.put("personal/mail/a", same, { kind: "synced", origin: origin! });

  core.updateSubscription({ id: meadow.id, enabled: false });
  await core.runSubscription({ id: forest.id });
  expect(from(core, "a")).toMatchObject({ subscription: forest.id, stopped: null });
  // It does not go back and forth afterwards, because each change would be synced.
  core.updateSubscription({ id: meadow.id, enabled: true });
  await core.runSubscription({ id: meadow.id });
  expect(from(core, "a")).toMatchObject({ subscription: forest.id });
});

test("when a different source takes over an unchanged item, its name and controls go together", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  const collector = `
    import { defineCollector } from "@sowuu/sdk";
    export default defineCollector((ctx) => {
      for (const id of ["daily", "weekly"]) ctx.source({
        id, title: id, interval: 3600, relation: "own", writes: "mail",
        async changes() { return { items: [{ id: "a", version: "1" }] }; },
        async fetch() { return { title: "Weight", body: "41 kg" }; },
      });
    });`;
  await install(core, publish(dir, { collector }));
  const daily = await core.subscribe({ extension: "mail", source: "daily" });
  await core.runSubscription({ id: daily.id });
  const weekly = await core.subscribe({ extension: "mail", source: "weekly" });
  await core.runSubscription({ id: weekly.id });
  expect(from(core, "a")?.subscription).toBe(daily.id);
  core.updateSubscription({ id: daily.id, enabled: false });
  await core.runSubscription({ id: weekly.id });
  expect(from(core, "a")).toMatchObject({
    title: "weekly",
    subscription: weekly.id,
    stopped: null,
    canCheck: true,
  });
});

test("a source can be stopped from another device, unless that one sends nothing", async () => {
  const dir = tempDir();
  const { laptop, server, join: connect } = await twoDevices(dir);
  says(dir, "laptop", { a: "41 kg" });
  await install(laptop, publish(dir, { collector: COLLECTOR }));
  await connect();
  await met(laptop, server);
  const { id } = await laptop.subscribe(SCALE);
  const everywhere = { subscription: id, reach: "everywhere" };
  await eventually(() =>
    expect(from(server, "a")).toMatchObject({
      ...everywhere,
      collectedBy: "laptop",
      checked: null,
      canCheck: false,
    }),
  );
  expect(from(laptop, "a")).toMatchObject({ ...everywhere, collectedBy: null, canCheck: true });

  server.updateSubscription({ id, enabled: false });
  await eventually(() => expect(from(laptop, "a")?.stopped?.kind).toBe("paused"));
  await eventually(() => expect(from(server, "a")?.stopped?.since).toBeTruthy());
  expect(from(server, "a")?.stopped).toMatchObject({ kind: "paused", device: "laptop" });
  // What the laptop said about the pause does not count any more.
  server.updateSubscription({ id, enabled: true });
  expect(from(server, "a")?.stopped).toBeNull();

  server.configure({ receiveOnly: true });
  expect(from(server, "a")).toMatchObject({ subscription: id, reach: null });
  laptop.configure({ receiveOnly: true });
  expect(from(laptop, "a")).toMatchObject({ subscription: id, reach: "here" });
});

test("undo cannot start a changed source or cancel a later pause", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  const collector = COLLECTOR.replace(
    "params: {",
    'params: { folder: { type: "string", perDevice: true },',
  );
  await install(core, publish(dir, { collector }));
  const { id } = await core.subscribe(SCALE);
  const pause = () => core.updateSubscription({ id, enabled: false })!;
  const resume = (undo?: string) => core.updateSubscription({ id, enabled: true, undo });
  const first = pause();
  core.updateSubscription({ id, params: { folder: "garden" } });
  expect(() => resume(first)).toThrow("The source changed");
  resume();
  const second = pause();
  resume(second);
  const third = pause();
  expect(() => resume(second)).toThrow("The source changed");
  expect(core.listSubscriptions()[0]!.enabled).toBe(false);
  resume(third);
  expect(core.listSubscriptions()[0]!.enabled).toBe(true);
});

test("a pause made before joining still holds when both devices subscribed to their own data", async () => {
  const dir = tempDir();
  const { laptop, server, join: connect } = await twoDevices(dir);
  const collector = COLLECTOR.replace('writes: "mail"', 'writes: "mail", perDevice: true');
  const source = publish(dir, { collector });
  const devices = [laptop, server];
  for (const core of devices) {
    const device = core.store.device.slug;
    says(dir, device, { [device]: "41 kg" });
    await install(core, source);
    const { id } = await core.subscribe(SCALE);
    await core.runSubscription({ id });
  }
  // Pause the entry that will be hidden when the two count as one.
  const first = laptop.listSubscriptions()[0]!.id;
  const second = server.listSubscriptions()[0]!.id;
  const id = first < second ? first : second;
  if (first < second) server.updateSubscription({ id: second, enabled: false });
  else laptop.updateSubscription({ id: first, enabled: false });
  await connect();
  await met(laptop, server);
  await eventually(() => {
    for (const core of devices) expect(core.list({ prefix: "mail" })).toHaveLength(2);
  });
  for (const core of devices) {
    for (const item of ["laptop", "server"]) {
      expect(from(core, item)).toMatchObject({ subscription: id, stopped: { kind: "paused" } });
    }
  }
  laptop.updateSubscription({ id, enabled: true });
  await eventually(() => expect(from(server, "server")?.canCheck).toBe(true));
});

test("a removed subscription to each device's data cannot be mistaken for a different one", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  says(dir, "laptop", { "laptop/a": "41 kg" });
  says(dir, "laptop", { "laptop/b": "39 kg" }, "forest");
  const collector = COLLECTOR.replace('writes: "mail"', 'writes: "mail", perDevice: true');
  await install(core, publish(dir, { collector }));
  const meadow = await core.subscribe(SCALE);
  await core.runSubscription({ id: meadow.id });
  const forest = await core.subscribe({ ...SCALE, params: { place: "forest" } });
  await core.runSubscription({ id: forest.id });
  await core.unsubscribe({ id: meadow.id });
  expect(from(core, "laptop/a")).toMatchObject({
    stopped: { kind: "removed" },
    subscription: null,
    reach: null,
    canCheck: false,
  });
});

test("a pause says that it is for all devices even before this one knows another", async () => {
  const dir = tempDir();
  const { laptop, server, join: connect } = await twoDevices(dir);
  says(dir, "laptop", { a: "41 kg" });
  await install(laptop, publish(dir, { collector: COLLECTOR }));
  const { id } = await laptop.subscribe(SCALE);
  await laptop.runSubscription({ id });
  expect(laptop.status().devices).toHaveLength(1);
  const before = from(laptop, "a")?.reach;
  laptop.updateSubscription({ id, enabled: false });
  await connect();
  await eventually(() => expect(server.listSubscriptions()).toMatchObject([{ enabled: false }]));
  await met(laptop, server);
  expect(before).toBe("everywhere");
  expect(from(laptop, "a")?.reach).toBe(before);
});

test("a week without the only collector is visible on a receiving device, without an alert", async () => {
  const dir = tempDir();
  const { laptop, server, join: connect } = await twoDevices(dir);
  says(dir, "laptop", { a: "41 kg" });
  await install(laptop, publish(dir, { collector: COLLECTOR }));
  const { id } = await laptop.subscribe(SCALE);
  await laptop.runSubscription({ id });
  await connect();
  await met(laptop, server);
  await eventually(() => expect(server.read({ uri: "sowuu://personal/mail/a" })).not.toBeNull());
  server.configure({ receiveOnly: true });
  const collector = idOf(laptop);
  await laptop.stop();
  const db = new DatabaseSync(join(dir, "sync", "server.db"));
  onTestFinished(() => db.close());
  const lastSeen = Date.now() - 7 * 86_400_000;
  db.prepare("UPDATE devices SET last_seen = ? WHERE id = ?").run(lastSeen, collector);

  // The receiver wakes up with unchanged content and no new report.
  await server.stop();
  const reader = new Core(server.home);
  onTestFinished(() => reader.stop());
  await reader.start();
  await reader.sync();
  await eventually(() =>
    expect(old(reader, "a")).toMatchObject([{ kind: "unseen", device: "laptop", lastSeen }]),
  );
  expect(reader.status()).toMatchObject({
    needs: [],
    retrying: [],
    unseen: [{ id, device: "laptop", lastSeen }],
  });
  reader.updateSubscription({ id, interval: 7 * 86_400 });
  expect(old(reader, "a")).toEqual([]);
  reader.updateSubscription({ id, interval: 3600 });
  expect(old(reader, "a")).toHaveLength(1);
  // New content from that device must not still say that it has been away.
  says(dir, "laptop", { a: "43 kg" });
  const back = new Core(laptop.home);
  onTestFinished(() => back.stop());
  await back.start();
  await back.extensions.started();
  await back.runSubscription({ id });
  await eventually(() => {
    expect(reader.read({ uri: "sowuu://personal/mail/a" })?.body).toBe("43 kg\n");
    expect(old(reader, "a")).toEqual([]);
  });
});

test("a source that fails now and then makes few reports, and its recovery does not wait", async () => {
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
  const store = openStore(tempDir());
  let now: Partial<DeviceReport> = {};
  const about = { name: "laptop", platform: "linux", version: "1", left: false };
  const reports = new DeviceReports(
    store,
    () => ({ ...about, extensions: {}, subscriptions: {}, quiet: {}, ...now }),
    () => true,
  );
  const stored = () => store.history("personal/system/device/laptop").length;
  const after = async (ms: number, report: Partial<DeviceReport>) => {
    now = report;
    reports.touch();
    await vi.advanceTimersByTimeAsync(ms);
    return stored();
  };
  const failure = { quiet: { one: { kind: "error" as const, since: 1 } } };
  expect(await after(3000, {})).toBe(1);
  expect(await after(3000, failure)).toBe(2);
  expect(await after(3000, {})).toBe(3);
  // The same again within half an hour waits, and never comes if it passes.
  for (let n = 0; n < 5; n++) {
    expect(await after(3000, failure)).toBe(3);
    expect(await after(3000, {})).toBe(3);
  }
  // What the user has to repair does not wait for that.
  expect(await after(3000, failure)).toBe(3);
  expect(await after(3000, { subscriptions: failure.quiet })).toBe(4);
  expect(await after(3000, {})).toBe(5);
  expect(await after(31 * 60_000, failure)).toBe(6);
  expect(await after(3000, {})).toBe(7);
  // A first failure of another subscription reaches readers at once.
  const other = { quiet: { two: failure.quiet.one } };
  expect(await after(3000, other)).toBe(8);
  expect(await after(3000, {})).toBe(9);
  expect(await after(3000, other)).toBe(9);
});

test("a silent collector is reported once it misses its schedule, even after a quiet failure, while an idle device is ignored", async () => {
  const dir = tempDir();
  const { laptop, server, join: connect } = await twoDevices(dir);
  await install(laptop, publish(dir, { collector: COLLECTOR }));
  says(dir, "laptop", { a: "42 kg" });
  const { id } = await laptop.subscribe(SCALE);
  await laptop.runSubscription({ id });
  await connect();
  await met(laptop, server);
  // One transient failure produces a `quiet` error, which must not mask a later silence.
  says(dir, "laptop", null);
  await laptop.runSubscription({ id }).catch(() => {});
  await laptop.sync();
  await server.sync();
  // A third device in a drawer runs nothing, so it must never appear in unseen.
  const invite = await server.invite();
  const drawerHome = join(dir, "drawer-home");
  const { createConfig } = await import("../src/config.ts");
  createConfig(drawerHome, { root: join(dir, "drawer"), name: "drawer" });
  const drawer = new Core(drawerHome);
  await drawer.start();
  await drawer.join({ invite });
  await drawer.sync();
  const drawerId = idOf(drawer);
  await drawer.stop();
  const collectorId = idOf(laptop);
  await laptop.stop();

  const db = new DatabaseSync(join(dir, "sync", "server.db"));
  onTestFinished(() => db.close());
  const twentySixHoursAgo = Date.now() - 26 * 3600_000;
  db.prepare("UPDATE devices SET last_seen = ? WHERE id = ?").run(twentySixHoursAgo, collectorId);
  db.prepare("UPDATE devices SET last_seen = ? WHERE id = ?").run(
    Date.now() - 10 * 86_400_000,
    drawerId,
  );

  await server.stop();
  const reader = new Core(server.home);
  onTestFinished(() => reader.stop());
  await reader.start();
  await reader.sync();
  await eventually(() =>
    expect(reader.status().unseen).toMatchObject([
      { id, device: "laptop", lastSeen: twentySixHoursAgo },
    ]),
  );
  expect(unseenLines(reader.status().unseen)).toEqual([
    "laptop hasn’t been seen for 26 hours. Nothing new from Scale · meadow.",
  ]);
  const twoDays = Date.now() - 2 * 86_400_000;
  expect(
    unseenLines([
      { device: "remote-box", title: "Inbox", lastSeen: twoDays },
      { device: "remote-box", title: "Evening look", lastSeen: twoDays },
    ]),
  ).toEqual(["remote-box hasn’t been seen for 2 days. Nothing new from Inbox, Evening look."]);
  const zhSay = (k: string, v: Record<string, string | number> = {}) =>
    (
      {
        ", ": "、",
        "{device} hasn’t been seen for {duration}. Nothing new from {names}.":
          "{device} 已有 {duration}未上线。{names} 没有新内容。",
      }[k] ?? k
    ).replace(/\{(\w+)\}/g, (_, n) => String(v[n] ?? ""));
  expect(
    unseenLines(
      [
        { device: "remote-box", title: "Inbox", lastSeen: twoDays },
        { device: "remote-box", title: "Evening look", lastSeen: twoDays },
      ],
      zhSay,
      "zh-CN",
    ),
  ).toEqual(["remote-box 已有 2 天未上线。Inbox、Evening look 没有新内容。"]);
  expect(
    unseenLines(
      [{ device: "remote-box", title: "Inbox", lastSeen: twentySixHoursAgo }],
      zhSay,
      "zh-CN",
    ),
  ).toEqual(["remote-box 已有 26 小时未上线。Inbox 没有新内容。"]);
  expect(
    unseenLines([
      { device: "remote-box", title: "Inbox", lastSeen: twoDays },
      { device: "remote-box", title: "Evening look", lastSeen: twoDays },
      { device: "remote-box", title: "Calendar", lastSeen: twoDays },
      { device: "remote-box", title: "Bank", lastSeen: twoDays },
    ]),
  ).toEqual([
    "remote-box hasn’t been seen for 2 days. Nothing new from Inbox, Evening look and 2 more.",
  ]);
});

test("a peer with a full disk reports it to other devices and clears once room returns", async () => {
  const dir = tempDir();
  const { laptop, server, join: connect } = await twoDevices(dir);
  await connect();
  await met(laptop, server);
  laptop.store.put("personal/note/a", { "index.md": "one\n" });
  const originalPut = laptop.store.blobs.put.bind(laptop.store.blobs);
  let failOnce = true;
  laptop.store.blobs.put = (content) => {
    if (failOnce && Buffer.from(content).includes("BIG")) {
      throw Object.assign(new Error("full"), { code: "ENOSPC" });
    }
    return originalPut(content);
  };
  fs.writeFileSync(join(laptop.store.root, "personal/note/a/index.md"), "BIG edit\n");
  await laptop.scan();
  await laptop.sync();
  await eventually(async () => {
    await server.sync();
    expect(server.status().needs).toMatchObject([
      { subject: "device", device: "laptop", message: expect.stringContaining("disk is full") },
    ]);
  });
  failOnce = false;
  await laptop.scan();
  await laptop.sync();
  await eventually(async () => {
    await server.sync();
    expect(server.status().needs).toEqual([]);
  });
});
