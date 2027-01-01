import * as fs from "node:fs";
import { join } from "node:path";
import type { ChangesRequest, ResourceChange } from "@sowuu/sdk";
import { expect, test } from "vite-plus/test";
import { changesSince } from "../src/changes.ts";
import type { Store } from "../src/store.ts";
import { install, publish } from "./mail.ts";
import { openStore, startCore, tempDir, write } from "./helpers.ts";
import { twoMachines } from "./sync-helpers.ts";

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
  expect(rest).toMatchObject({ collected: [], same: 0, more: 0, since: mark });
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

test("new, deleted, back, taken back, and what came and went", () => {
  const store = openStore(tempDir());
  const put = (id: string, text: string) => store.put(`personal/note/${id}`, { "index.md": text });
  const first = put("kept", "one\n");
  put("gone", "gone\n");
  const back = put("back", "before\n");
  store.delete("personal/note/back");
  const since = markOf(store);
  put("fresh", "---\ntitle: Fresh\ntags: [a]\n---\n\nhello\n");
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
    ["note/fresh", "new", "index.md new +hello"],
    ["note/gone", "deleted"],
    ["note/back", "back", "index.md changed -before +after"],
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
      titles: ["old1", "old0", "n149"],
    },
  ]);

  const uris: string[] = [];
  let next = since;
  for (let more = 1; more > 0;) {
    const part = ask(store, { since: next, prefix: "article" });
    uris.push(...part.changes.map(({ uri }) => uri));
    ({ mark: next, more } = part);
  }
  expect(uris).toHaveLength(152);
  expect(new Set(uris).size).toBe(152);
  const one = ask(store, { since, prefix: "personal/article/old0" }).changes[0]!;
  expect(one).toMatchObject({ change: "changed", origin: { source: "feed" } });
  // The version from before is gone, so nobody can say what changed.
  expect(one.files).toBeUndefined();
  expect(one.shortened).toBeUndefined();
});

test("a long answer goes on where it ended, whatever happens in between", () => {
  const store = openStore(tempDir());
  const put = (n: number, text: string) =>
    store.put(`personal/note/n${n}`, { "index.md": `${text} ${"x".repeat(1500)}\n` });
  for (let n = 0; n < 60; n++) put(n, "old");
  const since = markOf(store);
  for (let n = 0; n < 60; n++) put(n, "new");
  const first = ask(store, { since });
  expect(first.changes.length + first.more).toBe(60);
  expect(first.more).toBeGreaterThan(20);
  put(59, "newer");
  put(0, "newest");
  const seen = new Map<string, string>();
  const see = (changes: ResourceChange[]) => {
    for (const { uri, files } of changes) {
      const { removed, added } = files![0]!.places![0]!;
      const words = [...removed, ...added].map((line) => line.split(" ")[0]);
      seen.set(uri.replace(/.*\//, ""), words.join(" "));
    }
  };
  see(first.changes);
  let part = first;
  while (part.more > 0) {
    part = ask(store, { since: part.mark });
    see(part.changes);
  }
  expect(seen.size).toBe(60);
  expect(seen.get("n40")).toBe("old new");
  expect(seen.get("n59")).toBe("old newer");
  expect(seen.get("n0")).toBe("old newest");
  expect(ask(store, { since: part.mark }).changes).toEqual([]);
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

  expect(ask(laptop, { since: day(0) }).changes).toHaveLength(2);
  expect(ask(laptop).changes).toHaveLength(2);
  expect(ask(laptop, { since: day(1) }).changes).toHaveLength(0);
});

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
    const { id: revision } = before.put(`personal/note/${id}`, { "index.md": `${text}\n` });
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
  before.db.sql.exec("DROP TRIGGER moves_first; DROP TRIGGER moves_next; DROP TABLE moves");
  before.db.setKv("movesNoted", undefined);
  before.close();

  const store = openStore(dir);
  const found = ask(store, { since: day(-4) });
  expect(brief(found.changes)).toEqual([
    ["note/a", "changed", "index.md changed -one +two"],
    ["note/b", "changed", "index.md changed -one +late"],
  ]);
  expect(found.collected).toMatchObject([{ new: 0, changed: 1 }]);
  expect(found.notedFrom).toBeGreaterThan(at(-1));
  const { mark } = found;
  store.close();

  // An older version does not know the table, but the database does.
  const older = openStore(dir);
  older.db.run("UPDATE resources SET head = 'r1' WHERE path = 'personal/note/a'");
  older.close();
  const again = openStore(dir);
  again.db.run(
    "INSERT INTO revisions SELECT 'r1', path, json_set(data, '$.id', 'r1') FROM revisions WHERE path = 'personal/note/a' LIMIT 1",
  );
  const later = ask(again, { since: mark });
  expect(brief(later.changes)).toEqual([["note/a", "changed", "index.md changed -two +one"]]);
  expect(later.notedFrom).toBeUndefined();
});

test("extensions and the app get the same answer", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  core.write({ uri: DIARY, files: { "index.md": "one\n" }, actor: "claude-code" });
  const { changes, mark } = core.changes();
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
