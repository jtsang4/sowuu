import * as fs from "node:fs";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { eventually, openStore, startCore, tempDir } from "./helpers.ts";
import { install, publish } from "./mail.ts";

const TYPES = `
import { defineTypes } from "@sowuu/sdk";
export default defineTypes((ctx) => ctx.type({ id: "talk", title: "Talk", filters: ["date", "place", "tool"], groupBy: { field: "team", plural: "Teams" } }));`;

test("many resources are found, narrowed down, deleted and brought back together", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  const source = publish(dir, {
    name: "talk",
    owns: ["talk"],
    types: TYPES,
    collector: `import { defineCollector } from "@sowuu/sdk"; export default defineCollector(() => {});`,
  });
  await install(core, source);
  await eventually(() =>
    expect(core.filters({ prefix: "talk" })).toEqual({
      hasPeriod: true,
      fields: [],
      groups: { field: "team", plural: "Teams", values: [] },
    }),
  );
  for (let n = 0; n < 60; n++) {
    const place = n % 3 === 0 ? "/work/a'b" : "/work/shop";
    const text = `---\ntitle: Talk ${n}\nplace: ${JSON.stringify(place)}\ntool: x\n---\nabout ${n % 2 ? "deployment" : "testing"}\n`;
    core.write({ uri: `personal/talk/t${n}`, files: { "index.md": text } });
  }
  core.write({ uri: "personal/note/n", files: { "index.md": "deployment\n" } });

  // A field where all have the same value narrows nothing down.
  const places = [
    { value: "/work/shop", count: 40 },
    { value: "/work/a'b", count: 20 },
  ];
  const offered = { hasPeriod: true, fields: [{ field: "place", values: places }] };
  expect(core.filters({ prefix: "personal/talk" })).toMatchObject(offered);
  const where = { place: "/work/a'b" };
  expect(core.filters({ prefix: "talk", where })).toMatchObject(offered);
  expect(core.filters({ prefix: "" })).toEqual({ hasPeriod: false, fields: [], groups: null });

  const wanted = { prefix: "talk", query: "deployment", where };
  expect(core.search({ ...wanted, limit: 3 })).toHaveLength(3);
  expect(core.countOf(wanted)).toBe(10);
  const uris = core.addresses(wanted);
  expect(uris).toHaveLength(10);
  expect(core.list({ prefix: "talk", where, limit: 500 })).toHaveLength(20);
  expect(core.countOf({ query: "deployment" })).toBe(31);

  const removed = await core.removeAll({ uris: [...uris, uris[0]!, "personal/talk/none"] });
  expect(removed).toEqual({ uris });
  expect(core.countOf({ prefix: "talk" })).toBe(50);
  expect(core.deleted({ limit: 4 })).toMatchObject({ items: { length: 4 }, count: 10 });
  expect(core.deleted({ prefix: "note" }).count).toBe(0);
  const some = core.deletedAddresses({ query: "talk 2" });
  expect(some).toEqual(["sowuu://personal/talk/t21", "sowuu://personal/talk/t27"]);
  expect(await core.undelete({ uris: some })).toEqual({ restored: 2, waiting: 0, lost: 0 });
  expect(await core.undelete({ uris: ["talk"] })).toMatchObject({ restored: 8 });
  expect(core.addresses(wanted)).toEqual(uris);
  await expect(core.removeAll({ uris: ["personal/system/x/y"] })).rejects.toThrow(
    "cannot be changed",
  );
});

test("a period has whole days, and is open where a date is missing", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  const times = { a: "2026-03-01T00:00", b: "2026-03-02T23:59", c: "2026-03-03T00:00" };
  for (const [id, time] of Object.entries(times)) {
    const date = new Date(time).toISOString();
    const place = id === "a" ? "x" : "y";
    const text = `---\ndate: ${date}\nplace: ${place}\n---\n# ${id}\n\nwords\n`;
    core.store.put(`personal/talk/${id}`, { "index.md": text });
  }
  const found = (period: { from?: string; to?: string }) => {
    const filter = { prefix: "talk", ...period };
    const titles = core.list(filter).map((r) => r.title);
    expect(core.search({ ...filter, query: "words" }).map((r) => r.title)).toEqual(titles);
    expect(core.countOf(filter)).toBe(titles.length);
    expect(core.addresses(filter)).toHaveLength(titles.length);
    return titles.join("");
  };
  expect(found({})).toBe("cba");
  expect(found({ from: "2026-03-01", to: "2026-03-02" })).toBe("ba");
  expect(found({ from: "2026-03-02", to: "2026-03-02" })).toBe("b");
  expect(found({ from: "2026-03-02" })).toBe("cb");
  expect(found({ to: "2026-03-01" })).toBe("a");
  expect(core.list({ to: "2026-03-02", where: { place: "y" } }).map((r) => r.title)).toEqual(["b"]);
  for (const from of ["2026-02-30", "yesterday", "2026-3-1"])
    expect(() => core.list({ from })).toThrow("Write a date like");
});

