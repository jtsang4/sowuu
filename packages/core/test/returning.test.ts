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
  expect(await core.undelete({ uris: [uriOf("a")] })).toEqual({ restored: 0, waiting: 1, lost: 0 });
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
  expect(await core.undelete({ uris: [uriOf("a")] })).toEqual({ restored: 1, waiting: 0, lost: 0 });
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
  expect(await core.undelete({ uris: ["sowuu://personal/feed"] })).toMatchObject({ waiting: 2 });
  await core.runSubscription({ id });
  const { length } = feed.fetched();
  await core.runSubscription({ id });
  await core.runSubscription({ id });
  expect(feed.fetched()).toHaveLength(length);
  expect(titles(core)).toEqual(["C"]);
  expect(core.deleted()).toEqual({ items: [], count: 0, waiting: 2 });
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
  expect(await laptop.undelete({ uris: [uriOf("b")] })).toMatchObject({ waiting: 1 });
  await eventually(() => expect(titles(laptop)).toEqual(["A", "B", "C"]));
});

test("a source learns that the user deleted an item, and can leave it alone", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  const collector = `
    import { defineCollector } from "@sowuu/sdk";
    let n = 0;
    export default defineCollector((ctx) => ctx.source({
      id: "items", title: "Items", interval: 3600, relation: "own", writes: "feed",
      changes: async () => ({ items: ["left", "still"].map((id) => ({ id, version: String(n++) })) }),
      fetch: async ({ id, cleared }) => (id === "left" && cleared ? null : { title: id, body: "" }),
    }));`;
  const types = `import { defineTypes } from "@sowuu/sdk"; export default defineTypes(() => {});`;
  await install(core, publish(dir, { name: "feed", owns: ["feed"], collector, types }));
  const { id } = await core.subscribe(SOURCE);
  await eventually(() => expect(titles(core)).toEqual(["left", "still"]));
  await core.clear({ prefix: "personal/feed" });
  await core.runSubscription({ id });
  expect(titles(core)).toEqual(["still"]);
  // Now the user wants it back.
  await core.undelete({ uris: [uriOf("left")] });
  await core.runSubscription({ id });
  expect(titles(core)).toEqual(["left", "still"]);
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
  await core.undelete({ uris: [uriOf("slow")] });
  await eventually(() => expect(feed.fetched().filter((x) => x === "slow")).toHaveLength(3));
  core.remove({ uri: uriOf("other") });
  core.store.collectGarbage();
  await core.undelete({ uris: [uriOf("other")] });
  fs.writeFileSync(join(dir, "go"), "");
  await eventually(() => expect(titles(core)).toEqual(["Other", "Slowest"]));
});

test("what somebody writes in the place of a deleted item is theirs", async () => {
  const dir = tempDir();
  const feed = service(dir);
  feed.set(["a", "A"], ["b", "B"], ["c", "C"]);
  const core = await startCore(dir, "laptop");
  await install(core, publishFeed(dir));
  const { id } = await core.subscribe(SOURCE);
  await eventually(() => expect(titles(core)).toEqual(["A", "B", "C"]));
  const files = (item: string) => join(core.store.root, "personal/feed", item, "index.md");
  const original = fs.readFileSync(files("c"), "utf8");
  for (const item of ["a", "b", "c"]) core.remove({ uri: uriOf(item) });
  await eventually(() => expect(fs.existsSync(files("c"))).toBe(false));

  core.write({ uri: uriOf("a"), files: { "index.md": "# Mine\n" } });
  const put = (item: string, text: string) => {
    fs.mkdirSync(join(files(item), ".."), { recursive: true });
    fs.writeFileSync(files(item), text);
  };
  put("b", "# Mine too\n");
  put("c", original);
  await core.scan({});
  feed.set(["a", "A2"], ["b", "B2"], ["c", "C2"]);
  await core.runSubscription({ id });
  // The files of the item itself, put back, are the item again.
  await eventually(() => expect(titles(core)).toEqual(["C2", "Mine", "Mine too"]));
  expect(core.collected({ prefix: "feed" }).count).toBe(1);
  expect(await core.clear({ prefix: "feed" })).toEqual({ count: 1 });
  expect(titles(core)).toEqual(["Mine", "Mine too"]);
});

test("clearing leaves alone what this device never had, also in a space that it joins later", async () => {
  const world = new World();
  const [a, b] = [await world.add("laptop"), await world.add("desktop")];
  pull(a.store, "personal/feed/theirs", "Theirs");
  pull(b.store, "personal/feed/mine", "Mine");
  b.store.delete("personal/feed/mine", null, { mayReturn: true });
  await world.settle();
  for (const { store } of [a, b]) {
    expect(store.list("").map((r) => r.title)).toEqual(["Theirs"]);
    expect(store.deleted()).toMatchObject({ items: [], waiting: 1 });
  }
});

