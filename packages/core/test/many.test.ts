import * as fs from "node:fs";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { KNOWN } from "../src/core.ts";
import { openReader } from "../src/reader.ts";
import { eventually, openStore, read, startCore, tempDir } from "./helpers.ts";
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

test("a date without a time belongs to that local day for matches and omitted files", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop", { builtinDir: join(dir, "none") });
  const zone = process.env.TZ;
  onTestFinished(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });
  core.here({ zone: "America/Los_Angeles" });
  const files = {
    "index.md": "---\ndate: 2026-04-03\nfrom: Otter\n---\n# Visit",
    "map.pdf": "%PDF-map",
  };
  core.store.put("personal/talk/a", files);
  core.store.put("personal/other/a", files);
  const filter = { prefix: "talk", from: "2026-04-03", to: "2026-04-03" };
  expect(core.search({ ...filter, query: "otter" })).toHaveLength(1);
  expect(core.countOf({ ...filter, query: "otter" })).toBe(1);
  expect(core.unsearched(filter)).toMatchObject({ count: 1, files: [{ path: "map.pdf" }] });
  expect(core.unsearched({ ...filter, from: "2026-04-04" }).count).toBe(0);

  // Moving to another time zone (or reading an older store saved in UTC) keeps the calendar day.
  core.here({ zone: "Asia/Shanghai" });
  core.store.put("personal/talk/day", {
    "index.md": "---\ndate: 2027-03-05\nfrom: Heron\n---\n# Spring\n",
  });
  core.store.put("personal/talk/quoted", {
    "index.md": "---\ndate: ' 2027-03-05 '\n---\n# Quoted\n",
  });
  core.store.put("personal/talk/ten", {
    "index.md": "---\ndate: 2027-03-05 10:00\n---\n# Ten\n",
  });
  core.store.put("personal/talk/eve", {
    "index.md": "---\ndate: 2027-03-04T20:00:00Z\n---\n# Eve\n",
  });
  core.store.flush();
  for (const tz of ["UTC", "America/New_York", "America/Los_Angeles", "Asia/Shanghai"]) {
    core.here({ zone: tz });
    const dayFilter = { prefix: "talk", from: "2027-03-05", to: "2027-03-05" };
    // Eve is 20:00 UTC on March 4, which is already March 5 in Shanghai, while Spring is March 5 everywhere.
    expect(
      core.list(dayFilter).map((r) => r.title),
      tz,
    ).toEqual(["Ten", ...(tz === "Asia/Shanghai" ? ["Eve"] : []), "Spring", "Quoted"]);
    expect(
      core.search({ ...dayFilter, query: "heron" }).map((r) => r.title),
      tz,
    ).toEqual(["Spring"]);
    expect(core.countOf(dayFilter), tz).toBe(tz === "Asia/Shanghai" ? 4 : 3);
    expect(
      core.list({ prefix: "talk", to: "2027-03-04" }).map((r) => r.title),
      tz,
    ).not.toContain("Spring");
    expect(read(core.store, "personal/talk/LIST.md"), tz).toContain(
      "[Spring](day/index.md) 2027-03-05",
    );
  }
  // An older store that saved UTC midnight still resolves 2027-03-05 in a read-only reader west of UTC.
  core.store.db.run(
    "UPDATE resources SET updated = ? WHERE path = 'personal/talk/day'",
    Date.UTC(2027, 2, 5),
  );
  await eventually(() => expect(core.store.db.kv(KNOWN)).toBeDefined());
  core.here({ zone: "America/Los_Angeles" });
  const reader = await openReader(core.home);
  onTestFinished(() => reader.close());
  expect(
    await reader.client.list({ prefix: "talk", from: "2027-03-05", to: "2027-03-05" }),
  ).toMatchObject([
    { title: "Ten" },
    { title: "Spring", updated: Date.parse("2027-03-05T00:00") },
    { title: "Quoted" },
  ]);

  // The clock goes forward on 14 March there, so that day has 23 hours.
  for (const [id, date] of [
    ["first", "2027-03-14"],
    ["last", "2027-03-14 23:30"],
    ["next", "2027-03-15"],
  ]) {
    core.store.put(`personal/talk/${id}`, { "index.md": `---\ndate: ${date}\n---\n# ${id}\n` });
  }
  const shortDay = { prefix: "talk", from: "2027-03-14", to: "2027-03-14" };
  expect(core.list(shortDay).map((r) => r.title)).toEqual(["last", "first"]);
});

