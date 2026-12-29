import * as fs from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vite-plus/test";
import type { Core } from "../src/core.ts";
import { isHeld } from "../src/model.ts";
import type { Store } from "../src/store.ts";
import { eventually, openStore, startCore, tempDir } from "./helpers.ts";
import { extension, idOf, install, met, publish, twoDevices } from "./mail.ts";
import { World } from "./sync-helpers.ts";
import type { Machine } from "./sync-helpers.ts";

const origin = { extension: "feed", source: "items" };
const pull = (store: Store, path: string, text: string) =>
  store.put(path, { "index.md": `# ${text}\n` }, { kind: "synced", origin });

/** Lists only what is new since the last time, like most services. Waits before it returns `slow`. */
const COLLECTOR = `
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { defineCollector } from "@sowuu/sdk";
const items = () => JSON.parse(readFileSync(join(DIR, "items.json"), "utf8"));
export default defineCollector((ctx) => ctx.source({
  id: "items", title: "Items", interval: 3600, relation: "own", writes: "feed",
  async changes({ cursor = 0 }) {
    const news = Object.entries(items()).filter(([, item]) => item.at > cursor);
    return {
      cursor: Math.max(cursor, ...news.map(([, item]) => item.at)),
      items: news.map(([id, item]) => ({ id, version: String(item.at) })),
    };
  },
  async fetch({ id }) {
    appendFileSync(join(DIR, "fetched"), id + "\\n");
    while (id === "slow" && !existsSync(join(DIR, "go"))) await setTimeout(20);
    const item = items()[id];
    return item.text === null ? null : { title: item.text, body: item.text };
  },
}));`;

/** What the service has. `at` counts up with each change. */
function service(dir: string) {
  const items: Record<string, { at: number; text: string | null }> = {};
  let at = 0;
  const save = () => fs.writeFileSync(join(dir, "items.json"), JSON.stringify(items));
  save();
  return {
    set(...texts: [id: string, text: string | null][]) {
      for (const [id, text] of texts) items[id] = { at: ++at, text };
      save();
    },
    drop(id: string) {
      delete items[id];
      save();
    },
    fetched: () => fs.readFileSync(join(dir, "fetched"), "utf8").trim().split("\n"),
  };
}

const publishFeed = (dir: string) =>
  publish(dir, {
    name: "feed",
    owns: ["feed"],
    collector: COLLECTOR,
    types: `import { defineTypes } from "@sowuu/sdk"; export default defineTypes(() => {});`,
  });
const uriOf = (id: string) => `sowuu://personal/feed/${id}`;
const titles = (core: Core) =>
  core
    .list({ prefix: "feed" })
    .map((r) => r.title)
    .sort();
const SOURCE = { extension: "feed", source: "items" };

test("a source that lists only news brings back a deleted item when the user wants it", async () => {
  const dir = tempDir();
  const feed = service(dir);
  feed.set(["a", "A"], ["b", "B"], ["c", "C"]);
  const core = await startCore(dir, "laptop");
  await install(core, publishFeed(dir));
  const { id } = await core.subscribe(SOURCE);
  await eventually(() => expect(titles(core)).toEqual(["A", "B", "C"]));

  for (const item of ["a", "b"]) core.remove({ uri: uriOf(item) });
  // Neither a check nor news of it brings it back, and it keeps the title that the user knows.
  feed.set(["a", "A2"]);
  await core.runSubscription({ id });
  expect(titles(core)).toEqual(["C"]);
  expect(core.deleted().items).toMatchObject([
    { uri: uriOf("b"), title: "B", collected: true },
    { uri: uriOf("a"), title: "A", collected: true },
  ]);

  core.store.collectGarbage();
  expect(core.deleted().items.map((r) => [r.title, r.revision])).toEqual([
    ["B", null],
    ["A", null],
  ]);
  const before = feed.fetched().length;
  expect(await core.undelete({ uri: uriOf("a") })).toEqual({ restored: 0, waiting: 1, lost: 0 });
  await eventually(() => expect(titles(core)).toEqual(["A2", "C"]));
  expect(core.deleted()).toMatchObject({ items: [{ title: "B" }], waiting: 0 });
  // What is here already is only listed.
  expect(feed.fetched().slice(before)).toEqual(["a"]);
});

test("a deleted item whose content is still here returns at once and catches up with its source", async () => {
  const dir = tempDir();
  const feed = service(dir);
  feed.set(["a", "A"], ["b", "B"]);
  const core = await startCore(dir, "laptop");
  await install(core, publishFeed(dir));
  const { id } = await core.subscribe(SOURCE);
  await eventually(() => expect(titles(core)).toEqual(["A", "B"]));
  core.remove({ uri: uriOf("a") });
  feed.set(["a", "A2"]);
  await core.runSubscription({ id });
  expect(await core.undelete({ uri: uriOf("a") })).toEqual({ restored: 1, waiting: 0, lost: 0 });
  expect(titles(core)).toContain("A");
  await eventually(() => expect(titles(core)).toEqual(["A2", "B"]));
});

