import * as fs from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ChangesRequest, ResourceChange } from "@sowuu/sdk";
import { expect, test } from "vite-plus/test";
import { changesSince } from "../src/changes.ts";
import type { Store } from "../src/store.ts";
import { install, met, publish, twoDevices } from "./mail.ts";
import { eventually, openStore, startCore, tempDir, write } from "./helpers.ts";
import { twoMachines, World } from "./sync-helpers.ts";

const DIARY = "personal/note/diary";
const pulled = { kind: "synced", origin: { extension: "feeds", source: "feed" } } as const;

const ask = (store: Store, request: ChangesRequest = {}) =>
  changesSince(store, request, (device) => device);
const markOf = (store: Store) => ask(store, { since: "now" }).mark;
/** What a reader learns of each resource, in short. */
const brief = (changes: ResourceChange[]) =>
  changes.map(({ uri, change, files }) => [
    uri.replace("sowuu://personal/", ""),
    change,
    ...(files ?? []).map(({ path, change, places = [] }) =>
      [
        path,
        change,
        ...places.flatMap((p) => [
          ...p.removed.map((l) => `-${l}`),
          ...p.added.map((l) => `+${l}`),
        ]),
      ].join(" "),
    ),
  ]);
const day = (offset: number) => {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
};

test("twenty changes of a long text are one, with the lines that differ and who wrote them", async () => {
  const store = openStore(tempDir());
  const old = Array.from({ length: 500 }, (_, i) => `Day ${i}`).join("\n");
  write(store, `${DIARY}/index.md`, `# Diary\n\n${old}\n`);
  await store.scan();
  const mark = markOf(store);
  for (let n = 1; n <= 20; n++) {
    const text = `# Diary\n\n${old.replace("Day 7\n", "Day seven\n")}\n${"Rain.\n".repeat(n)}`;
    store.put(DIARY, { "index.md": text }, { actor: "codex" });
  }
  write(store, `${DIARY}/index.md`, `# Diary\n\n${old.replace("Day 7\n", "Day seven\n")}\nRain.\n`);
  await store.scan();

  const { changes, ...rest } = ask(store, { since: mark });
  expect(brief(changes)).toEqual([
    ["note/diary", "changed", "index.md changed -Day 7 +Day seven +Rain."],
  ]);
  expect(changes[0]!.files![0]).toMatchObject({
    added: 2,
    removed: 1,
    places: [{ line: 10 }, { line: 503 }],
  });
  expect(changes[0]!.by).toEqual([
    { actor: "codex", device: "laptop" },
    { actor: null, device: "laptop" },
  ]);
  expect(store.revision(changes[0]!.before!)).toMatchObject({ path: DIARY, parent: null });
  expect(rest).toMatchObject({ collected: [], same: 0, rest: [] });
  expect(ask(store, { since: rest.since })).toEqual({ changes, ...rest });
  expect(ask(store, { since: rest.mark })).toMatchObject({ changes: [], mark: rest.mark });
});

test("files of one resource are new, changed, renamed, deleted, or no text", async () => {
  const store = openStore(tempDir());
  const at = (file: string) => `personal/folder/all/${file}`;
  write(store, at("index.md"), "# All\n");
  for (const name of ["a", "b", "c", "d"]) write(store, at(`${name}.md`), `text of ${name}\n`);
  write(store, at("photo.jpg"), new Uint8Array([1, 0, 2]));
  await store.scan();
  const since = markOf(store);
  write(store, at("a.md"), "text of a\nand more\n");
  fs.rmSync(join(store.root, at("b.md")));
  fs.renameSync(join(store.root, at("c.md")), join(store.root, at("moved.md")));
  write(store, at("d.md"), "text of d\r\n");
  write(store, at("new.md"), "fresh\n");
  write(store, at("photo.jpg"), new Uint8Array([1, 0, 3, 4]));
  await store.scan();
  const [change] = ask(store, { since }).changes;
  expect(change!.files).toEqual([
    {
      path: "a.md",
      change: "changed",
      size: 19,
      added: 1,
      removed: 0,
      places: [{ line: 2, removed: [], added: ["and more"] }],
    },
    {
      path: "b.md",
      change: "deleted",
      size: 10,
      added: 0,
      removed: 1,
      places: [{ line: 1, removed: ["text of b"], added: [] }],
    },
    { path: "d.md", change: "changed", size: 11, added: 0, removed: 0, places: [] },
    { path: "moved.md", change: "new", from: "c.md", size: 10 },
    {
      path: "new.md",
      change: "new",
      size: 6,
      added: 1,
      removed: 0,
      places: [{ line: 1, removed: [], added: ["fresh"] }],
    },
    { path: "photo.jpg", change: "changed", size: 4, reason: "binary" },
  ]);
});

test("what search does not take for text is not compared line by line either, and the other way round", () => {
  const store = openStore(tempDir());
  const path = "personal/note/health";
  const utf16 = (text: string) => Buffer.from(`\ufeff${text}`, "utf16le");
  store.put(path, {
    "index.md": "# Health\n",
    "check.pdf": "%PDF-1.4\n1 0 obj\n",
    "list.txt": utf16("salt\n"),
  });
  const { mark } = changesSince(store, { since: "now" }, () => null);
  store.put(path, {
    "index.md": "# Health\n",
    "check.pdf": "%PDF-1.4\n2 0 obj\n",
    "list.txt": utf16("salt\nplums\n"),
  });
  const [change] = changesSince(store, { since: mark }, () => null).changes;
  expect(change!.files).toMatchObject([
    { path: "list.txt", places: [{ added: ["plums"] }] },
    { path: "check.pdf", reason: "binary" },
  ]);
  expect(store.unsearched({})).toMatchObject([{ path: "check.pdf", reason: "binary" }]);
});

test("new, deleted, back, taken back, and what came and went", () => {
  const store = openStore(tempDir());
  const put = (id: string, text: string) => store.put(`personal/note/${id}`, { "index.md": text });
  const first = put("kept", "one\n");
  put("gone", "gone\n");
  const back = put("back", "before\n");
  store.delete("personal/note/back");
  const since = markOf(store);
  put("fresh", "---\ntitle: Fresh\ntags: [a]\n---\n\n# Fresh\n\nhello\n");
  put("other", '---\ntitle: "Other"\n---\n\n# A heading that says more\n');
  put("kept", "two\n");
  store.restore("personal/note/kept", first.id);
  put("short", "x\n");
  store.delete("personal/note/short");
  store.delete("personal/note/gone");
  store.restore("personal/note/back", back.id);
  put("back", "after\n");
  store.put("personal/system/thing/a", { "index.md": "x" }, { kind: "system" });
  const found = ask(store, { since });
  expect(brief(found.changes)).toEqual([
    ["note/back", "back", "index.md changed -before +after"],
    ["note/gone", "deleted"],
    // Without the title, which is known. Nothing else shows the fields and another heading.
    ["note/other", "new", "index.md new +# A heading that says more"],
    ["note/fresh", "new", "index.md new +tags: [a] +hello"],
  ]);
  expect(found.same).toBe(2);
  // Alone, a deleted resource shows what was lost.
  expect(brief(ask(store, { since, prefix: "personal/note/gone" }).changes)).toEqual([
    ["note/gone", "deleted", "index.md deleted -gone"],
  ]);
});

test("content from sources is counted, and listed one by one below a prefix", () => {
  const store = openStore(tempDir());
  const pull = (id: string, text: string) =>
    store.put(`personal/article/${id}`, { "index.md": `# ${id}\n\n${text}\n` }, pulled);
  for (let n = 0; n < 5; n++) pull(`old${n}`, "one");
  const since = markOf(store);
  for (let n = 0; n < 150; n++) pull(`n${n}`, "text");
  pull("old0", "two");
  store.markGone("personal/article/old1");
  store.put(DIARY, { "index.md": "mine\n" });
  store.collectGarbage();

  const found = ask(store, { since });
  expect(found.changes.map((c) => c.uri)).toEqual([`sowuu://${DIARY}`]);
  expect(found.collected).toEqual([
    {
      origin: { extension: "feeds", source: "feed" },
      type: "article",
      new: 150,
      changed: 2,
      deleted: 0,
      back: 0,
      conflicted: 0,
      titles: ["old1", "old0", "n149"],
    },
  ]);

  const uris: string[] = [];
  let next = since;
  for (let goesOn = true; goesOn;) {
    const part = ask(store, { since: next, prefix: "article" });
    uris.push(...part.changes.map(({ uri }) => uri));
    next = part.mark;
    goesOn = part.rest.length > 0;
  }
  expect(uris).toHaveLength(152);
  expect(new Set(uris).size).toBe(152);
  // Somebody else than the source did this.
  store.delete("personal/article/old2", "codex");
  expect(ask(store, { since }).collected).toMatchObject([
    { actor: "codex", type: "article", new: 0, changed: 0, deleted: 1 },
    { new: 150, changed: 2, deleted: 0 },
  ]);
  const one = ask(store, { since, prefix: "personal/article/old0" }).changes[0]!;
  expect(one).toMatchObject({ change: "changed", origin: { source: "feed" } });
  // The version from before is gone, so nobody can say what changed.
  expect(one.files).toBeUndefined();
  expect(one.shortened).toBeUndefined();
});

