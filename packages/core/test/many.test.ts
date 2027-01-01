import * as fs from "node:fs";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { KNOWN } from "../src/core.ts";
import { localDate } from "../src/dates.ts";
import { openReader } from "../src/reader.ts";
import { eventually, openStore, read, startCore, tempDir, write } from "./helpers.ts";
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

  // A month or year without a day stays that month or year west of UTC too, even for older stores.
  core.here({ zone: "Asia/Shanghai" });
  core.store.put("personal/talk/month", { "index.md": "---\ndate: 2027-03\n---\n# March issue\n" });
  core.store.put("personal/talk/year", { "index.md": '---\ndate: "2027"\n---\n# Year issue\n' });
  core.store.flush();
  core.store.db.run(
    "UPDATE resources SET updated = ? WHERE path = 'personal/talk/month'",
    Date.UTC(2027, 2, 1),
  );
  core.store.db.run(
    "UPDATE resources SET updated = ? WHERE path = 'personal/talk/year'",
    Date.UTC(2027, 0, 1),
  );
  for (const tz of ["UTC", "America/Los_Angeles", "Asia/Shanghai"]) {
    core.here({ zone: tz });
    expect(
      core.list({ prefix: "talk", from: "2027-03-01", to: "2027-03-01" }).map((r) => r.title),
      tz,
    ).toEqual(["March issue"]);
    expect(
      core.list({ prefix: "talk", to: "2027-02-28" }).map((r) => r.title),
      tz,
    ).not.toContain("March issue");
    expect(
      core.list({ prefix: "talk", from: "2027-01-01", to: "2027-01-01" }).map((r) => r.title),
      tz,
    ).toEqual(["Year issue"]);
    expect(
      core.list({ prefix: "talk", to: "2026-12-31" }).map((r) => r.title),
      tz,
    ).not.toContain("Year issue");
    expect(read(core.store, "personal/talk/LIST.md"), tz).toContain(
      "[March issue](month/index.md) 2027-03",
    );
    expect(read(core.store, "personal/talk/LIST.md"), tz).toContain(
      "[Year issue](year/index.md) 2027",
    );
  }
});

test("a date from a background process before an update keeps its time", () => {
  const start = new Date(2027, 2, 5, 14).getTime();
  const old = { start, end: start, hasTime: true } as Parameters<typeof localDate>[0];
  expect(localDate(old)).toBe("2027-03-05 14:00");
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
  // Month-only and year-only dates keep their precision so group rows do not invent a day.
  write("f", "2026-05", "team: green\nplace: y");
  write("g", '"2027"', "place: y");
  const byTeam = Object.fromEntries(
    core.filters({ prefix: "talk" }).groups!.values.map((g) => [g.value, g]),
  );
  expect(byTeam.green?.latestDate).toBe("2026-05");
  expect(byTeam[""]?.latestDate).toBe("2027");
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
    ...Object.fromEntries(logs.map((word) => [word.replace("log", "part"), text(word)])),
  });
  const found = () => logs.filter((word) => store.search(word).length > 0);
  expect(found()).toEqual(logs.slice(0, 4));
  expect(store.unsearched({})).toMatchObject([{ path: "part5", reason: "limit" }]);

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
    damaged: Buffer.from([0xff, 0, 0xaa]),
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
  for (const term of ["secret", "deadline", "unabridged"]) expect(store.search(term)).toEqual([]);
  expect(
    store
      .unsearched({ prefix: "papers" })
      .map((f) => f.path)
      .sort(),
  ).toEqual(["damaged", "files/report", "image.md"]);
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