test("an item that its source no longer has stays deleted, and nobody asks for it forever", async () => {
  const dir = tempDir();
  const feed = service(dir);
  feed.set(["a", "A"], ["b", "B"], ["c", "C"]);
  const core = await startCore(dir, "laptop");
  await install(core, publishFeed(dir));
  const { id } = await core.subscribe(SOURCE);
  await eventually(() => expect(titles(core)).toEqual(["A", "B", "C"]));
  for (const item of ["a", "b"]) core.remove({ uri: uriOf(item) });
  core.store.collectGarbage();
  feed.drop("a");
  feed.set(["b", null]);
  expect(await core.undelete({ uri: "sowuu://personal/feed" })).toMatchObject({ waiting: 2 });
  await core.runSubscription({ id });
  const { length } = feed.fetched();
  await core.runSubscription({ id });
  await core.runSubscription({ id });
  expect(feed.fetched()).toHaveLength(length);
  expect(titles(core)).toEqual(["C"]);
  expect(core.deleted()).toEqual({ items: [], waiting: 2 });
});

test("what a removed subscription brought in can go too, and a new one brings it back", async () => {
  const dir = tempDir();
  const feed = service(dir);
  feed.set(["a", "A"], ["b", "B"], ["c", "C"]);
  const { laptop, server, join: connect } = await twoDevices(dir);
  await install(laptop, publishFeed(dir));
  await connect();
  const { id } = await laptop.subscribe(SOURCE);
  await eventually(() => {
    expect(titles(server)).toEqual(["A", "B", "C"]);
    expect(extension(server, "feed")?.state).toBe("ready");
    expect(server.listSubscriptions()).toHaveLength(1);
  });
  laptop.remove({ uri: uriOf("b") });
  await eventually(() => expect(titles(server)).toEqual(["A", "C"]));

  // The other device, which does not collect, clears it.
  await met(laptop, server);
  expect(server.collected({ subscription: id })).toMatchObject({ count: 2, collectedBy: [] });
  expect(server.collected({ prefix: "personal/feed" })).toMatchObject({
    count: 2,
    gone: 0,
    collectedBy: [{ title: "Items", devices: ["laptop"] }],
  });
  expect(await server.unsubscribe({ id, clear: true })).toEqual({ cleared: 2 });
  for (const core of [laptop, server]) {
    await eventually(() => {
      expect(core.listSubscriptions()).toEqual([]);
      expect(titles(core)).toEqual([]);
      expect(core.deleted()).toMatchObject({ items: [{ title: "B" }], waiting: 2 });
    });
    core.store.collectGarbage();
  }
  // Another device collects from now on. It has never seen this source.
  await server.subscribe(SOURCE);
  await eventually(() => {
    for (const core of [laptop, server]) expect(titles(core)).toEqual(["A", "C"]);
  });
  expect(server.deleted()).toMatchObject({ items: [{ title: "B" }], waiting: 0 });

  // The other device decides, and the one that collects brings it.
  expect(await laptop.undelete({ uri: uriOf("b") })).toMatchObject({ waiting: 1 });
  await eventually(() => expect(titles(laptop)).toEqual(["A", "B", "C"]));
});

test("what is cleared while its source is paused returns when it goes on", async () => {
  const dir = tempDir();
  const feed = service(dir);
  feed.set(["a", "A"], ["b", "B"]);
  const core = await startCore(dir, "laptop");
  await install(core, publishFeed(dir));
  const { id } = await core.subscribe(SOURCE);
  await eventually(() => expect(titles(core)).toEqual(["A", "B"]));
  core.updateSubscription({ id, enabled: false });
  const note = "personal/note/n";
  core.write({ uri: note, files: { "index.md": "mine\n" } });
  expect(core.collected({ prefix: "personal" })).toMatchObject({ count: 2, collectedBy: [] });
  expect(await core.clear({ prefix: "personal" })).toEqual({ count: 2 });
  expect(core.read({ uri: note })?.body).toBe("mine\n");
  expect(await core.clear({ prefix: "personal/feed" })).toEqual({ count: 0 });
  expect(titles(core)).toEqual([]);
  core.updateSubscription({ id, enabled: true });
  await eventually(() => expect(titles(core)).toEqual(["A", "B"]));
  await expect(core.clear({ prefix: "personal/system" })).rejects.toThrow("cannot be changed");
});

