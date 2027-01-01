import * as fs from "node:fs";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import type { Core } from "../src/core.ts";
import { DeviceReports } from "../src/reports.ts";
import type { DeviceReport } from "../src/reports.ts";
import { eventually, openStore, read, startCore, tempDir, write } from "./helpers.ts";
import { extension, idOf, install, met, publish, twoDevices } from "./mail.ts";

/** Each device has its own instrument. It says only once that something is gone, as many services do. */
const COLLECTOR = `
import { readFileSync } from "node:fs";
import { join } from "node:path";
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
    return { title: id, body: version, meta: { ...stored?.meta, ...(id === "own" && { gone: "mine" }) } };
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
  core.outdated({ uris: ids.map((id) => `sowuu://personal/mail/${id}`) });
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

  says(dir, "laptop", { b: "Sunday" });
  await core.runSubscription({ id });
  expect(index()).toBe("---\ntitle: a\ngone: at its source\n---\nSaturday\n");
  expect(await line("a")).toContain("gone at its source");
  expect(await line("b")).not.toContain("gone");
  expect(core.search({ query: "Saturday" })).toMatchObject([{ gone: true }]);
  const { latest } = core.overview();
  expect(latest.filter((r) => r.gone).map((r) => r.title)).toEqual(
    expect.arrayContaining(["a", "own"]),
  );
  // A field of the extension with the same name stays.
  expect(read(core.store, "personal/mail/own/index.md")).toContain("gone: mine");

  // Further checks change nothing, or each one would be synced.
  const { revision } = core.read({ uri: "sowuu://personal/mail/a" })!;
  await core.runSubscription({ id });
  await core.runSubscription({ id });
  expect(core.read({ uri: "sowuu://personal/mail/a" })).toMatchObject({ revision });

  says(dir, "laptop", { a: "Saturday", b: "Sunday", own: "x" });
  await core.runSubscription({ id });
  expect(index()).toBe(before);
  expect(await line("a")).not.toContain("gone");
  expect(read(core.store, "personal/mail/own/index.md")).toContain("gone: mine");

  // It is back with another text, and the extension passes on the fields that it had.
  says(dir, "laptop", { b: "Sunday" });
  await core.runSubscription({ id });
  says(dir, "laptop", { a: "Monday", b: "Sunday" });
  await core.runSubscription({ id });
  expect(index()).toBe("---\ntitle: a\n---\nMonday\n");
});

test("what an older version marked gets the line in its file with the next check", async () => {
  const dir = tempDir();
  says(dir, "laptop", { b: "Sunday" });
  const core = await startCore(dir, "laptop");
  await install(core, publish(dir, { collector: COLLECTOR }));
  const origin = { extension: "mail", source: "scale", goneUpstream: true };
  core.store.put("personal/mail/a", { "index.md": "# a\n" }, { kind: "synced", origin });
  const { id } = await core.subscribe(SCALE);
  await core.runSubscription({ id });
  expect(read(core.store, "personal/mail/a/index.md")).toBe("---\ngone: at its source\n---\n# a\n");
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
  const about = { title: "Scale", device: null, since, ...FAILED };
  expect(core.status()).toMatchObject({ needs: [], retrying: [{ id, ...about }] });
  // Once, however many there are, and not for what nobody collected.
  const uris = ["mail/a", "mail/a", "note/mine"].map((path) => `sowuu://personal/${path}`);
  expect(core.outdated({ uris })).toEqual([{ subscription: id, ...about }]);

  await fails(core, id);
  expect(core.status()).toMatchObject({ needs: [{ id, ...about }], retrying: [] });
  expect(old(core, "a")).toMatchObject([{ since }]);

  says(dir, "laptop", { a: "42 kg" });
  await core.runSubscription({ id });
  expect(old(core, "a")).toEqual([]);
  expect(core.status()).toMatchObject({ needs: [], retrying: [] });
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
    { subscription: id, title: "Scale", device: null, kind: "paused", since },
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
    { subscription: id, title: "Scale", device: null, kind: "error", message: "No answer" },
  ]);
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
  const theirs = { subscription: id, title: "Scale", device: "server", ...FAILED };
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
  const all = { subscription: id, title: "Scale", since: last, ...FAILED };
  expect(old(laptop, "a")).toEqual([{ ...all, device: null }]);
  await eventually(() => expect(old(server, "a")).toEqual([{ ...all, device: "laptop" }]));

  server.updateSubscription({ id, enabled: false });
  await eventually(() =>
    expect(old(laptop, "a")).toMatchObject([{ kind: "paused", since: last, device: null }]),
  );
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
});