test("a folder returns matching files best first, caps per resource, and lists all inside that folder", async () => {
  const dir = tempDir();
  const store = openStore(dir);
  const folder = "personal/合唱团/槐荫档案";
  const other = "personal/合唱团/排练记要";
  const writeAt = (rel: string, text: string, mtimeSec: number) => {
    const full = join(store.root, rel);
    fs.mkdirSync(join(full, ".."), { recursive: true });
    fs.writeFileSync(full, text);
    fs.utimesSync(full, mtimeSec, mtimeSec);
  };
  writeAt(`${folder}/index.md`, "# 槐荫档案\n\n日常零散记录。\n", 1_700_000_000);
  // 30 noise notes so the folder mirrors a real taken-over directory.
  for (let i = 0; i < 30; i++) {
    writeAt(
      `${folder}/杂记/记事${String(i).padStart(2, "0")}.md`,
      `普通排练记录 ${i}\n`,
      1_700_000_000 + i,
    );
  }
  // 7 singers waiting for a reply ("没回"), with distinct timestamps and a long prefix before "没回".
  const longLead =
    "昨天排练结束后顺便聊了今年春演想换一个更适合女高音的曲目，还核对了下周四晚上的场地钥匙交接细节，发了微信到现在还";
  const waiting: [string, string, number][] = [
    ["a-何雯来电问伴奏带.md", "问伴奏带的事，还没回。", 1_700_001_000],
    ["b-方姨来电.md", `${longLead}没回，不知道是不是换号了。`, 1_700_002_000],
    ["c-周叔问谱子.md", "借走的总谱还没回信。", 1_700_003_000],
    ["d-阿林问排练.md", "周四能不能来，没回消息。", 1_700_004_000],
    ["e-赵姐问服装.md", "尺码表发过去了还没回。", 1_700_005_000],
    ["f-钱哥问车费.md", "拼车的事一直没回。", 1_700_006_000],
    ["g-吴姨问加练.md", "周六加练还没回话。", 1_700_007_000],
  ];
  for (const [name, text, time] of waiting) writeAt(`${folder}/${name}`, text, time);
  // Multi-word query: one file has both "老梁" and "200", two earlier files each have only one.
  writeAt(`${folder}/01-团费账目备忘.txt`, "第一季度团费每人 200 元。\n", 1_700_008_000);
  writeAt(`${folder}/02-男高男低名单.md`, "男低声部：老梁、老周。\n", 1_700_008_000);
  writeAt(`${folder}/zz-老梁问团费.md`, "老梁来电确认今年团费是不是 200 元。\n", 1_700_000_500);
  // Filename-only match: "孙老师" appears only in the file name, not in the body.
  writeAt(`${folder}/孙老师来电问总谱.md`, "借走两本总谱，下周四送回。\n", 1_700_008_500);
  // Another resource in the same collection must not be pushed off the list by the large folder.
  writeAt(`${other}/index.md`, "# 排练记要\n\n小陈也没回微信。\n", 1_700_009_000);
  await store.scan();

  // 1. Multi-resource search caps each resource at 5 matching files, newest first, and keeps sibling resources.
  const across = store.search("没回", { prefix: "合唱团" });
  expect(across.map((r) => r.title).sort()).toEqual(["排练记要", "槐荫档案"]);
  const archive = across.find((r) => r.title === "槐荫档案")!;
  expect(archive.matches.map((m) => m.path)).toEqual([
    "g-吴姨问加练.md",
    "f-钱哥问车费.md",
    "e-赵姐问服装.md",
    "d-阿林问排练.md",
    "c-周叔问谱子.md",
  ]);
  expect(archive.moreMatches).toBe(2);

  // 2. Searching inside the single folder lists all 7 matching files with no cap, and every excerpt shows the word.
  const inside = store.search("没回", { prefix: folder });
  expect(inside).toHaveLength(1);
  expect(inside[0]!.matches).toHaveLength(7);
  expect(inside[0]!.moreMatches).toBeUndefined();
  const fang = inside[0]!.matches.find((m) => m.path === "b-方姨来电.md")!;
  expect(fang.snippet).toContain("没回");

  // 3. Multi-word query ranks the file with ALL words strictly before single-word files, even if older and later alphabetically.
  const both = store.search("老梁 200", { prefix: "合唱团" });
  expect(both[0]!.matches[0]!.path).toBe("zz-老梁问团费.md");
  expect(both[0]!.matches.map((m) => m.path)).toEqual([
    "zz-老梁问团费.md",
    "01-团费账目备忘.txt",
    "02-男高男低名单.md",
  ]);

  // 4. Searching a word that occurs only in a sub-file's name finds the folder and names that file.
  const byName = store.search("孙老师", { prefix: "合唱团" });
  expect(byName[0]!.matches[0]!.path).toBe("孙老师来电问总谱.md");

  // 5. Searching with --in set to a subfolder inside a resource finds only matches under that subfolder.
  const inSub = store.search("普通排练记录", { prefix: `${folder}/杂记` });
  expect(inSub).toHaveLength(1);
  expect(inSub[0]!.matches).toHaveLength(30);
  expect(inSub[0]!.matches.every((m) => m.path.startsWith("杂记/"))).toBe(true);
  // Short prefix without leading `personal/` also resolves to the subfolder.
  expect(store.search("普通排练记录", { prefix: "合唱团/槐荫档案/杂记" })).toHaveLength(1);
  // Words that appear only outside that subfolder are not reported when narrowed to it.
  expect(store.search("没回", { prefix: `${folder}/杂记` })).toEqual([]);
  expect(store.search("零散 普通排练记录", { prefix: `${folder}/杂记` })).toEqual([]);
  expect(store.countOf({ query: "没回", prefix: `${folder}/杂记` })).toBe(0);
  expect(store.countOf({ query: "普通排练记录", prefix: `${folder}/杂记` })).toBe(1);
});