test("two subscriptions to one source are not told apart, so neither clears what the other needs", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  await install(
    core,
    publish(dir, {
      collector: `
        import { defineCollector } from "@sowuu/sdk";
        export default defineCollector((ctx) => ctx.source({
          id: "inbox", title: "inbox", interval: 3600, relation: "own", writes: "mail",
          params: { box: { type: "string", required: true } },
          async changes({ params }) { return { items: [{ id: params.box, version: "1" }] }; },
          async fetch({ id }) { return { title: id, body: id }; },
        }));`,
    }),
  );
  const add = (box: string) =>
    core.subscribe({ extension: "mail", source: "inbox", params: { box } });
  const [one] = [await add("one"), await add("two")];
  await eventually(() => expect(core.list({ prefix: "mail" })).toHaveLength(2));
  await expect(core.unsubscribe({ id: one.id, clear: true })).rejects.toThrow("Another");
  expect(core.listSubscriptions()).toHaveLength(2);
  await core.unsubscribe({ id: one.id });
  expect(core.list({ prefix: "mail" })).toHaveLength(2);
});

test("an item that the user deletes while it is fetched does not come back", async () => {
  const dir = tempDir();
  const feed = service(dir);
  feed.set(["slow", "Slow"]);
  fs.writeFileSync(join(dir, "go"), "");
  const core = await startCore(dir, "laptop");
  await install(core, publishFeed(dir));
  const { id } = await core.subscribe(SOURCE);
  await eventually(() => expect(titles(core)).toEqual(["Slow"]));

  fs.rmSync(join(dir, "go"));
  feed.set(["slow", "Slower"]);
  const run = core.runSubscription({ id });
  await eventually(() => expect(feed.fetched()).toHaveLength(2));
  core.remove({ uri: uriOf("slow") });
  fs.writeFileSync(join(dir, "go"), "");
  await run;
  expect(titles(core)).toEqual([]);

  // The user changes their mind while the source lists. Its new position does not hide the item.
  core.store.collectGarbage();
  fs.rmSync(join(dir, "go"));
  feed.set(["slow", "Slowest"], ["other", "Other"]);
  await core.undelete({ uri: uriOf("slow") });
  await eventually(() => expect(feed.fetched().filter((x) => x === "slow")).toHaveLength(3));
  core.remove({ uri: uriOf("other") });
  core.store.collectGarbage();
  await core.undelete({ uri: uriOf("other") });
  fs.writeFileSync(join(dir, "go"), "");
  await eventually(() => expect(titles(core)).toEqual(["Other", "Slowest"]));
});

const ITEM = "personal/feed/a";
/** Two devices that have the same item, and then lose sight of each other. */
async function apart(): Promise<[Machine, Machine]> {
  const world = new World();
  const machines: [Machine, Machine] = [await world.add("laptop"), await world.add("desktop")];
  pull(machines[0].store, ITEM, "A");
  await world.settle();
  return machines;
}
const clear = (store: Store) => store.delete(ITEM, null, { mayReturn: true });
const forbid = (store: Store) => store.delete(ITEM);
const allow = (store: Store) => store.letReturn(ITEM);

test("devices agree whether a deleted item may return, whoever syncs first", async () => {
  for (const swapped of [false, true]) {
    const meet = async (one: (s: Store) => unknown, other: (s: Store) => unknown, before = one) => {
      const [a, b] = await apart();
      if (before !== one) {
        before(a.store);
        await a.world.settle();
      }
      one(a.store);
      other(b.store);
      const order = swapped ? [b, a] : [a, b];
      for (let round = 0; round < 3; round++) for (const m of order) await m.cycle();
      const [head, theirs] = [a, b].map((m) => m.store.head(ITEM)!);
      expect(head!.id).toBe(theirs!.id);
      expect(a.store.notices()).toEqual([]);
      return !head!.deleted ? "here" : isHeld(head!) ? "held" : "may return";
    };
    expect(await meet(clear, clear)).toBe("may return");
    expect(await meet(clear, forbid)).toBe("held");
    expect(await meet(forbid, clear)).toBe("held");
    expect(await meet(clear, (s) => pull(s, ITEM, "A2"))).toBe("may return");
    expect(await meet(forbid, (s) => pull(s, ITEM, "A2"))).toBe("held");
    expect(await meet(allow, () => {}, forbid)).toBe("may return");
    // One has it back already, and the other one waits for its source, which may have lost it.
    const bringBack = (s: Store) => s.restore(ITEM, s.history(ITEM).find((r) => !r.deleted)!.id);
    expect(await meet(bringBack, allow, forbid)).toBe("here");
    expect(await meet(allow, bringBack, forbid)).toBe("here");
  }
});