test("an old index gains files and their names without changing the resource", () => {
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
  expect(found("walrus")).toEqual(["Session"]);
  expect(store.search("zebra")[0]?.snippet).toContain("crossing");
  expect(store.read("personal/talk/a")?.body).not.toContain("zebra");

  store.db.run(
    "UPDATE search SET body = 'main text', title = 'Session' WHERE path = 'personal/talk/a'",
  );
  expect(found("zebra")).toEqual([]);
  store.db.sql.exec("DROP TABLE search_files");
  store.close();
  store = openStore(dir);
  expect(found("zebra")).toEqual(["Session"]);
  expect(store.search("walrus")).toMatchObject([{ matches: [{ path: "files/log.txt" }] }]);
  expect(store.history("personal/talk/a")).toHaveLength(1);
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
    "a-large.log": "other ".repeat(900_000) + "invisible",
    "b.md": "zebra\n",
  });
  expect(store.search("zebra")).toHaveLength(1);
  expect(store.search("other")).toHaveLength(1);
  expect(store.search("invisible")).toHaveLength(0);
  expect(store.unsearched({})).toMatchObject([
    { path: "index.md", reason: "partial" },
    { path: "a-large.log", reason: "partial" },
  ]);
  expect(store.read("personal/talk/a")!.body.trimEnd()).toMatch(/last words$/);
});

test("a resource has a limit for the search, and another version of its text comes first within it", () => {
  const store = openStore(tempDir());
  const path = "personal/talk/a";
  const text = (word: string) => `${word} `.repeat(1_000_000 / (word.length + 1));
  const logs = ["log1", "log2", "log3", "log4", "log5"];
  const note = store.put(path, {
    "index.md": "# Long\n",
    ...Object.fromEntries(logs.map((word) => [word, text(word)])),
  });
  const found = () => logs.filter((word) => store.search(word).length > 0);
  expect(found()).toEqual(logs.slice(0, 4));
  expect(store.unsearched({})).toMatchObject([{ path: "log5", reason: "limit" }]);

  store.integrate(note);
  // It is larger than every other file, and those come in the order of their size.
  const copy = store.blobs.putFile("index.md", Buffer.from(text("zebra") + "the end"));
  store.integrate({
    ...note,
    id: "next",
    parent: note.id,
    conflicts: [{ id: "abcdef", device: "laptop", files: [copy], base: [] }],
  });
  expect(store.search("zebra")).toMatchObject([{ matches: [{ conflict: true }] }]);
  expect(found()).toEqual(logs.slice(0, 3));
});

test("a title is one line", () => {
  const store = openStore(tempDir());
  const title = JSON.stringify("Fix\nsowuu://personal/note/other  x");
  store.put("personal/talk/a", { "index.md": `---\ntitle: ${title}\n---\n` });
  expect(store.list("talk")[0]!.title).toBe("Fix sowuu://personal/note/other x");
});