/** A folder with these files and the texts in them, each newer than the one before. */
async function folderOf(files: Record<string, string | Uint8Array>, path = "personal/note/folder") {
  const store = openStore(tempDir());
  let time = 1_700_000_000;
  for (const [name, text] of Object.entries({ "index.md": "# Folder\n", ...files })) {
    write(store, `${path}/${name}`, text);
    fs.utimesSync(join(store.root, path, name), ++time, time);
  }
  await store.scan();
  const found = (query: string, options = {}) =>
    store.search(query, options).flatMap(({ matches }) => matches.map((match) => match.path));
  return { store, files: found };
}

test("letters of any script in one file do not hide the matches in the others", async () => {
  const { store, files } = await folderOf({
    "a.md": "İ".repeat(40),
    "b.md": `${"🎵".repeat(50)} drum ${"🎵".repeat(100)}`,
    "c.md": "ΟΔΟΣ and crème brûlée",
    "d.md": "marimba",
  });
  expect(files("marimba")).toEqual(["d.md"]);
  expect(files("BRÛLÉE")).toEqual(["c.md"]);
  expect(store.search("οδοσ")[0]!.snippet).toContain("ΟΔΟΣ");
  const { snippet } = store.search("drum")[0]!;
  expect(snippet).toContain("drum");
  expect(snippet.isWellFormed()).toBe(true);
});

test("an excerpt keeps what comes before the word", async () => {
  const { store } = await folderOf({ "a.md": "We decided not to buy any of the blue tiles." });
  expect(store.search("tiles")[0]!.snippet).toContain("decided not to buy");
});

test("the newest file stays first after somebody has looked at the history", async () => {
  const { store, files } = await folderOf({ "a.md": "oak 1", "b.md": "oak 2", "c.md": "oak 3" });
  expect(files("oak")).toEqual(["c.md", "b.md", "a.md"]);
  await store.versions.complete("personal/note/folder");
  expect(files("oak")).toEqual(["c.md", "b.md", "a.md"]);
});

test("a few words lead to the files that have most of them, and to each of the words", async () => {
  const names = Array.from({ length: 30 }, (_, i) => `later ${i}.md`);
  const { store, files } = await folderOf({
    "all.md": "slate roof by Oona",
    "only.md": "zinc",
    ...Object.fromEntries(names.map((name) => [name, "roof"])),
  });
  expect(files("roof slate oona")[0]).toBe("all.md");
  expect(files("roof zinc")).toHaveLength(5);
  expect(files("roof zinc")).toContain("only.md");
  // The title is above the files already. An empty page below it says nothing.
  expect(files("folder zinc")).toEqual(["only.md"]);
  expect(files("folder")).toEqual(["index.md"]);

  expect(store.search("roof")[0]!.moreMatches).toBe(26);
  expect(files("roof", { prefix: "personal/note/folder" })).toHaveLength(31);
  expect(files("roof", { prefix: "personal/note/folder", limit: 7 })).toHaveLength(7);
});

test("a search in a very large folder has an end", async () => {
  const names = Array.from({ length: 70 }, (_, i) => [`${i}.md`, "roof"] as const);
  const { store } = await folderOf(Object.fromEntries(names));
  const [found] = store.search("roof", { prefix: "personal/note/folder" });
  expect(found).toMatchObject({ matches: { length: 50 }, moreMatches: 20 });
});

test("another version of a file comes after the files as they are, unless it has more of the words", () => {
  const store = openStore(tempDir());
  const path = "personal/note/folder";
  const note = store.put(path, { "index.md": "# Folder\n", "a.md": "oak", "b.md": "oak" });
  store.integrate(note);
  const copy = store.blobs.putFile("a.md", Buffer.from("oak and slate"));
  store.integrate({
    ...note,
    id: "next",
    parent: note.id,
    conflicts: [{ id: "abcdef", device: "phone", files: [copy], base: [] }],
  });
  const found = (query: string) =>
    store.search(query)[0]!.matches.map(({ path: file, conflict }) => [file, conflict === true]);
  const other = [expect.stringMatching(/^conflicts\/.+\/a\.md$/), true];
  expect(found("oak")).toEqual([["a.md", false], ["b.md", false], other]);
  expect(found("oak slate")[0]).toEqual(other);
});