test("a device that still collects hears that the subscription is gone before anything is cleared", async () => {
  const world = new World();
  const [a, b] = [await world.add("laptop"), await world.add("desktop")];
  const SETTING = "personal/system/subscription/zz";
  a.store.put(SETTING, { "index.md": "---\nextension: feed\n---\n" }, { kind: "system" });
  for (let i = 0; i < 30; i++) pull(a.store, `personal/feed/${i}`, `Item ${i}`);
  await world.settle();
  a.store.delete(SETTING);
  for (let i = 0; i < 30; i++) a.store.delete(`personal/feed/${i}`, null, { mayReturn: true });
  await a.sync.sync();
  const order: string[] = [];
  b.store.events.on("change", (paths) => order.push(...paths));
  await b.sync.sync();
  b.store.flush();
  expect(order[0]).toBe(SETTING);
  expect(order).toHaveLength(31);
});

test("after much was deleted, the space is free on every device and on the server", async () => {
  const world = new World();
  const [a, b] = [await world.add("laptop"), await world.add("desktop")];
  const text = (i: number) =>
    Array.from({ length: 4000 }, (_, n) => ((i + 1) * (n + 7) * 7919).toString(36)).join(" ");
  const paths = Array.from({ length: 40 }, (_, i) => `personal/feed/${i}`);
  const fill = () => paths.forEach((path, i) => pull(a.store, path, text(i)));
  fill();
  a.store.put("personal/note/n", { "index.md": "# Kept\n\nneedle\n" });
  await world.settle();
  const size = ({ store }: Machine) => {
    store.db.sql.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    return fs.statSync(join(store.home, "state.db")).size;
  };
  const full = [a, b].map(size);
  for (const path of paths) a.store.delete(path, null, { mayReturn: true });
  await world.settle();
  for (const [i, m] of [a, b].entries()) {
    expect(m.store.shouldCompact).toBe(true);
    expect(m.store.collectGarbage()).toBeGreaterThan(40 * 4000);
    expect(m.store.shouldCompact).toBe(false);
    expect(size(m)).toBeLessThan(full[i]! / 5);
    expect(m.store.search("needle").map((r) => r.title)).toEqual(["Kept"]);
    expect(m.store.history("personal/note/n")).toHaveLength(1);
  }
  const usage = await a.sync.usage();
  expect(usage!.leaving).toBeGreaterThan(40 * 4000);
  expect(usage!.used).toBeLessThan(200);
  expect(await world.server.collectGarbage(Date.now() + 48 * 3600_000)).toBe(40);
  expect(await b.sync.usage()).toEqual({ used: usage!.used, leaving: 0 });
  // The server has nothing of it any more, although this device remembers that it had sent it.
  fill();
  await world.settle();
  expect(b.store.list("feed")).toHaveLength(40);
  expect(b.store.problems()).toEqual([]);
});

test("a store that an earlier version used learns what may return", () => {
  const dir = tempDir();
  const store = openStore(dir);
  for (const id of ["a", "b"]) pull(store, `personal/feed/${id}`, id);
  store.delete("personal/feed/a", null, { mayReturn: true });
  store.delete("personal/feed/b");
  store.close();
  const db = new DatabaseSync(join(dir, "home/state.db"));
  db.exec("DROP INDEX resources_wanted; ALTER TABLE resources DROP COLUMN wanted");
  db.close();
  const reopened = openStore(dir);
  expect(reopened.takeWanted()).toEqual([origin]);
  expect(reopened.takeWanted()).toEqual([]);
  expect(reopened.deleted().items.map((r) => r.title)).toEqual(["b"]);
});

test("clearing says who still collects, for data of each device by the device in the address", async () => {
  const dir = tempDir();
  const { laptop, server, join: connect } = await twoDevices(dir);
  for (const name of ["laptop", "server"]) fs.writeFileSync(join(dir, `${name}.login`), name);
  await install(laptop, publish(dir));
  await connect();
  const { id } = await laptop.subscribe({ extension: "mail", source: "sent" });
  await eventually(() => {
    expect(laptop.list({ prefix: "sent" })).toHaveLength(2);
    expect(laptop.status().devices).toHaveLength(2);
  });
  laptop.updateSubscription({ id, devices: [idOf(laptop)] });
  const by = (prefix: string) =>
    laptop.collected({ prefix }).collectedBy.flatMap(({ devices }) => devices);
  expect(by("personal/sent")).toEqual(["laptop"]);
  expect(by("personal/sent/server")).toEqual([]);
  expect(await laptop.clear({ prefix: "personal/sent/server" })).toEqual({ count: 1 });
  await eventually(() => expect(server.list({ prefix: "sent" })).toHaveLength(1));
});