test("what a source wrote for the person is listed by when it was written, with its first sentence", () => {
  const store = openStore(tempDir());
  const since = markOf(store);
  const put = (type: string, id: string, text: string, source: string) =>
    store.put(
      `personal/${type}/${id}`,
      { "index.md": `---\ntitle: ${id}\n---\n${text}\n` },
      { kind: "synced", origin: { extension: "garden", source } },
    );
  put(
    "report",
    "week",
    "## Beds\n\n**Water** the [beans](sowuu://personal/bed/a) today. Rain on 3.5.",
    "week",
  );
  put("report", "frost", "# frost\n\n今晚有霜。把盆栽搬进来。", "week");
  put("report", "empty", "", "week");
  put("letter", "post", "Dear gardener. Hello.", "post");
  const by = (origin: { extension: string; source?: string }) =>
    origin.source === "week" ? "Garden week" : null;
  const answer = (request: ChangesRequest = {}) =>
    changesSince(store, { since, ...request }, (device) => device, by);

  const { authored = [], changes, collected } = answer();
  expect(authored.map(({ title, begins, sourceTitle }) => [title, begins, sourceTitle])).toEqual([
    ["frost", "今晚有霜。", "Garden week"],
    ["week", "Water the beans today.", "Garden week"],
  ]);
  expect(authored[0]).toMatchObject({ change: "new", origin: { extension: "garden" } });
  // A page with an empty body has nothing written for the person and belongs among the changes below.
  expect(changes).toMatchObject([
    { title: "empty", change: "new", origin: { extension: "garden" } },
  ]);
  expect(collected).toMatchObject([{ type: "letter", new: 1 }]);
  // Somebody who asks about a place gets everything there in one list.
  const below = answer({ prefix: "report" });
  expect(below.authored).toBeUndefined();
  expect(below.changes).toHaveLength(3);
  // It goes with the next answer, and nobody has to read what was deleted.
  expect(answer({ since: answer().mark }).authored).toBeUndefined();
  store.delete("personal/report/frost", "desktop");
  expect(answer().authored).toHaveLength(1);
  // Deleting an older report after the mark counts as a deletion, never as written for the person.
  const after = answer().mark;
  store.delete("personal/report/week", "desktop");
  expect(answer({ since: after }).authored).toBeUndefined();
  expect(answer({ since: after }).collected).toMatchObject([
    { actor: "desktop", type: "report", deleted: 1 },
  ]);
  // A numbered list begins with its first sentence, not its number.
  const beforeList = answer().mark;
  put("report", "ordered", "1. Prepare the blue room. Check the heater.\n2. Order towels.", "week");
  expect(answer({ since: beforeList }).authored).toMatchObject([
    { title: "ordered", begins: "Prepare the blue room." },
  ]);

  for (let n = 0; n < 220; n++) put("report", `n${n}`, "One.", "week");
  const many = answer();
  const counted = many.collected.filter(({ type }) => type === "report");
  expect(many.authored!.length + counted.reduce((sum, c) => sum + c.new, 0)).toBe(221);
});

test("what was written for the person counts as an import once the extension is off", async () => {
  const dir = tempDir();
  const { laptop, server, join } = await twoDevices(dir);
  await join();
  await met(laptop, server);
  const since = markOf(server.store);
  const source = publish(dir, {
    name: "garden",
    owns: ["watering"],
    types: `import { defineTypes } from "@sowuu/sdk"; export default defineTypes((ctx) => ctx.type({ id: "watering", title: "Watering" }));`,
    collector: `
      import { defineCollector } from "@sowuu/sdk";
      export default defineCollector((ctx) => ctx.source({
        id: "week", title: "Garden week", interval: 3600, relation: "own", authored: true, writes: "watering",
        changes: async () => ({ items: [{ id: "one", version: "1" }] }),
        fetch: async () => ({ title: "The week", body: "Water the beans." }),
      }));`,
  });
  await install(laptop, source);
  await laptop.subscribe({ extension: "garden", source: "week" });
  await eventually(() => expect(laptop.changes().authored).toHaveLength(1));
  expect(laptop.changes().authored).toMatchObject([
    { title: "The week", begins: "Water the beans.", sourceTitle: "Garden week" },
  ]);
  expect(laptop.changes().collected).toEqual([]);

  // Nothing about it is in the content, so an older version has nothing to misunderstand.
  const head = () => server.store.head("personal/watering/one");
  await eventually(() => expect(head()).toBeTruthy());
  expect(Object.keys(head()!.origin!)).not.toContain("authored");
  // The other device installs the extension by itself, sometimes after the content has arrived.
  await eventually(() => expect(server.listExtensions().map(({ id }) => id)).toContain("garden"));
  await eventually(() => expect(server.changes({ since }).authored).toHaveLength(1));
  await laptop.enableExtension({ id: "garden", enabled: false });
  expect(laptop.changes().authored).toBeUndefined();
  expect(laptop.changes().collected).toMatchObject([{ type: "watering", new: 1 }]);
});

test("a source for other people's content cannot claim authored, and bulk authored imports warn in check", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  const followed = publish(dir, {
    name: "postbox",
    owns: ["letter"],
    types: `import { defineTypes } from "@sowuu/sdk"; export default defineTypes(() => {});`,
    collector: `
      import { defineCollector } from "@sowuu/sdk";
      export default defineCollector((ctx) => ctx.source({
        id: "mail", title: "Postbox", interval: 3600, relation: "followed", authored: true, writes: "letter",
        changes: async () => ({ items: [{ id: "m1", version: "1" }] }),
        fetch: async () => ({ title: "Stranger", body: "Hello." }),
      }));`,
  });
  await expect(install(core, followed)).rejects.toThrow("followed");

  const bulk = publish(dir, {
    name: "flood",
    owns: ["digest"],
    types: `import { defineTypes } from "@sowuu/sdk"; export default defineTypes(() => {});`,
    collector: `
      import { defineCollector } from "@sowuu/sdk";
      export default defineCollector((ctx) => ctx.source({
        id: "many", title: "Flood", interval: 3600, relation: "own", authored: true, writes: "digest",
        changes: async () => ({ items: Array.from({ length: 12 }, (_, i) => ({ id: "d" + i, version: "1" })) }),
        fetch: async ({ id }) => ({ title: id, body: "One sentence." }),
      }));`,
  });
  await install(core, bulk);
  const report = await core.checkExtension({ id: "flood" });
  expect(report.warnings.some((w) => w.includes("authored"))).toBe(true);
  // Even if a subscription overrode relation to followed, those items are counted as imports.
  const sub = core.listSubscriptions().find((s) => s.extension === "flood")!;
  await core.unsubscribe({ id: sub.id, clear: true });
  const since = markOf(core.store);
  const { id } = await core.subscribe({ extension: "flood", source: "many", relation: "followed" });
  await core.runSubscription({ id });
  expect(core.changes({ since }).authored).toBeUndefined();
  expect(core.changes({ since }).collected).toMatchObject([{ type: "digest", back: 12 }]);
});