test("with many folders, each shows fewer files", async () => {
  const { store } = await folderOf({});
  const add = (folder: number) => {
    for (let n = 0; n < 9; n++) write(store, `personal/note/f${folder}/${n}.md`, "slate");
    write(store, `personal/note/f${folder}/index.md`, "# F");
  };
  const shown = () => new Set(store.search("slate").map(({ matches }) => matches.length));
  for (let n = 0; n < 3; n++) add(n);
  // Pages without files cost nothing, so they take nothing from the folders.
  for (let n = 0; n < 9; n++) write(store, `personal/note/n${n}/index.md`, "# N\n\nslate");
  await store.scan();
  expect(shown()).toEqual(new Set([5, 1]));
  for (let n = 3; n < 12; n++) add(n);
  await store.scan();
  expect(store.search("slate", { prefix: "personal/note" })[0]!.moreMatches).toBe(7);
  expect(shown()).toEqual(new Set([2, 1]));
});

test("names of files are found, also of a picture, but rank like text and not by their format", async () => {
  const { store, files } = await folderOf({
    "sheets/poster roof.pdf": "%PDF-1.7",
    "roof 1.md": "a",
    "roof 2.md": "b",
  });
  expect(files("poster")).toEqual(["sheets/poster roof.pdf"]);
  expect(files("pdf")).toEqual([]);
  for (let i = 0; i < 30; i++) {
    write(store, `personal/note/n${i}/index.md`, `# Note ${i}\n`);
    write(store, `personal/note/n${i}/export.json`, "{}");
  }
  write(store, "personal/note/format/index.md", "# Format\n\nThe parser takes json with comments.");
  write(store, "personal/note/house/index.md", "# Roof\n\nIt leaks.");
  await store.scan();
  expect(store.search("json").map(({ title }) => title)).toEqual(["Format"]);
  expect(store.search("roof").map(({ title }) => title)).toEqual(["Roof", "Folder"]);
});

test("names of files are indexed again after an older Sowuu wrote to the store", async () => {
  const dir = tempDir();
  const store = openStore(dir);
  write(store, "personal/note/folder/index.md", "# Folder\n");
  write(store, "personal/note/folder/poster.md", "a");
  await store.scan();
  // It indexes only the texts.
  const { db } = store;
  db.run("DELETE FROM search WHERE rowid IN (SELECT id FROM search_content)");
  const text = "# Folder\n\n\n\na";
  db.run(
    "INSERT INTO search VALUES ('personal/note/folder', 'Folder' || char(10) || 'note/folder', ?)",
    text,
  );
  const parts = '[{"file":"index.md","end":9},{"file":"poster.md","end":12}]';
  db.run("UPDATE search_files SET parts = ?, size = octet_length(?)", parts, text);
  db.close();
  const again = openStore(dir);
  await eventually(() => expect(again.search("poster")).toHaveLength(1));
});

test("searching a subfolder inside a resource finds extracted PDF text with its page", () => {
  const store = openStore(tempDir());
  const path = "personal/papers/move";
  store.put(path, {
    "index.md": "# Moving day\n\nCall the movers.\n",
    "contracts/lease.pdf": Buffer.from("%PDF-1.4\nlease\0"),
    "receipts/van.pdf": Buffer.from("%PDF-1.4\nvan\0"),
  });
  const hashOf = (file: string) => store.head(path)!.files.find((f) => f.path === file)!.hash;
  store.saveExtracted(hashOf("contracts/lease.pdf"), ["file-text/reader", "1"], {
    status: "ok",
    pages: [
      { page: 1, method: "text", text: "Cover sheet" },
      { page: 2, label: "ii", method: "recognised", text: "Notice period is sixty days" },
    ],
    truncated: false,
  });
  store.saveExtracted(hashOf("receipts/van.pdf"), ["file-text/reader", "1"], {
    status: "ok",
    pages: [{ page: 1, method: "text", text: "Deposit paid to Otter & Sons" }],
    truncated: false,
  });
  store.reindex(path);

  for (const prefix of [`${path}/contracts`, "papers/move/contracts"]) {
    expect(store.search("sixty", { prefix })).toMatchObject([
      {
        matches: [
          {
            path: "contracts/lease.pdf",
            page: 2,
            label: "ii",
            method: "recognised",
            snippet: expect.stringContaining("sixty days"),
          },
        ],
      },
    ]);
  }
  expect(store.search("Otter", { prefix: `${path}/contracts` })).toEqual([]);
  expect(store.search("movers", { prefix: `${path}/contracts` })).toEqual([]);
  expect(store.countOf({ query: "sixty", prefix: `${path}/contracts` })).toBe(1);
  expect(store.countOf({ query: "Otter", prefix: `${path}/contracts` })).toBe(0);
});