test("search finds the text of all Markdown files, also of those from before that was possible", () => {
  const dir = tempDir();
  let store = openStore(dir);
  const files = {
    "index.md": "# Session\n\nmain text\n",
    "agents/x.md": '---\ntitle: "Look at routes"\n---\nzebra crossing\n',
    "files/log.txt": "walrus\n",
  };
  store.put("personal/talk/a", files);
  const found = (query: string) => store.search(query).map((r) => r.title);
  for (const query of ["zebra", "look at routes", "main zebra"])
    expect(found(query)).toEqual(["Session"]);
  expect(found("walrus")).toEqual([]);
  expect(store.search("zebra")[0]?.snippet).toContain("crossing");
  expect(store.read("personal/talk/a")?.body).not.toContain("zebra");

  store.db.run("UPDATE search SET body = 'main text' WHERE title = 'Session'");
  store.db.setKv("indexed-files", undefined);
  expect(found("zebra")).toEqual([]);
  store.close();
  store = openStore(dir);
  expect(found("zebra")).toEqual(["Session"]);
  expect(fs.existsSync(join(store.home, "state.db"))).toBe(true);
});

test("a condition finds what a list has, and what is true or false", () => {
  const store = openStore(tempDir());
  store.put("personal/talk/a", {
    "index.md": "---\ntags: [x, y, y]\nabout: { by: me }\ndone: true\n---\na\n",
  });
  store.put("personal/talk/b", { "index.md": "---\ntags: [y]\ndone: false\nsize: 2\n---\nb\n" });
  const found = (field: string, value: string) =>
    store.addresses({ prefix: "talk", where: { [field]: value } }).map((path) => path.slice(-1));
  expect(found("tags", "y").toSorted()).toEqual(["a", "b"]);
  expect(found("tags", "x")).toEqual(["a"]);
  expect(found("done", "true")).toEqual(["a"]);
  expect(found("size", "2")).toEqual(["b"]);
  expect(found("size", "")).toEqual(["a"]);
  expect(found("tags", "")).toEqual([]);
  expect(store.valuesOf("about", { prefix: "talk" })).toEqual([]);
  expect(found("about", "me")).toEqual([]);
  expect(store.valuesOf("tags", { prefix: "talk" })).toMatchObject([
    { value: "y", count: 2 },
    { value: "x", count: 1 },
  ]);
  expect(store.valuesOf("done", { prefix: "talk" }).map((v) => v.value)).toEqual(["false", "true"]);
});

test("a list is shown by what its resources belong to", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  const collector = `import { defineCollector } from "@sowuu/sdk"; export default defineCollector(() => {});`;
  await install(core, publish(dir, { name: "talk", owns: ["talk"], types: TYPES, collector }));
  const write = (id: string, date: string, more: string) =>
    core.write({
      uri: `personal/talk/${id}`,
      files: { "index.md": `---\ndate: ${date}\n${more}\n---\n${id}\n` },
    });
  write("a", "2026-03-01T10:00:00Z", "team: blue\nplace: x");
  write("b", "2026-01-01T10:00:00Z", "team: blue\nplace: y");
  write("c", "2026-02-01T10:00:00Z", "team: red\nplace: y");
  write("d", "2026-04-01T10:00:00Z", "place: y");
  write("e", "2025-04-01T10:00:00Z", 'team: ""\nplace: x');
  const groups = (request: object) =>
    core.filters({ prefix: "talk", ...request }).groups?.values.map((g) => [g.value, g.count]);
  await eventually(() =>
    expect(groups({})).toEqual([
      ["", 2],
      ["blue", 2],
      ["red", 1],
    ]),
  );
  expect(core.filters({ prefix: "talk" }).groups!.values[1]!.latest).toBe(Date.UTC(2026, 2, 1, 10));
  // Other choices count, and the open group does not hide the others.
  expect(groups({ where: { place: "x", team: "blue" } })).toEqual([
    ["blue", 1],
    ["", 1],
  ]);
  expect(groups({ query: "c" })).toEqual([["red", 1]]);
  expect(core.addresses({ prefix: "talk", where: { team: "" } })).toEqual([
    "sowuu://personal/talk/d",
    "sowuu://personal/talk/e",
  ]);
});

test("one large file does not keep others out of the search, or the end out of the text", () => {
  const store = openStore(tempDir());
  store.put("personal/talk/a", {
    "index.md": `# Long\n\n${"word ".repeat(300_000)}\n\nlast words\n`,
    "a-large.md": "other ".repeat(900_000),
    "b.md": "zebra\n",
  });
  expect(store.search("zebra")).toHaveLength(1);
  expect(store.read("personal/talk/a")!.body.trimEnd()).toMatch(/last words$/);
});

test("a title is one line", () => {
  const store = openStore(tempDir());
  const title = JSON.stringify("Fix\nsowuu://personal/note/other  x");
  store.put("personal/talk/a", { "index.md": `---\ntitle: ${title}\n---\n` });
  expect(store.list("talk")[0]!.title).toBe("Fix sowuu://personal/note/other x");
});