test("all parts of a long answer are about one moment, and the next answer begins there", () => {
  const store = openStore(tempDir());
  const put = (n: number, text: string) =>
    store.put(`personal/note/n${n}`, { "index.md": `${text} ${"x".repeat(1500)}\n` });
  for (let n = 0; n < 60; n++) put(n, "old");
  const old = store.head("personal/note/n0")!;
  const since = markOf(store);
  for (let n = 0; n < 60; n++) put(n, "new");
  const say = (changes: ResourceChange[]) =>
    changes.map(({ uri, change, files }) => {
      const places = files?.flatMap((file) => file.places ?? []) ?? [];
      const words = places.flatMap((p) => [...p.removed, ...p.added]).map((l) => l.split(" ")[0]);
      return [uri.replace(/.*\//, ""), change, ...words].join(" ");
    });
  const prefix = "personal/note";
  let part = ask(store, { since, prefix });
  const { changed } = part.rest[0]!;
  expect(part.changes.length + changed).toBe(60);
  expect(changed).toBeGreaterThan(20);
  expect(part.rest).toMatchObject([{ place: prefix, request: { prefix, since: part.mark } }]);
  const said = say(part.changes);
  const start = part.since;
  // The first part told of n58 and n59, and a later one will tell of n0 and n1.
  store.restore("personal/note/n0", old.id);
  store.delete("personal/note/n1");
  put(58, "newer");
  store.delete("personal/note/n59");
  while (part.rest.length > 0) {
    part = ask(store, part.rest[0]!.request);
    expect(part.since).toBe(start);
    expect(part.same).toBe(0);
    said.push(...say(part.changes));
  }
  expect(said).toEqual(Array.from({ length: 60 }, (_, n) => `n${59 - n} changed old new`));
  const next = ask(store, { since: part.mark, prefix });
  expect(say(next.changes)).toEqual([
    "n59 deleted",
    "n58 changed new newer",
    "n1 deleted",
    "n0 changed new old",
  ]);
  expect(ask(store, { since: next.mark, prefix }).changes).toEqual([]);
});

test("without a path, one answer shows some of each folder, counts the rest, and ends with all of it", async () => {
  const { a: laptop, b: desktop } = await twoMachines();
  const sync = async () => {
    for (const machine of [laptop, desktop, laptop]) await machine.cycle();
  };
  const store = laptop.store;
  const put = (path: string, text = "text") =>
    store.put(`personal/${path}`, { "index.md": `${text} ${"x".repeat(1500)}\n` });
  // Only their directories say what these are.
  put("recipe/soup/leek");
  for (let n = 0; n < 5; n++) put(`note/n${n}`);
  await sync();
  const since = markOf(store);
  // What two devices changed differently, and what was deleted, before everything else.
  desktop.store.put("personal/note/n0", { "index.md": "theirs\n" });
  put("note/n0", "ours");
  await sync();
  store.delete("personal/note/n1");
  put("recipe/soup/leek", "better");
  put("recipe/cake/plum");
  put("task/one");
  for (let n = 5; n < 105; n++) put(`note/n${n}`);

  const found = ask(store, { since });
  const places = found.changes.map(({ uri }) => uri.split("/")[3]);
  expect(places.filter((place) => place === "task")).toHaveLength(1);
  expect(places.filter((place) => place === "recipe")).toHaveLength(2);
  const notes = places.length - 3;
  expect(notes).toBeGreaterThan(3);
  const times = found.changes.map(({ time }) => time);
  expect(times).toEqual(times.toSorted((a, b) => b - a));
  const note = { new: 100 - notes, changed: 1, deleted: 1, back: 0, conflicted: 1 };
  const request = { prefix: "personal/note", since: found.since };
  expect(found.rest).toEqual([{ place: "personal/note", ...note, request }]);

  // The mark is behind all of it, and the rest can still be read as it was.
  expect(ask(store, { since: found.mark })).toMatchObject({ changes: [], rest: [] });
  put("note/n50", "later");
  const all: ResourceChange[] = [];
  for (let next: ChangesRequest | undefined = request; next;) {
    const part = ask(store, next);
    all.push(...part.changes);
    next = part.rest[0]?.request;
  }
  expect(all).toHaveLength(102);
  expect(all.find(({ uri }) => uri.endsWith("/n50"))).toMatchObject({ change: "new" });
  expect(all.at(-1)).toMatchObject({ uri: "sowuu://personal/note/n0", conflicted: true });
});

test("what does not fit from several folders below one is counted where all of it lies", () => {
  const store = openStore(tempDir());
  const since = markOf(store);
  for (let n = 0; n < 90; n++) {
    const path = `personal/recipe/${n % 2 ? "soup" : "cake"}/n${n}`;
    store.put(path, { "index.md": `${"x".repeat(1500)}\n` });
  }
  const { changes, rest } = ask(store, { since });
  expect(rest).toMatchObject([{ place: "personal/recipe", new: 90 - changes.length }]);
  expect(ask(store, rest[0]!.request).changes[0]).toMatchObject({ type: "recipe/soup" });
});

test("a version that a source replaced while somebody read a long answer is still mentioned", () => {
  const store = openStore(tempDir());
  const pull = (n: number, text: string) =>
    store.put(`personal/article/n${n}`, { "index.md": `${text}\n` }, pulled);
  pull(0, "before");
  const since = markOf(store);
  for (let n = 0; n < 250; n++) pull(n, "one");
  const first = ask(store, { since, prefix: "article" });
  const { new: left, changed } = first.rest[0]!;
  expect(left).toBeGreaterThan(0);
  pull(249, "two");
  pull(0, "# Later title");
  store.db.setKv("compact", true);
  store.collectGarbage();
  const second = ask(store, { since: first.mark, prefix: "article" });
  expect(second.changes).toHaveLength(left + changed);
  expect(second.changes.at(-1)).toMatchObject({
    uri: "sowuu://personal/article/n0",
    change: "changed",
    title: "n0",
  });
  expect(second.changes.at(-1)?.shortened).toBeUndefined();
  const next = ask(store, { since: second.mark, prefix: "article" });
  expect(brief(next.changes)).toEqual([
    ["article/n0", "changed"],
    ["article/n249", "changed"],
  ]);
});

test("a later part has the title and fields from then, without a second copy of the metadata", () => {
  const store = openStore(tempDir());
  const since = markOf(store);
  const put = (title: string) =>
    store.put(DIARY, {
      "index.md": `---\ntitle: ${title}\nexcerpt: ${"z".repeat(30_000)}\n---\n`,
    });
  const shown = put("Morning");
  const first = ask(store, { since });
  expect(JSON.stringify(first).length).toBeLessThan(2000);
  put("Evening");
  const detail = ask(store, { since: first.since, prefix: DIARY });
  expect(detail.changes[0]).toMatchObject({ title: "Morning", revision: shown.id });
  expect(JSON.stringify(detail)).not.toContain("Evening");
  expect(ask(store, { since: first.mark }).changes[0]?.title).toBe("Evening");
});

test("reading the rest of a shortened change compares the same versions", () => {
  const store = openStore(tempDir());
  const put = (text: string) => store.put(DIARY, { "index.md": text });
  put("first");
  const since = markOf(store);
  const shown = put("new line\n".repeat(40));
  const answer = ask(store, { since });
  expect(answer.changes[0]?.shortened).toBe(true);
  put("later");
  const detail = ask(store, { since: answer.since, prefix: DIARY });
  expect(detail.changes[0]).toMatchObject({ revision: shown.id, files: [{ added: 40 }] });
  expect(ask(store, { since: answer.mark }).changes[0]?.before).toBe(shown.id);
});

test("what is too long is shortened and says so, and is complete for one resource", () => {
  const store = openStore(tempDir());
  const files = (text: string) =>
    Object.fromEntries(Array.from({ length: 40 }, (_, n) => [`f${n}.md`, `${text}\n`.repeat(30)]));
  const long = "很长的一段话，".repeat(200);
  store.put("personal/folder/all", { "index.md": `${long}旧${long}\n`, ...files("old") });
  const since = markOf(store);
  store.put("personal/folder/all", { "index.md": `${long}新${long}\n`, ...files("new") });
  const [change] = ask(store, { since }).changes;
  expect(change).toMatchObject({ shortened: true, moreFiles: 33 });
  expect(change!.files).toHaveLength(8);
  const [place] = change!.files![0]!.places!;
  expect(place!.removed[0]).toMatch(/^….*旧.*…$/u);
  expect(place!.added[0]).toMatch(/^….*新.*…$/u);
  const lines = change!.files!.flatMap((f) => f.places!.flatMap((p) => [...p.removed, ...p.added]));
  expect(lines).toHaveLength(24);

  const [all] = ask(store, { since, prefix: "personal/folder/all" }).changes;
  expect(all!.shortened).toBeUndefined();
  expect(all!.files).toHaveLength(41);
  expect(all!.files![0]!.places![0]!.added[0]).toBe(`${long}新${long}`);
  expect(all!.files![40]).toMatchObject({ added: 30, removed: 30 });
});

test("the Overview counts every author before it groups the rest, and only hides the answer itself", async () => {
  const { a, b } = await twoMachines();
  const spacing = "personal/log/spacing";
  b.store.put(spacing, { "index.md": "line\n" });
  const since = markOf(b.store);
  b.store.put(spacing, { "index.md": "\nline\r\n" });
  a.store.put(DIARY, { "index.md": "elsewhere" }, { actor: "desktop" });
  await a.cycle();
  await b.sync.sync();
  const overview = { shown: [] as string[], cards: [] as string[] };
  const put = (id: string, actor: string, text = id) =>
    b.store.put(`personal/log/${id}`, { "index.md": text }, { actor });
  for (let i = 0; i < 220; i++) {
    const { id } = put(`open${i}`, "helper");
    overview.shown.push(id);
  }
  const question = put("ask", "helper");
  overview.cards.push(question.id);
  put("ask", "desktop", "yes");
  put("mixed", "helper");
  put("mixed", "desktop", "edited");
  for (let i = 0; i < 210; i++) put(`entry${i}`, "desktop");
  const count = () => {
    const answer = changesSince(b.store, { since, overview }, () => "Same name");
    expect("own" in answer).toBe(false);
    const { changes, rest, answered } = answer;
    return [changes.length + rest.reduce((n, r) => n + r.new, 0), answered];
  };
  expect(count()).toEqual([212, true]);
  put("ask", "helper", "new information");
  expect(count()).toEqual([213, false]);
});

test("a new page with many fields still shows its first words, each line once", () => {
  const store = openStore(tempDir());
  const mark = markOf(store);
  const fields = Array.from({ length: 12 }, (_, n) => `field${n}: ${n}`).join("\n");
  const page = (text: string) => `---\ntitle: Lid\n${fields}\n---\n# Lid\n\n${text}\n`;
  store.put("personal/note/short", { "index.md": page("May we lift it?") });
  store.put("personal/note/long", { "index.md": page("One\nTwo\nThree\nFour\nFive\nSix") });
  const linesOf = (path: string) => {
    const { changes } = ask(store, { since: mark });
    const { files } = changes.find(({ uri }) => uri.endsWith(path))!;
    return files![0]!.places!.map(({ line, added }) => [line, added.length, added.at(-1)]);
  };
  expect(linesOf("note/short")).toEqual([
    [3, 7, "field6: 6"],
    [18, 1, "May we lift it?"],
  ]);
  expect(linesOf("note/long")).toEqual([
    [3, 4, "field3: 3"],
    [18, 4, "Four"],
  ]);
});

test("a mark is refused where it does not count, and a day is not", () => {
  const dir = tempDir();
  const laptop = openStore(join(dir, "a"), "laptop");
  const desktop = openStore(join(dir, "b"), "desktop");
  for (const store of [laptop, desktop]) {
    store.put(DIARY, { "index.md": "one\n" });
    store.put("personal/todo/a", { "index.md": "two\n" });
  }
  const mark = markOf(laptop);
  expect(mark).toMatch(/^laptop-2-[0-9a-f]{6}$/);
  expect(() => ask(desktop, { since: mark })).toThrow('is from the device "laptop"');
  expect(() => ask(laptop, { since: mark.replace("-2-", "-1-") })).toThrow("does not fit");
  expect(() => ask(laptop, { since: mark.replace("-2-", "-9-") })).toThrow("does not fit");
  for (const since of ["nonsense", "2027-02-30", "2027-1-1"]) {
    expect(() => ask(laptop, { since })).toThrow("neither a mark");
  }
  // Whoever asked about tasks only has heard nothing of the notes.
  const tasks = ask(laptop, { prefix: "todo" }).mark;
  expect(() => ask(laptop, { since: tasks })).toThrow("only knows what was said about todo");
  expect(ask(laptop, { since: tasks, prefix: "personal/todo/a" }).changes).toEqual([]);
  expect(() => ask(laptop, { since: tasks.split("/")[0] })).toThrow("does not fit");
  // The type `note/diary` has the same name as the end of an address.
  const type = ask(laptop, { prefix: "note/diary" }).mark;
  expect(() => ask(laptop, { since: type, prefix: DIARY })).toThrow("only knows what was said");

  expect(ask(laptop, { since: day(0) }).changes).toHaveLength(2);
  expect(ask(laptop).changes).toHaveLength(2);
  expect(ask(laptop, { since: day(1) }).changes).toHaveLength(0);
});

test("after a backup was restored, marks from before it count, and later ones do not", () => {
  const dir = tempDir();
  const backup = tempDir();
  const home = join(dir, "home");
  let store = openStore(dir);
  const put = (id: string) => store.put(`personal/note/${id}`, { "index.md": `${id}\n` });
  const pull = (text: string) => store.put("personal/article/a", { "index.md": text }, pulled);
  const reopen = (between = () => {}) => {
    store.close();
    between();
    store = openStore(dir);
  };
  put("a");
  const early = markOf(store);
  put("b");
  const last = markOf(store);
  reopen(() => fs.cpSync(home, backup, { recursive: true }));
  for (let n = 0; n < 250; n++) pull(`${n}\n`);
  for (let n = 0; n < 250; n++) put(`lost${n}`);
  const { mark: part, rest } = ask(store, { since: last, prefix: "note" });
  expect(rest).toHaveLength(1);
  const late = markOf(store);
  // To start again is no reason to refuse a mark.
  reopen();
  expect(ask(store, { since: late }).changes).toEqual([]);
  expect(ask(store, { since: part, prefix: "note" }).changes).not.toEqual([]);

  reopen(() => {
    for (const path of [home, store.root]) fs.rmSync(path, { recursive: true });
    fs.cpSync(backup, home, { recursive: true });
  });
  // As many changes as before, and most of them forgotten.
  for (let n = 0; n < 600; n++) pull(`again ${n}\n`);
  store.collectGarbage();
  for (const since of [part, late]) expect(() => ask(store, { since })).toThrow("does not fit");
  for (const since of [early, last]) {
    expect(ask(store, { since }).collected).toMatchObject([{ type: "article", new: 1 }]);
  }
});

test.each(["before", "after"])(
  "a restored backup edited by an older program %s upgrade",
  (when) => {
    const dir = tempDir();
    const home = join(dir, "home");
    const backup = tempDir();
    const store = openStore(dir);
    store.put(DIARY, { "index.md": "first" });
    if (when === "before") {
      store.db.sql.exec("DROP TRIGGER moves_first; DROP TRIGGER moves_next; DROP TABLE moves");
      store.db.setKv("movesNoted", undefined);
    }
    store.close();
    fs.cpSync(home, backup, { recursive: true });

    // The older program changes the head without doing anything else about moves.
    const edit = (id: string) => {
      const db = new DatabaseSync(join(home, "state.db"));
      db.prepare(
        "INSERT INTO revisions SELECT ?, path, json_set(data, '$.id', ?) FROM revisions",
      ).run(id, id);
      db.prepare("UPDATE resources SET head = ?").run(id);
      db.close();
      return openStore(dir);
    };
    const first = edit("one");
    const since = markOf(first);
    first.close();
    fs.rmSync(home, { recursive: true });
    fs.cpSync(backup, home, { recursive: true });
    const second = edit("two");
    expect(() => ask(second, { since })).toThrow("does not fit");
  },
);

test("a change from another device counts when it arrives, however old it is", async () => {
  const { a, b } = await twoMachines();
  // Both have the same version at the same position.
  expect(() => ask(b.store, { since: markOf(a.store) })).toThrow('from the device "laptop-device"');
  write(a.store, `${DIARY}/index.md`, "one\ntwo\nthree\nfour\nfive\n");
  await a.cycle();
  await b.cycle();
  const since = markOf(b.store);
  a.store.put(DIARY, { "index.md": "one!\ntwo\nthree\nfour\nfive\n" }, { actor: "codex" });
  a.store.db.run(
    "UPDATE revisions SET data = json_set(data, '$.time', 1000) WHERE id = ?",
    a.store.head(DIARY)!.id,
  );
  await a.sync.sync();
  write(b.store, `${DIARY}/index.md`, "one\ntwo\nthree\nfour\nfive!\n");
  await b.cycle();
  const [change, ...others] = ask(b.store, { since }).changes;
  expect(others).toEqual([]);
  expect(brief([change!])).toEqual([
    ["note/diary", "changed", "index.md changed -one +one! -five +five!"],
  ]);
  // Both sides of the merge, and not the device that only put them together.
  expect(change!.by).toEqual([
    { actor: null, device: b.store.device.id },
    { actor: "codex", device: a.store.device.id },
  ]);
  expect(ask(b.store, { since: day(0), prefix: DIARY }).changes).toHaveLength(1);
});

test("says when something was written, and not only when it arrived", async () => {
  const { a, b } = await twoMachines();
  const since = markOf(b.store);
  const backdate = (store: Store, path: string, time: number) =>
    store.db.run(
      "UPDATE revisions SET data = json_set(data, '$.time', ?) WHERE id = ?",
      time,
      store.head(path)!.id,
    );
  const [monday, future] = [Date.parse("2026-12-28T10:00"), Date.now() + 9_000_000];
  a.store.put("personal/note/late", { "index.md": "a week offline\n" });
  backdate(a.store, "personal/note/late", monday);
  // The clock of that device is wrong.
  a.store.put("personal/note/early", { "index.md": "from tomorrow\n" });
  backdate(a.store, "personal/note/early", future);
  await a.sync.sync();
  await b.cycle();
  const found = ask(b.store, { since }).changes;
  const of = (id: string) => found.find(({ uri }) => uri.endsWith(id))!;
  expect(of("late").written).toBe(monday);
  expect(of("late").time).toBeGreaterThan(monday + 1000);
  expect(of("early").written).toBe(of("early").time);

  // A merge is no new text, so it is as old as the newer of its two sides.
  const text = (first: string, last: string) => `${first}\ntwo\nthree\nfour\n${last}\n`;
  write(a.store, `${DIARY}/index.md`, text("one", "five"));
  await a.cycle();
  await b.cycle();
  const mark = markOf(b.store);
  a.store.put(DIARY, { "index.md": text("one!", "five") });
  backdate(a.store, DIARY, monday);
  await a.sync.sync();
  b.store.put(DIARY, { "index.md": text("one", "five!") });
  backdate(b.store, DIARY, monday + 60_000);
  await b.cycle();
  const [merged] = ask(b.store, { since: mark }).changes;
  expect(merged!.by).toHaveLength(2);
  expect(merged!.written).toBe(monday + 60_000);
});

test("of a conflict, one sees what the other side wrote", async () => {
  const { a, b } = await twoMachines();
  write(a.store, `${DIARY}/index.md`, "same\nold\n");
  await a.cycle();
  await b.cycle();
  const since = markOf(b.store);
  write(a.store, `${DIARY}/index.md`, "same\nfrom a\n");
  await a.cycle();
  write(b.store, `${DIARY}/index.md`, "same\nfrom b\n");
  await b.cycle();
  const [change] = ask(b.store, { since }).changes;
  expect(change!.conflicted).toBe(true);
  expect(brief([change!])[0]).toEqual([
    "note/diary",
    "changed",
    "index.md changed -old +from a",
    expect.stringMatching(/^conflicts\/desktop-device-\w+\/index.md new -old \+from b$/),
  ]);
});

test("content from a source that changed back is not taken for what somebody saw in between", async () => {
  const { a } = await twoMachines();
  const pull = (text: string) => a.store.put("personal/article/a", { "index.md": text }, pulled);
  pull("one\n");
  await a.cycle();
  // The server keeps the first version until the next exchange. Only the second one is dropped.
  pull("two\n");
  const since = markOf(a.store);
  pull("one\n");
  const answer = () => ask(a.store, { since }).collected;
  expect(answer()).toMatchObject([{ changed: 1 }]);
  a.store.collectGarbage();
  expect(answer()).toMatchObject([{ changed: 1 }]);
});

test("a mark inside a gap left by older cleanup cannot borrow the preceding content", async () => {
  const { a } = await twoMachines();
  const path = "personal/article/a";
  const pull = (text: string) => a.store.put(path, { "index.md": text }, pulled);
  const other = (text: string) => a.store.put("personal/article/b", { "index.md": text }, pulled);
  other("old");
  pull("one\n");
  await a.cycle();
  const early = markOf(a.store);
  const missing = pull("two\n");
  const during = markOf(a.store);
  a.store.put(DIARY, { "index.md": "notes\n" });
  const later = markOf(a.store);
  pull("one\n");
  // Another resource crossing the same gap still has its direct successor.
  other("new");
  a.store.db.run("UPDATE resources SET inflight = head WHERE path = 'personal/article/b'");
  other("old");
  a.store.collectGarbage();
  // Older cleanup also removed the record that this revision had been current.
  a.store.db.run("DELETE FROM moves WHERE revision = ?", missing.id);
  a.restart();
  expect(ask(a.store, { since: early }).collected).toEqual([]);
  for (const since of [during, later]) {
    expect(ask(a.store, { since }).collected).toMatchObject([{ changed: 1 }]);
    const [item] = ask(a.store, { since, prefix: path }).changes;
    expect(item?.change).toBe("changed");
    expect(item?.before).toBeUndefined();
    expect(item?.files).toBeUndefined();
    expect(ask(a.store, { since, prefix: "personal/article/b" }).same).toBe(1);
  }
});

test("a remote parent cannot prove what was current here during a gap", async () => {
  const { a, b } = await twoMachines();
  const path = "personal/article/a";
  const first = a.store.put(path, { "index.md": "one" }, pulled);
  await a.cycle();
  await b.cycle();
  const missing = a.store.put(path, { "index.md": "two" }, pulled);
  const since = markOf(a.store);
  a.store.put(path, { "index.md": "three" }, pulled);
  a.store.collectGarbage();
  a.store.db.run("DELETE FROM moves WHERE revision = ?", missing.id);

  // The server sees only the last version from b, on top of the first one from a.
  b.store.put(path, { "index.md": "four" }, pulled);
  const latest = b.store.put(path, { "index.md": "one" }, pulled);
  await b.cycle();
  await a.cycle();
  expect(a.store.head(path)).toMatchObject({ id: latest.id, parent: first.id });
  expect(ask(a.store, { since }).collected).toMatchObject([{ changed: 1 }]);
});

test("collecting garbage and a compact database change no answer", () => {
  const store = openStore(tempDir());
  const marks: string[] = [];
  const pull = (text: string) => store.put("personal/article/a", { "index.md": text }, pulled);
  const step = (work: () => unknown) => {
    work();
    marks.push(markOf(store));
  };
  step(() => store.put(DIARY, { "index.md": "one\n" }));
  for (let n = 0; n < 5; n++) step(() => pull(`${n}\n`));
  step(() => store.delete("personal/article/a", null, { mayReturn: true }));
  step(() => pull("again\n"));
  step(() => pull("and again\n"));
  step(() => store.put(DIARY, { "index.md": "two\n" }));
  const answers = () =>
    marks.map((since) => {
      const { changes, collected } = ask(store, { since });
      return [brief(changes), collected.map(({ titles: _, ...rest }) => rest)];
    });
  const before = answers();
  const count = () => store.db.get<{ n: number }>("SELECT count(*) AS n FROM moves")!.n;
  expect(count()).toBe(10);
  store.db.setKv("compact", true);
  store.collectGarbage();
  expect(count()).toBe(6);
  expect(answers()).toEqual(before);
});

test("an older store knows from its history what changed, and an older program keeps noting it", async () => {
  const dir = tempDir();
  const before = openStore(dir);
  const write = (id: string, text: string, time: number, device = "laptop") => {
    const { id: revision } = before.put(`personal/note/${id}`, {
      "index.md": `${text}\n`,
      "route.txt": "harbour",
    });
    const sql =
      "UPDATE revisions SET data = json_set(data, '$.time', ?, '$.device', ?) WHERE id = ?";
    before.db.run(sql, time, device, revision);
  };
  const at = (offset: number) => new Date(`${day(offset)}T12:00`).getTime();
  write("a", "one", at(-9));
  write("b", "one", at(-9));
  write("a", "two", at(-3));
  // It was made long ago on a device that was away, and came after the change of three days ago.
  write("b", "late", at(-8), "phone");
  before.put("personal/article/x", { "index.md": "1\n" }, pulled);
  before.put("personal/article/x", { "index.md": "2\n" }, pulled);
  before.collectGarbage();
  before.db.sql.exec(`
    DROP TRIGGER moves_first; DROP TRIGGER moves_next; DROP TABLE moves; DROP TABLE marks;
    DROP TABLE search_files; UPDATE search SET body = '';
  `);
  before.db.setKv("movesNoted", undefined);
  before.close();

  const store = openStore(dir);
  const found = ask(store, { since: day(-4) });
  expect(brief(found.changes)).toEqual([
    ["note/b", "changed", "index.md changed -one +late"],
    ["note/a", "changed", "index.md changed -one +two"],
  ]);
  expect(found.collected).toMatchObject([{ new: 0, changed: 1 }]);
  expect(found.notedFrom).toBeGreaterThan(at(-1));
  const { mark } = found;
  await eventually(() => expect(store.indexing).toBe(false));
  const storePosition = store.lastMove();
  expect(store.search("harbour")).toHaveLength(2);
  expect(ask(store, { since: mark })).toMatchObject({ changes: [], collected: [], same: 0, mark });
  store.close();

  // The older program changes one resource and rewrites the search text of both.
  const older = new DatabaseSync(join(dir, "home", "state.db"));
  older.exec(`
    INSERT INTO revisions SELECT 'r1', path, json_set(data, '$.id', 'r1')
      FROM revisions WHERE path = 'personal/note/a' ORDER BY rowid LIMIT 1;
    UPDATE resources SET head = 'r1' WHERE path = 'personal/note/a';
    UPDATE search SET body = '' WHERE path LIKE 'personal/note/%';
  `);
  older.close();
  const again = openStore(dir);
  await eventually(() => expect(again.indexing).toBe(false));
  expect(again.search("harbour")).toHaveLength(2);
  expect(again.search("one")).toMatchObject([{ uri: "sowuu://personal/note/a" }]);
  const later = ask(again, { since: mark });
  expect(brief(later.changes)).toEqual([["note/a", "changed", "index.md changed -two +one"]]);
  expect(later.notedFrom).toBeUndefined();
  expect(again.lastMove()).toBe(storePosition + 1);
});

test("a day can miss a late arrival before the upgrade, even when the answer is empty", () => {
  const dir = tempDir();
  const before = openStore(dir);
  before.put(DIARY, { "index.md": "arrived today" });
  before.db.run("UPDATE revisions SET data = json_set(data, '$.time', 1000, '$.device', 'phone')");
  before.db.setKv("movesNoted", undefined);
  before.close();

  const store = openStore(dir);
  const answer = ask(store, { since: day(-1) });
  expect(answer.changes).toEqual([]);
  expect(answer.notedFrom).toBeGreaterThan(1000);
  expect(ask(store, { since: answer.mark }).notedFrom).toBeUndefined();
  expect(ask(store, { since: day(1) }).notedFrom).toBeUndefined();
});

test("an older store does not take a side of a merge for what was there", async () => {
  const { a, b } = await twoMachines();
  const text = "one\ntwo\nthree\nfour\nfive\n";
  const age = (store: Store, offset: number, path = DIARY) =>
    store.db.run(
      "UPDATE revisions SET data = json_set(data, '$.time', ?) WHERE path = ? AND id = (SELECT head FROM resources r WHERE r.path = revisions.path)",
      new Date(`${day(offset)}T12:00`).getTime(),
      path,
    );
  // What both devices began with.
  age(b.store, -10, "personal/note/n");
  write(a.store, `${DIARY}/index.md`, text);
  await a.store.scan();
  age(a.store, -9);
  await a.cycle();
  await b.cycle();
  write(a.store, `${DIARY}/index.md`, text.replace("five", "five of a"));
  await a.store.scan();
  age(a.store, -4);
  await a.cycle();
  write(b.store, `${DIARY}/index.md`, text.replace("one", "one of b"));
  await b.store.scan();
  age(b.store, -3);
  await b.cycle();
  b.store.db.setKv("movesNoted", undefined);
  b.store.close();
  const [change] = ask(openStore(b.dir, "desktop-device"), {
    since: day(-2),
    prefix: DIARY,
  }).changes;
  // The line of b was there already.
  expect(brief([change!])).toEqual([
    ["note/diary", "changed", "index.md changed -five +five of a"],
  ]);
  expect(change!.by).toEqual([{ actor: null, device: a.store.device.id }]);
});

test("extensions and the app get the same answer", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  core.write({ uri: DIARY, files: { "index.md": "one\n" }, actor: "claude-code" });
  const { changes } = core.changes();
  expect(changes).toMatchObject([
    { uri: `sowuu://${DIARY}`, change: "new", by: [{ actor: "claude-code", device: "laptop" }] },
  ]);
  const source = publish(dir, {
    name: "digest",
    owns: ["digest"],
    types: `
      import { defineTypes } from "@sowuu/sdk";
      export default defineTypes((ctx) => ctx.type({
        id: "digest", title: "Digest",
        create: {
          input: { since: { type: "string" } },
          async run({ input }) {
            const found = await ctx.resources.changes(input);
            return { title: "Digest", body: JSON.stringify(found) };
          },
        },
      }));`,
    collector: `import { defineCollector } from "@sowuu/sdk"; export default defineCollector(() => {});`,
  });
  await install(core, source);
  const digest = async (since: string) => {
    const call = { target: "digest", action: "create", actor: "test", input: { since } };
    const { uri } = await core.act(call);
    return JSON.parse(core.read({ uri })!.body) as unknown;
  };
  const { since, ...rest } = core.changes({ since: day(0) });
  expect(await digest(day(0))).toEqual({ since, ...rest });
  await expect(digest("phone-1-abcdef")).rejects.toThrow('from the device "phone"');
});

test("changes, diff and history agree when a move is ambiguous or a PDF looks like text", async () => {
  const core = await startCore(tempDir(), "desk");
  const uri = "sowuu://" + DIARY;
  const put = (files: Record<string, string>) =>
    core.store.put(DIARY, { "index.md": "# Trip", ...files });
  put({ a: "same", b: "same", c: "", "map.pdf": "%PDF-1" });
  const since = markOf(core.store);
  put({ d: "same", e: "", "map.pdf": "%PDF-2" });
  const files = core.changes({ since }).changes[0]!.files!;
  const diff = (await core.compare({ uri })).files;
  expect(files.map((f) => [f.path, f.from, f.reason])).toEqual(
    diff.map((f) => [f.file, f.from, f.why]),
  );
  expect((await core.history({ uri }))[0]!.changes).toEqual(
    diff.map(({ file, change }) => ({ file, change })),
  );
});

test("multi-file changes put the file changed last first, even for a new resource", () => {
  const store = openStore(tempDir());
  const start = markOf(store);

  // 1. New resource with frontmatter flips on index.md and a result file added last.
  const req = "personal/item/ferry";
  const body = "On 28 December Nessa asked to check before broadcast.\n";
  store.put(req, { "index.md": `---\ntitle: Ask Nessa?\nstatus: open\n---\n${body}` });
  const afterAsk = markOf(store);
  store.put(req, { "index.md": `---\ntitle: Ask Nessa?\nstatus: doing\n---\n${body}` });
  store.put(req, {
    "index.md": `---\ntitle: Ask Nessa?\nstatus: done\n---\n${body}`,
    "results/2027-01-01.md": "---\nauthor: agent\n---\nI sent the email to Nessa.\n",
  });
  for (const since of [start, afterAsk]) {
    const [found] = ask(store, { since, prefix: req }).changes;
    expect(found!.files![0]!.path).toBe("results/2027-01-01.md");
    expect(found!.files![0]!.places!.flatMap((p) => p.added)).toContain(
      "I sent the email to Nessa.",
    );
  }

  // 2. Note with pictures: showable text stays ahead of binary files, even when >=8 pictures are added later.
  const together = "personal/note/coast";
  store.put(together, {
    "index.md": "# Coast\n\nWaves at dusk.\n",
    "photo.jpg": new Uint8Array([1, 0, 2]),
  });
  expect(
    ask(store, { since: start, prefix: together }).changes[0]!.files!.map((f) => f.path),
  ).toEqual(["index.md", "photo.jpg"]);
  const binaryFirst = "personal/note/alphabet";
  store.put(binaryFirst, { "index.md": "# Alphabet\n" });
  const afterAlpha = markOf(store);
  store.put(binaryFirst, {
    "index.md": "# Alphabet\n",
    "a.png": new Uint8Array([1, 0, 4]),
    "z.md": "Words after the picture.\n",
  });
  expect(
    ask(store, { since: afterAlpha })
      .changes.find((c) => c.uri.endsWith(binaryFirst))!
      .files!.map((f) => f.path),
  ).toEqual(["z.md", "a.png"]);
  const addedLater = "personal/note/harbor";
  store.put(addedLater, { "index.md": "# Harbor\n\nBoats at anchor.\n" });
  const afterHarbor = markOf(store);
  const gallery: Record<string, string | Uint8Array> = {
    "index.md": "# Harbor\n\nBoats at anchor.\n",
  };
  for (let i = 1; i <= 9; i++) gallery[`p${i}.jpg`] = new Uint8Array([1, 0, i]);
  store.put(addedLater, gallery);
  const harbor = ask(store, { since: start }).changes.find((c) => c.uri.endsWith(addedLater))!;
  expect(harbor.files!.map((f) => f.path)).toEqual([
    "index.md",
    "p1.jpg",
    "p2.jpg",
    "p3.jpg",
    "p4.jpg",
    "p5.jpg",
    "p6.jpg",
    "p7.jpg",
  ]);
  expect(harbor.moreFiles).toBe(2);
  expect(harbor.files![0]!.places!.flatMap((p) => p.added)).toContain("Boats at anchor.");
  const harborPhotosOnly = ask(store, { since: afterHarbor }).changes.find((c) =>
    c.uri.endsWith(addedLater),
  )!;
  expect(harborPhotosOnly.files!.map((f) => f.path)).toEqual([
    "p1.jpg",
    "p2.jpg",
    "p3.jpg",
    "p4.jpg",
    "p5.jpg",
    "p6.jpg",
    "p7.jpg",
    "p8.jpg",
  ]);
  expect(harborPhotosOnly.moreFiles).toBe(1);

  // 3. Conversation: index.md body changes each turn alongside auxiliary files, so index.md stays first.
  const chat = "personal/chat/session";
  store.put(chat, { "index.md": "# Chat\n\nTurn 1.\n", "agents/a.md": "Subagent A.\n" });
  store.put(chat, {
    "index.md": "# Chat\n\nTurn 1.\n\nTurn 2.\n",
    "agents/a.md": "Subagent A.\n",
    "agents/b.md": "Subagent B.\n",
  });
  const session = ask(store, { since: start }).changes.find((c) => c.uri.endsWith(chat))!;
  expect(session.files![0]!.path).toBe("index.md");

  // 4. Folder with 200 cards where one changes in a later revision: that card leads instead of being buried.
  const deck = "personal/deck/cards";
  const cards: Record<string, string> = { "index.md": "# Deck\n\n200 study cards.\n" };
  for (let i = 1; i <= 200; i++) {
    cards[`card-${String(i).padStart(3, "0")}.md`] = `Card ${i} original.\n`;
  }
  store.put(deck, cards);
  const afterDeck = markOf(store);
  store.put(deck, { ...cards, "card-150.md": "Card 150 revised.\n" });
  const deckNew = ask(store, { since: start }).changes.find((c) => c.uri.endsWith(deck))!;
  expect(deckNew.files![0]!.path).toBe("card-150.md");
  expect(deckNew.files![0]!.places!.flatMap((p) => p.added)).toContain("Card 150 revised.");
  const deckChanged = ask(store, { since: afterDeck }).changes.find((c) => c.uri.endsWith(deck))!;
  expect(deckChanged.files!.map((f) => f.path)).toEqual(["card-150.md"]);

  // 5. Task with a later note file, then marked done (frontmatter only): the note leads.
  const task = "personal/todo/valve";
  store.put(task, { "index.md": "---\ntitle: Order valve\nstatus: open\n---\nCheck size.\n" });
  store.put(task, {
    "index.md": "---\ntitle: Order valve\nstatus: open\n---\nCheck size.\n",
    "notes/2027-01-01.md": "---\nauthor: claude\n---\nOrdered from Acme.\n",
  });
  store.put(task, {
    "index.md": "---\ntitle: Order valve\nstatus: done\n---\nCheck size.\n",
    "notes/2027-01-01.md": "---\nauthor: claude\n---\nOrdered from Acme.\n",
  });
  const todo = ask(store, { since: start }).changes.find((c) => c.uri.endsWith(task))!;
  expect(todo.files![0]!.path).toBe("notes/2027-01-01.md");

  // 6. Entry bound: once the walk hits its file-entry budget, unreached files keep index.md-first alphabetical order
  // for both Overview (limited) and single-resource changes (unlimited).
  const big = "personal/deck/bounded";
  const initial: Record<string, string> = { "index.md": "# Bounded\n\nMany cards.\n" };
  for (let i = 1; i <= 999; i++) initial[`c-${String(i).padStart(3, "0")}.md`] = `Card ${i}\n`;
  let rev = store.put(big, initial);
  const kept = Object.fromEntries(rev.files.map((f) => [f.path, f]));
  rev = store.put(big, { ...kept, "c-500.md": "Card 500 early edit\n" });
  kept["c-500.md"] = rev.files.find((f) => f.path === "c-500.md")!;
  for (let r = 1; r <= 60; r++) {
    rev = store.put(big, { ...kept, "c-900.md": `Card 900 edit ${r}\n` });
    kept["c-900.md"] = rev.files.find((f) => f.path === "c-900.md")!;
  }
  const bigMany = ask(store, { since: start }).changes.find((c) => c.uri.endsWith(big))!;
  expect(bigMany.files!.map((f) => f.path).slice(0, 4)).toEqual([
    "c-900.md",
    "index.md",
    "c-001.md",
    "c-002.md",
  ]);
  const bigAlone = ask(store, { since: start, prefix: big }).changes[0]!;
  expect(bigAlone.files!.map((f) => f.path).slice(0, 4)).toEqual([
    "c-900.md",
    "index.md",
    "c-001.md",
    "c-002.md",
  ]);
});

test("resolving a conflict with --use current attributes the change and history to the resolving device", async () => {
  const { a: studio, b: field } = await twoMachines();
  const start = markOf(studio.store);
  write(studio.store, `${DIARY}/index.md`, "# Diary\n\ninitial\n");
  await studio.cycle();
  await field.cycle();

  write(studio.store, `${DIARY}/index.md`, "# Diary\n\nstudio version\n");
  await studio.cycle();
  write(field.store, `${DIARY}/index.md`, "# Diary\n\nfield version\n");
  await field.cycle();
  await studio.cycle();

  const beforeResolve = markOf(studio.store);
  const conflict = studio.store.head(DIARY)!.conflicts[0]!;
  studio.store.resolveConflict(DIARY, conflict.id, "current", "cli");

  const [fromStart] = ask(studio.store, { since: start }).changes;
  expect(fromStart!.by).toEqual([
    { actor: null, device: studio.store.device.id },
    { actor: "cli", device: studio.store.device.id },
  ]);
  const [afterConflict] = ask(studio.store, { since: beforeResolve }).changes;
  expect(afterConflict!.by).toEqual([{ actor: "cli", device: studio.store.device.id }]);

  await studio.store.versions.complete(DIARY);
  const [latest, merged] = studio.store.versions.versions(DIARY);
  expect(latest).toMatchObject({ device: studio.store.device.id, actor: "cli" });
  expect(merged).toMatchObject({ device: field.store.device.id, merged: expect.any(String) });
});

test("deleted on the other device after an edit here, and brought back, still name the right device", async () => {
  const { a: studio, b: field } = await twoMachines();
  write(studio.store, `${DIARY}/index.md`, "# Diary\n\ninitial\n");
  await studio.cycle();
  await field.cycle();

  const start = markOf(studio.store);
  write(studio.store, `${DIARY}/index.md`, "# Diary\n\nstudio edit\n");
  await studio.cycle();
  await field.cycle();
  const editedId = studio.store.head(DIARY)!.id;

  const afterEdit = markOf(studio.store);
  field.store.delete(DIARY, "cli");
  await field.cycle();
  await studio.cycle();

  expect(ask(studio.store, { since: afterEdit }).changes).toMatchObject([
    { change: "deleted", by: [{ actor: "cli", device: field.store.device.id }] },
  ]);
  expect(ask(studio.store, { since: start }).changes).toMatchObject([
    {
      change: "deleted",
      by: [
        { actor: null, device: studio.store.device.id },
        { actor: "cli", device: field.store.device.id },
      ],
    },
  ]);

  const whileDeleted = markOf(studio.store);
  studio.store.restore(DIARY, editedId, "desktop");
  await studio.cycle();
  await field.cycle();

  expect(ask(studio.store, { since: whileDeleted }).changes).toMatchObject([
    { change: "back", by: [{ actor: "desktop", device: studio.store.device.id }] },
  ]);
  expect(ask(studio.store, { since: start }).changes).toMatchObject([
    {
      change: "changed",
      by: [
        { actor: null, device: studio.store.device.id },
        { actor: "desktop", device: studio.store.device.id },
      ],
    },
  ]);
});

test("overview reports pages created and deleted in the same window, but skips cleared imports", () => {
  const store = openStore(tempDir());
  const since = markOf(store);
  store.put("personal/notice/water-system/n1", { "index.md": "# Water shutoff\n\nFriday.\n" });
  store.delete("personal/notice/water-system/n1");
  store.put(
    "personal/article/a1",
    { "index.md": "# Pulled\n" },
    { kind: "synced", origin: { extension: "rss", source: "feed" } },
  );
  store.delete("personal/article/a1", null, { mayReturn: true });

  // Regular state comparison still counts came-and-went as unchanged.
  expect(ask(store, { since }).changes).toEqual([]);
  // Overview surfaces held deletions so deleted folders do not vanish silently.
  const overview = changesSince(store, { since, overview: { shown: [], cards: [] } }, (id) => id);
  expect(overview.changes).toMatchObject([
    { uri: "sowuu://personal/notice/water-system/n1", title: "Water shutoff", change: "deleted" },
  ]);
  expect(store.deleted({ query: "water system" }).count).toBe(1);
});

test("overview hides a page created and deleted by the same known agent", () => {
  const store = openStore(tempDir());
  const since = markOf(store);
  store.put("personal/note/scratch", { "index.md": "# Scratch\n" }, { actor: "claude-code" });
  store.put("personal/note/scratch", { "index.md": "# Scratch v2\n" }, { actor: "claude-code" });
  store.delete("personal/note/scratch", "claude-code");

  const overview = changesSince(store, { since, overview: { shown: [], cards: [] } }, (id) => id);
  expect(overview.changes).toEqual([]);
  expect(overview.same).toBe(1);
});

test("overview shows a newly created and deleted page when deleted by the user, unknown actor, or another agent", () => {
  const store = openStore(tempDir());
  const since = markOf(store);
  store.put("personal/note/by-user", { "index.md": "# By user\n" }, { actor: "desktop" });
  store.delete("personal/note/by-user", "desktop");
  store.put("personal/note/by-disk", { "index.md": "# By disk\n" });
  store.delete("personal/note/by-disk");
  store.put("personal/note/by-two", { "index.md": "# By two\n" }, { actor: "claude-code" });
  store.delete("personal/note/by-two", "codex");

  const overview = changesSince(store, { since, overview: { shown: [], cards: [] } }, (id) => id);
  expect(
    overview.changes.map((c) => [c.uri.replace("sowuu://personal/", ""), c.change]).sort(),
  ).toEqual([
    ["note/by-disk", "deleted"],
    ["note/by-two", "deleted"],
    ["note/by-user", "deleted"],
  ]);
});

test("overview omits items the person settled themselves, and keeps agent-settled results", () => {
  const store = openStore(tempDir());
  const isSettled = (_type: string, meta: Record<string, unknown>) =>
    meta.status === "answered" || meta.status === "done";
  store.put(
    "personal/question/own",
    { "index.md": "---\nstatus: open\n---\n# Own question\n" },
    { actor: "claude-code" },
  );
  store.put(
    "personal/question/agent",
    { "index.md": "---\nstatus: open\n---\n# Agent question\n" },
    { actor: "claude-code" },
  );
  const since = markOf(store);
  store.put(
    "personal/question/own",
    { "index.md": "---\nstatus: answered\n---\n# Own question\n" },
    { actor: "desktop" },
  );
  store.put(
    "personal/question/agent",
    {
      "index.md": "---\nstatus: done\n---\n# Agent question\n",
      "results/2027-03-03.md": "Ring them on 03 555 0158.\n",
    },
    { actor: "questions" },
  );

  const overview = changesSince(
    store,
    { since, overview: { shown: [], cards: [] } },
    (id) => id,
    undefined,
    isSettled,
  );
  expect(overview.answered).toBe(true);
  expect(overview.changes.map((c) => [c.uri.replace("sowuu://personal/", ""), c.settled])).toEqual([
    ["question/agent", true],
  ]);
});

test("automatic synced updates that only add or renew said.jsonl are not news, stay in history, and continuing is news", async () => {
  const dir = tempDir();
  const { laptop, server, join } = await twoDevices(dir);
  await join();
  const path = "personal/agent-session/claude/desk/old-1";
  const index =
    "---\ntitle: Booth height check\nagent: claude\n---\n\n### User\n\nCheck booth height.\n";
  const origin = { extension: "agent-sessions", source: "claude", relation: "own" as const };
  laptop.store.put(
    path,
    { "index.md": index, "original/log.jsonl": "{}\n" },
    { kind: "synced", origin },
  );
  await laptop.sync();
  await server.sync();
  expect(server.store.head(path)).not.toBeNull();

  // Pretend a processor already saw the initial revision on laptop.
  const firstRev = laptop.store.head(path)!.id;
  laptop.store.db.run("INSERT INTO processed VALUES (?, ?, ?)", "ext/proc", path, firstRev);

  const markA = markOf(laptop.store);
  const markB = markOf(server.store);

  // Add said.jsonl without changing index.md or original/.
  const said1 = `${JSON.stringify({ text: "Check booth height." })}\n`;
  const rev2 = laptop.store.put(
    path,
    { "index.md": index, "original/log.jsonl": "{}\n", "said.jsonl": said1 },
    { kind: "synced", origin },
  );
  // Renew said.jsonl again.
  const said2 = `${JSON.stringify({ text: "Check booth height.", confirmed: true })}\n`;
  const rev3 = laptop.store.put(
    path,
    { "index.md": index, "original/log.jsonl": "{}\n", "said.jsonl": said2 },
    { kind: "synced", origin },
  );

  // Neither normal changes nor overview sees news, locally or after sync, even after GC drops older revisions.
  await laptop.sync();
  await server.sync();
  expect(server.store.head(path)?.id).toBe(rev3.id);
  laptop.store.collectGarbage();
  server.store.collectGarbage();

  for (const [store, mark] of [
    [laptop.store, markA],
    [server.store, markB],
  ] as const) {
    const plain = ask(store, { since: mark });
    expect(plain.changes).toEqual([]);
    expect(plain.collected).toEqual([]);
    const below = ask(store, { since: mark, prefix: "personal/agent-session" });
    expect(below.changes).toEqual([]);
    const ov = changesSince(store, { since: mark, overview: { shown: [], cards: [] } }, (id) => id);
    expect(ov.changes).toEqual([]);
    expect(ov.collected).toEqual([]);
  }

  // Processors already saw the content, so their watermark followed the quiet head.
  expect(
    laptop.store.db.get<{ revision: string }>("SELECT revision FROM processed WHERE path = ?", path)
      ?.revision,
  ).toBe(rev3.id);

  // History still shows the revision on the device that recorded it.
  await laptop.store.versions.complete(path);
  const ids = laptop.store.versions.versions(path, 10).map((v) => v.id);
  expect(ids).toContain(rev3.id);
  expect(rev2.id).not.toBe(firstRev);

  // Continuing the session (new text in index.md) is news as before.
  laptop.store.put(
    path,
    {
      "index.md": `${index}\n### Assistant\n\nIt is 3.2m.\n`,
      "original/log.jsonl": "{}\n",
      "said.jsonl": said2,
    },
    { kind: "synced", origin },
  );
  await laptop.sync();
  await server.sync();
  expect(
    ask(laptop.store, { since: markA, prefix: "personal/agent-session" }).changes,
  ).toMatchObject([{ uri: `sowuu://${path}`, change: "changed" }]);
  expect(
    ask(server.store, { since: markB, prefix: "personal/agent-session" }).changes,
  ).toMatchObject([{ uri: `sowuu://${path}`, change: "changed" }]);
});

test("first sync on a joining device dates history by written time, keeps marks faithful, and paginates days cleanly", async () => {
  const world = new World(4);
  const a = await world.add("laptop");
  const backdate = (store: Store, path: string, time: number) =>
    store.db.run(
      "UPDATE revisions SET data = json_set(data, '$.time', ?) WHERE id = ?",
      time,
      store.head(path)!.id,
    );
  const oldTime = Date.now() - 120 * 86_400_000;
  const recentTime = Date.now() - 2 * 86_400_000;
  // Interleave recent and old paths so server seq order is NOT chronological.
  a.store.put("personal/note/a-recent", { "index.md": "# Recent A\n\nFresh.\n" });
  backdate(a.store, "personal/note/a-recent", recentTime);
  for (let i = 1; i <= 5; i++) {
    const path = `personal/note/m-old-${i}`;
    a.store.put(path, { "index.md": `# Old ${i}\n\nMonths ago.\n` });
    backdate(a.store, path, oldTime + i * 1000);
  }
  a.store.put("personal/note/z-deleted", { "index.md": "# Deleted long ago\n" });
  a.store.delete("personal/note/z-deleted");
  backdate(a.store, "personal/note/z-deleted", oldTime);
  a.store.put("personal/note/z-recent", { "index.md": "# Recent Z\n\nAlso fresh.\n" });
  backdate(a.store, "personal/note/z-recent", recentTime + 5000);
  await a.cycle();

  // Brand new device joins and runs its first sync.
  const b = await world.add("boatyard-laptop");
  await b.cycle();

  // Day-based changes (past 7 days) and Overview only see the two recent notes, never the 5 old notes or old deletion.
  const weekStart = day(-6);
  const weekChanges = ask(b.store, { since: weekStart });
  expect(weekChanges.changes.map((c) => c.title).sort()).toEqual(["Recent A", "Recent Z"]);
  expect(
    changesSince(b.store, { since: weekStart, overview: { shown: [], cards: [] } }, (id) => id)
      .changes.map((c) => c.title)
      .sort(),
  ).toEqual(["Recent A", "Recent Z"]);
  // Today shows nothing from the backfilled year.
  expect(ask(b.store, { since: day(0) }).changes).toEqual([]);
  // Asking from before the old items still finds them on their written day.
  expect(ask(b.store, { since: day(-130) }).changes.map((c) => c.title)).toContain("Old 1");

  // Re-asking with `since` from a day query keeps the day filter and does not leak earlier out-of-order notes.
  expect(
    ask(b.store, { since: weekChanges.since, prefix: "personal/note" })
      .changes.map((c) => c.title)
      .sort(),
  ).toEqual(["Recent A", "Recent Z"]);

  // Editing an old backfilled note today reports "changed" against its backfilled version, not "new".
  const markBeforeEdit = markOf(b.store);
  b.store.put("personal/note/m-old-1", { "index.md": "# Old 1\n\nMonths ago.\nUpdated today.\n" });
  const afterEdit = ask(b.store, { since: weekStart });
  const edited = afterEdit.changes.find((c) => c.uri.endsWith("m-old-1"))!;
  expect(edited.change).toBe("changed");
  expect(edited.files?.[0]?.places?.flatMap((p) => p.added)).toEqual(["Updated today."]);

  // After the first sync is done, a late backdated note from another device counts on arrival AND after a device mark.
  a.store.put("personal/note/late-arrival", { "index.md": "# Late arrival\n\nOffline note.\n" });
  backdate(a.store, "personal/note/late-arrival", oldTime);
  await a.cycle();
  await b.cycle();
  expect(
    ask(b.store, { since: markBeforeEdit })
      .changes.map((c) => c.title)
      .sort(),
  ).toEqual(["Late arrival", "Old 1"]);
  expect(
    ask(b.store, { since: day(0) })
      .changes.map((c) => c.title)
      .sort(),
  ).toEqual(["Late arrival", "Old 1"]);
});