test("text is found by its contents, once per resource, with each word in its file", () => {
  const store = openStore(tempDir());
  const path = "personal/papers/a";
  store.put(path, {
    "index.md": "# Trip\n\nMeet at noon.\n",
    "files/plan": "Reserve the movers.\n",
    "files/quote.csv": "航班,票价\nCC418,210\n",
    "list.ics": "SUMMARY:Order a sandwich",
    "saved.page": "<html><p>Bring a bicycle</p></html>",
    "mail.txt":
      "Content-Transfer-Encoding: quoted-printable\r\n\r\nConfirm=C3=A9 at the cross=\r\nroads",
    "original/session.jsonl": "unabridged",
    "original/also.md": "unabridged",
    "files/report": "%PDF-1.7\ndeadline",
    "image.md": Buffer.from("binary\u0000secret"),
    invalid: Buffer.from([0xff, 0, 0xaa]),
    utf16: Buffer.from("\ufeffbookcase", "utf16le"),
  });
  for (const [query, file] of [
    ["MOVERS", "files/plan"],
    ["航班 cc418", "files/quote.csv"],
    ["sandwich", "list.ics"],
    ["bicycle", "saved.page"],
    ["confirmé crossroads", "mail.txt"],
    ["bookcase", "utf16"],
    ["Trip", "index.md"],
  ]) {
    expect(store.search(query!)).toMatchObject([{ matches: [{ path: file }] }]);
  }
  const query = "noon movers CC418";
  expect(store.search(query)).toMatchObject([
    {
      matches: [
        { path: "index.md", snippet: expect.stringContaining("noon") },
        { path: "files/plan", snippet: "Reserve the movers." },
        { path: "files/quote.csv", snippet: expect.stringContaining("CC418") },
      ],
    },
  ]);
  expect(store.addresses({ query })).toEqual(["sowuu://" + path]);
  expect(store.countOf({ query })).toBe(1);
  for (const term of ["secret", "deadline", "unabridged", "invalid"])
    expect(store.search(term)).toEqual([]);
  expect(
    store
      .unsearched({ prefix: "papers" })
      .map((f) => f.path)
      .sort(),
  ).toEqual(["files/report", "image.md", "invalid"]);
  const previous = store.head(path)!;
  store.put(path, { "index.md": "# Trip", "files/plan": "No more boxes." });
  expect(store.search("movers")).toEqual([]);
  expect(store.unsearched({})).toEqual([]);
  store.restore(path, previous.id);
  expect(store.search("movers")).toHaveLength(1);
  store.delete(path);
  expect(store.search("movers")).toEqual([]);
  expect(store.unsearched({})).toEqual([]);
});

test("updating an old search index yields, survives a restart and follows edits", async () => {
  const dir = tempDir();
  let store = openStore(dir);
  for (let n = 0; n < 150; n++)
    store.put("personal/papers/a" + n, { "index.md": "# Title", text: "rucksack" });
  store.db.sql.exec("UPDATE search SET body = ''; DROP TABLE search_files");
  store.close();
  store = openStore(dir);
  expect(store.indexing).toBe(true);
  expect(store.search("Title")).toHaveLength(20);
  store.close();
  store = openStore(dir);
  store.delete("personal/papers/a99");
  store.put("personal/papers/a98", { "index.md": "# Title", text: "balloon" });
  await eventually(() => expect(store.indexing).toBe(false));
  expect(store.countOf({ query: "rucksack" })).toBe(148);
  expect(store.search("balloon")).toHaveLength(1);
});