test("what was cleared by mistake returns from the device, without a source", async () => {
  const dir = tempDir();
  const feed = service(dir);
  feed.set(["a", "A"], ["b", "B"]);
  const core = await startCore(dir, "laptop");
  await install(core, publishFeed(dir));
  const { id } = await core.subscribe(SOURCE);
  await eventually(() => expect(titles(core)).toEqual(["A", "B"]));
  expect(await core.unsubscribe({ id, clear: true })).toEqual({ cleared: 2 });
  expect(await core.undelete({ uris: ["feed"] })).toEqual({ restored: 2, waiting: 0, lost: 0 });
  expect(titles(core)).toEqual(["A", "B"]);
});

test("a device that still has the content brings back what is wanted on another one", async () => {
  const { laptop, server, join: connect } = await twoDevices(tempDir());
  await connect();
  await met(laptop, server);
  const notes = ["one", "two"].map((n) => `personal/note/${n}`);
  for (const uri of notes) laptop.write({ uri, files: { "index.md": `# ${uri}\n` } });
  await eventually(() => expect(server.list({ prefix: "note" })).toHaveLength(2));
  await laptop.removeAll({ uris: notes });
  await eventually(() => expect(server.deleted().count).toBe(2));
  // As on a device that joined later, which knows only that they existed.
  server.store.db.run("DELETE FROM revisions WHERE json_extract(data, '$.deleted') = 0");
  expect(await server.undelete({ uris: notes })).toEqual({ restored: 0, waiting: 2, lost: 0 });
  await eventually(() => {
    for (const core of [laptop, server]) expect(core.list({ prefix: "note" })).toHaveLength(2);
  });
  expect(laptop.status().conflicts).toEqual([]);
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

test("what is wanted back returns from a device that was away and has the last copy", async () => {
  const note = "personal/note/n";
  const both = [ITEM, note];
  const cases = [true, false].flatMap((held) => [true, false].map((first) => ({ held, first })));
  for (const { held, first } of cases) {
    const world = new World();
    const a = await world.add("laptop");
    const b = await world.add("desktop");
    const away = await world.add("tablet");
    pull(a.store, ITEM, "A");
    a.store.put(note, { "index.md": "# Note\n" });
    await world.settle();
    for (const path of both) a.store.delete(path, null, { mayReturn: !held });
    for (const m of [a, b]) await m.cycle();
    // Only the device that was away still has the content.
    for (const { store } of [a, b])
      store.db.run("DELETE FROM revisions WHERE json_extract(data, '$.deleted') = 0");
    // It hears of the deletion and the wish either together or one after the other.
    if (!first) await away.cycle();
    for (const path of both) b.store.letReturn(path);
    for (const m of [b, away, b, a, away]) {
      await m.cycle();
      m.store.returnWanted();
    }
    await world.settle();
    for (const { store } of world.machines) {
      const titles = store.list("").map((r) => r.title);
      expect(titles.toSorted(), JSON.stringify({ held, first })).toEqual(["A", "Note"]);
      expect(store.notices()).toEqual([]);
    }
  }
});

test.each([true, false])(
  "no older version returns than the one that was deleted (%s)",
  async (hears) => {
    const note = "personal/note/n";
    const world = new World();
    const [a, away] = [await world.add("laptop"), await world.add("tablet")];
    a.store.put(note, { "index.md": "# Old\n" });
    await world.settle();
    const c = await world.add("desktop");
    a.store.put(note, { "index.md": "# New\n" });
    a.store.delete(note);
    // One of them hears of the deletion, and nobody of the version before it.
    for (const m of [a, c, ...(hears ? [away] : [])]) await m.cycle();
    c.store.letReturn(note);
    await c.cycle();
    for (const m of [away, c]) {
      await m.cycle();
      m.store.returnWanted();
    }
    expect(away.store.head(note)!.deleted).toBe(true);
    for (const m of [a, away, c]) {
      await m.cycle();
      m.store.returnWanted();
    }
    await world.settle();
    for (const { store } of world.machines)
      expect(store.list("").map((r) => r.title)).toEqual(["New"]);
  },
);

test("what an older Sowuu changed and deleted returns", async () => {
  const note = "personal/note/n";
  const world = new World();
  const [a, b] = [await world.add("laptop"), await world.add("desktop")];
  a.store.put(note, { "index.md": "# One\n" });
  a.store.delete(note);
  await world.settle();
  const { content = "" } = a.store.head(note)!;
  // It does not know the field, and keeps it in everything.
  const carry = (id: string) => {
    const sql = "UPDATE revisions SET data = json_set(data, '$.content', ?) WHERE id = ?";
    a.store.db.run(sql, content, id);
  };
  a.store.put(note, { "index.md": "# Two\n" });
  carry(a.store.head(note)!.id);
  await world.settle();
  a.store.delete(note);
  carry(a.store.head(note)!.id);
  await world.settle();
  const c = await world.add("tablet");
  await c.cycle();
  c.store.letReturn(note);
  for (const m of [c, b, a, c]) {
    await m.cycle();
    m.store.returnWanted();
  }
  await world.settle();
  for (const { store } of world.machines)
    expect(store.list("").map((r) => r.title)).toEqual(["Two"]);
});

test("whoever wants back an older version than the last one waits, and gets it when asking again", async () => {
  const { laptop, server, join: connect } = await twoDevices(tempDir());
  await connect();
  const uri = "personal/note/n";
  const write = (text: string) => laptop.write({ uri, files: { "index.md": `# ${text}\n` } });
  write("Old");
  await eventually(() => expect(server.list({ prefix: "note" })).toHaveLength(1));
  const old = server.store.history(uri).at(-1)!;
  write("New");
  laptop.remove({ uri });
  await eventually(() => {
    expect(server.deleted().count).toBe(1);
    expect(server.status().devices).toHaveLength(2);
  });
  // As if it had been away meanwhile, and nobody had the last version any more.
  server.store.db.run(
    "DELETE FROM revisions WHERE json_extract(data, '$.deleted') = 0 AND path = ? AND id != ?",
    uri,
    old.id,
  );
  laptop.store.db.run(
    "DELETE FROM revisions WHERE json_extract(data, '$.deleted') = 0 AND path = ?",
    uri,
  );
  expect(await server.undelete({ uris: [uri] })).toEqual({ restored: 0, waiting: 1, lost: 0 });
  expect(server.list({ prefix: "note" })).toEqual([]);
  expect(await server.undelete({ uris: [uri] })).toEqual({ restored: 1, waiting: 0, lost: 0 });
  await eventually(() => expect(laptop.list({ prefix: "note" })).toMatchObject([{ title: "Old" }]));
});

test("what is only cleared does not return from a device that was away", async () => {
  const world = new World();
  const [a, away] = [await world.add("laptop"), await world.add("tablet")];
  pull(a.store, ITEM, "A");
  await world.settle();
  clear(a.store);
  await a.cycle();
  pull(away.store, ITEM, "A2");
  await world.settle();
  for (const { store } of world.machines) expect(store.list("")).toEqual([]);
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

/** First one item for each file, and later one for all of them. */
const MERGING = `
import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { defineCollector } from "@sowuu/sdk";
export default defineCollector((ctx) => ctx.source({
  id: "items", title: "Items", interval: 3600, relation: "own", writes: "feed",
  async changes() {
    const step = [3, 2, 1].find((n) => existsSync(join(DIR, "step" + n))) ?? 0;
    const items = ["main", ...(step === 0 ? ["part", "removed", "lost"] : [])];
    return {
      items: items.map((id) => ({ id, version: id === "main" ? String(step) : "1" })),
      ...(step > 0 && { absorbed: [...["part", "removed", "never"].map((id) => ({ id, into: "main" })), { id: "lost", into: "nowhere" }] }),
    };
  },
  async fetch({ id, version, stored }) {
    appendFileSync(join(DIR, "stored"), JSON.stringify([id, version, stored?.title, stored?.files.length]) + "\\n");
    if (version === "1" && id === "main" && !existsSync(join(DIR, "works"))) throw new Error("Not now");
    const files = version === "1" ? { "part.md": "one", "log.txt": "x" } : version === "2" ? { "part.md": "two" } : { "Part.md": "three" };
    return { title: id, body: "", files: id === "main" && version !== "0" ? files : {}, keepsFiles: true };
  },
}));`;

test("an item that becomes part of another one goes when that is stored, and files stay", async () => {
  const dir = tempDir();
  const step = (name: string) => fs.writeFileSync(join(dir, name), "");
  const core = await startCore(dir, "laptop");
  await install(
    core,
    publish(dir, {
      name: "feed",
      owns: ["feed"],
      collector: MERGING,
      types: `import { defineTypes } from "@sowuu/sdk"; export default defineTypes(() => {});`,
    }),
  );
  const { id } = await core.subscribe(SOURCE);
  await eventually(() => expect(titles(core)).toEqual(["lost", "main", "part", "removed"]));
  core.remove({ uri: uriOf("removed") });

  // While the whole cannot be stored, its part stays.
  step("step1");
  await core.runSubscription({ id }).catch(() => {});
  expect(titles(core)).toEqual(["lost", "main", "part"]);
  step("works");
  await core.runSubscription({ id });
  // One without a whole that could have its content stays as well.
  expect(titles(core)).toEqual(["lost", "main"]);
  // Only what the user deleted is listed as deleted.
  expect(core.deleted()).toMatchObject({ items: [{ title: "removed" }], waiting: 1 });

  step("step2");
  await core.runSubscription({ id });
  const files = core.store.read("personal/feed/main")!.files.map((f) => f.path);
  expect(files.sort()).toEqual(["index.md", "log.txt", "part.md"]);
  expect(fs.readFileSync(join(core.store.root, "personal/feed/main/part.md"), "utf8")).toBe("two");
  // Some systems cannot have both, so a new name takes the place of the old one.
  step("step3");
  await core.runSubscription({ id });
  const renamed = core.store.read("personal/feed/main")!.files.map((f) => f.path);
  expect(renamed.sort()).toEqual(["Part.md", "index.md", "log.txt"]);
  // The extension sees what is stored.
  const calls = fs.readFileSync(join(dir, "stored"), "utf8").trim().split("\n");
  expect(calls).toContain('["main","0",null,null]');
  expect(calls.at(-1)).toBe('["main","3","main",3]');
});