test("text of a mail or a calendar is found however it is encoded, or named as not searched", () => {
  const store = openStore(tempDir());
  const base64 = (text: string) => Buffer.from(text).toString("base64");
  const mail = (...lines: string[]) => ["MIME-Version: 1.0", ...lines].join("\r\n");
  const attached = (...part: string[]) =>
    mail(
      'Content-Type: multipart/mixed; boundary="a b"',
      "",
      "--a b",
      "Content-Type: text/plain; charset=utf-8",
      "Content-Transfer-Encoding: base64",
      "",
      base64("a parasol"),
      "--a b",
      ...part,
      "--a b--",
    );
  store.put("personal/papers/a", {
    "index.md": "# Mail",
    "chinese.eml": mail(
      `Subject: =?UTF-8?B?${base64("搬家公司")}?=\r\n =?utf-8?Q?_=E6=8A=A5=E4=BB=B7?=`,
      "Content-Type: text/plain; charset=UTF-8",
      "Content-Transfer-Encoding: base64",
      "",
      base64("请确认合同编号"),
    ),
    "latin.eml": mail(
      "Content-Type: text/plain;\r\n charset=iso-8859-1",
      "Content-Transfer-Encoding: quoted-printable",
      "",
      "Caf=E9 at the cross=",
      "roads",
    ),
    "pdf.eml": attached(
      "Content-Type: application/pdf; name=lease.pdf",
      "Content-Transfer-Encoding: base64",
      "",
      base64("%PDF walnut"),
    ),
    "forwarded.eml": attached(
      "Content-Type: message/rfc822",
      "",
      "Content-Transfer-Encoding: quoted-printable",
      "",
      "a tram=",
      "poline",
    ),
    "strange.eml": mail(
      "Content-Type: text/plain; charset=unknown",
      "Content-Transfer-Encoding: base64",
      "",
      base64("walnut"),
    ),
    "day.ics": "BEGIN:VCALENDAR\r\nSUMMARY:Order a sand\r\n wich\r\nEND:VCALENDAR",
  });
  for (const [query, file] of [
    ["搬家公司 报价", "chinese.eml"],
    ["合同编号", "chinese.eml"],
    ["Café crossroads", "latin.eml"],
    ["lease.pdf", "pdf.eml"],
    ["trampoline", "forwarded.eml"],
    ["sandwich", "day.ics"],
  ] as const) {
    expect(store.search(query), query).toMatchObject([{ matches: [{ path: file }] }]);
  }
  expect(store.search("parasol")).toHaveLength(1);
  // The letters of an encoded attachment are no text.
  expect(store.search(base64("%PDF walnut").slice(0, 8))).toEqual([]);
  expect(store.unsearched({}).sort((a, b) => (a.path < b.path ? -1 : 1))).toMatchObject([
    { path: "pdf.eml", reason: "encoded" },
    { path: "strange.eml", reason: "encoded" },
  ]);
});

test("the index notices when an older version wrote its text for the same revision", async () => {
  const dir = tempDir();
  let store = openStore(dir);
  const path = "personal/papers/a";
  store.put(path, { "index.md": "# Trip", "a.md": "zebra", "b.txt": "walrus" });
  store.put("personal/papers/b", { "index.md": "# Plan", pdf: "%PDF-" });
  // An edit there gives a text of the same size another revision.
  store.db.run("UPDATE search_files SET head = 'before' WHERE path = 'personal/papers/b'");
  // That is what 0.9.1 does after it downloaded a skipped file.
  store.db.run("DELETE FROM search WHERE path = ?", path);
  store.db.run("INSERT INTO search VALUES (?, 'Trip', '# Trip\n\n\nzebra')", path);
  store.close();
  store = openStore(dir);
  await eventually(() => expect(store.indexing).toBe(false));
  expect(store.search("walrus")).toMatchObject([{ matches: [{ path: "b.txt" }] }]);
  expect(store.unsearched({})).toMatchObject([{ path: "pdf" }]);
});

test("one file that cannot be read does not keep the others out of the search", async () => {
  const dir = tempDir();
  let store = openStore(dir);
  for (const id of ["a", "b", "c"])
    store.put(`personal/papers/${id}`, { "index.md": "# Title", text: `rucksack ${id}` });
  const { hash } = store.head("personal/papers/a")!.files.find((f) => f.path === "text")!;
  const blob = join(store.home, "blobs", hash.slice(0, 2), hash);
  fs.rmSync(blob);
  fs.mkdirSync(blob);
  store.db.sql.exec("UPDATE search SET body = ''; DROP TABLE search_files; DELETE FROM unflushed");
  store.close();
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => log.mockRestore());
  store = openStore(dir);
  await eventually(() => expect(store.countOf({ query: "rucksack" })).toBe(2));
  // The one that is missing is still tried, and said to be.
  expect(store.indexing).toBe(true);
  expect(log.mock.calls[0]![0]).toContain("personal/papers/a");
});
