import * as fs from "node:fs";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { KNOWN } from "../src/core.ts";
import { Db } from "../src/db.ts";
import { pathOf } from "../src/names.ts";
import { openReader } from "../src/reader.ts";
import { foldSearch, foldWithOffsets, isWordForm, splitMatches } from "../src/search.ts";
import { Store } from "../src/store.ts";
import { VERSION } from "../src/version.ts";
import { eventually, openStore, startCore, tempDir, write } from "./helpers.ts";

/** Drops the derived `search_w` tables to match a store created by v0.9.1. */
function clearSearchW(store: Store) {
  store.db.sql.exec(
    "DROP TABLE search_w_vocab; DROP TABLE search_w; DROP TABLE search_w_rows; DELETE FROM kv WHERE key = 'search-w';",
  );
}

test("foldSearch and foldWithOffsets agree across scripts and preserve CJK, Russian й and Japanese dakuten", () => {
  const samples = [
    ["Väinö Mäki", "vaino maki"],
    ["Cafe\u0301", "cafe"],
    ["Müller Straße", "muller strasse"],
    ["Łódź świeży", "lodz swiezy"],
    ["København Øresund Søren Ångström", "kobenhavn oresund soren angstrom"],
    ["niño camión España", "nino camion espana"],
    ["città perché", "citta perche"],
    ["Ёлка щётка май", "елка щетка май"],
    ["飞书会议 刹车片", "飞书会议 刹车片"],
    ["ビール がっこう か\u3099っこう", "ビール がっこう がっこう"],
  ] as const;
  for (const [input, expected] of samples) {
    expect(foldSearch(input), input).toBe(expected);
    const { folded, toOrig } = foldWithOffsets(input);
    expect(folded, input).toBe(expected);
    if (toOrig) expect(toOrig.length).toBe(folded.length + 1);
  }
  expect(foldSearch("май")).not.toBe(foldSearch("маи"));
  expect(foldSearch("ビール")).not.toBe(foldSearch("ヒール"));
  expect(foldSearch("がっこう")).not.toBe(foldSearch("かっこう"));
  expect(splitMatches("Väinö Straße brake bleed", "Vaino Strasse brakes")).toEqual([
    { text: "Väinö", found: true },
    { text: " ", found: false },
    { text: "Straße", found: true },
    { text: " ", found: false },
    { text: "brake", found: true },
    { text: " bleed", found: false },
  ]);
});

test("multilingual diacritics, close word forms, exact codes, and precision guards", () => {
  const store = openStore(tempDir());
  const add = (path: string, files: Record<string, string>) => store.put(`personal/${path}`, files);

  add("note/brake-bleed", {
    "index.md":
      "---\ntags: [workshop, brake]\n---\n# Brake bleed checklist\n\nCheck hydraulic brake bleed and chain tension.\n",
  });
  add("note/brakes-inventory", {
    "index.md": "# Brakes inventory\n\nRear disc brakes in drawer B.\n",
  });
  add("note/distractors", {
    "index.md":
      "# Survey\n\nInternational organ strategy to generate separate plastic planet panels. Scar tissue. Define finish.\n",
  });
  add("contact/Väinö Mäki", {
    "index.md":
      "---\nfrom: Väinö Mäki <vm@nord.example>\ntags: [pyörä]\n---\n# Väinö Mäki\n\nJarru ja lasku maksettu.\n",
  });
  add("note/Vaino Maki call", {
    "index.md": "# Vaino Maki callback\n\nVaino left a parcel.\n",
  });
  add("contact/Müller Straße", {
    "index.md":
      "---\nfrom: Jürgen Müller <jm@werk.example>\ncity: München\n---\n# Werkstatt Müller\n\nMüller Straße 14. Bremse und Vertrag geprüft, Rechnung bezahlt.\n",
  });
  add("note/strasse-plain", {
    "index.md": "# Strasse Lieferliste\n\nMuller Strasse 14, neue Bremsen und Fahrradbremse.\n",
  });
  add("note/Łódź faktura", {
    "index.md":
      "---\ncity: Łódź\n---\n# Serwis Łódź\n\nŚwieży przegląd roweru w Łódź. Faktura za naprawę.\n",
  });
  add("note/dostawa-lodz", {
    "index.md": "# Dostawa Lodz\n\nSwiezy smar oraz faktury.\n",
  });
  add("note/taller-españa", {
    "index.md":
      "---\nfrom: Sofía Núñez <sn@bici.example>\n---\n# Taller España\n\nBicicleta del niño, revisar freno y camión.\n",
  });
  add("note/frenos-exact", {
    "index.md": "# Frenos\n\nFrenos nuevos en Espana.\n",
  });
  add("note/ёлка-ремонт", {
    "index.md": "# Ёлка и ремонт\n\nЩётка, тормоз, велосипед, счёт. Переезд в мае (май).\n",
  });
  add("note/елка-тормозов", {
    "index.md":
      "# Елка — тормозов замена\n\nЩетка, замена тормозов для велосипедов, архив счетов.\n",
  });
  add("note/архив-маи", { "index.md": "# Архив маи\n\nИнститут маи.\n" });
  add("note/feishu", {
    "index.md": "---\nauthor: 张伟\n---\n# 飞书会议\n\n搬家公司报价和刹车片。\n",
  });
  add("note/ja-bike", { "index.md": "# 整備\n\n冷たいビールとがっこう。\n" });
  add("note/ja-guard", { "index.md": "# ヒール\n\nかっこうと赤いヒール。\n" });
  add("note/København", {
    "index.md":
      "---\nfrom: Søren Ångström <sa@nordic.example>\n---\n# København Øresund\n\nFor Väinö Mäki: ship brake kit and 刹车片.\n",
  });
  add("parts/v14", {
    "index.md":
      '---\nphone: "00123"\ncancels: "2026-0221"\ndate: "2027-03-14"\n---\n# V-14 and ENG-418\n\nSpec https://example.org/spec-v2 and pier-1931.svg.\n',
  });
  add("parts/v41", {
    "index.md":
      '---\nphone: "00124"\ncancels: "2026-0222"\ndate: "2027-03-15"\n---\n# V-41 and ENG-419\n\nSpec https://example.org/spec-v3 and pier-1932.svg.\n',
  });

  const ids = (q: string) => store.search(q).map((r) => pathOf(r.uri).replace("personal/", ""));

  // Diacritics both directions, special folds, fields, mixed scripts
  expect(ids("Vaino").sort()).toEqual([
    "contact/Väinö Mäki",
    "note/København",
    "note/Vaino Maki call",
  ]);
  expect(ids("Väinö Mäki").sort()).toEqual([
    "contact/Väinö Mäki",
    "note/København",
    "note/Vaino Maki call",
  ]);
  expect(ids("Strasse").sort()).toEqual(["contact/Müller Straße", "note/strasse-plain"]);
  expect(ids("Straße").sort()).toEqual(["contact/Müller Straße", "note/strasse-plain"]);
  expect(ids("Jurgen Munchen")).toEqual(["contact/Müller Straße"]);
  expect(ids("Lodz").sort()).toEqual(["note/dostawa-lodz", "note/Łódź faktura"]);
  expect(ids("Łódź").sort()).toEqual(["note/dostawa-lodz", "note/Łódź faktura"]);
  expect(ids("Sofia Nunez")).toEqual(["note/taller-españa"]);
  expect(ids("Елка щетка").sort()).toEqual(["note/елка-тормозов", "note/ёлка-ремонт"]);
  expect(ids("Ёлка").sort()).toEqual(["note/елка-тормозов", "note/ёлка-ремонт"]);
  expect(ids("Kobenhavn Soren Angstrom")).toEqual(["note/København"]);
  expect(ids("Vaino brakes 刹车片")).toEqual(["note/København"]);

  // Close word forms across languages, exact strictly before similar
  const brakes = store.search("brakes");
  expect(brakes.map((r) => [pathOf(r.uri).replace("personal/", ""), Boolean(r.similar)])).toEqual([
    ["note/brakes-inventory", false],
    ["note/København", true],
    ["note/brake-bleed", true],
  ]);
  expect(store.countOf({ query: "brakes" })).toBe(3);
  expect(store.addresses({ query: "brakes" })).toHaveLength(3);
  expect(ids("Bremsen")).toEqual(["note/strasse-plain", "contact/Müller Straße"]);
  expect(ids("Rechnungen")).toEqual(["contact/Müller Straße"]);
  expect(ids("jarrut")).toEqual(["contact/Väinö Mäki"]);
  expect(ids("faktury")).toEqual(["note/dostawa-lodz", "note/Łódź faktura"]);
  expect(ids("frenos")).toEqual(["note/frenos-exact", "note/taller-españa"]);
  expect(ids("тормозов")).toEqual(["note/елка-тормозов", "note/ёлка-ремонт"]);
  expect(ids("счетов")).toEqual(["note/елка-тормозов", "note/ёлка-ремонт"]);
  expect(ids("велосипедов")).toEqual(["note/елка-тормозов", "note/ёлка-ремонт"]);

  // CJK, dakuten, Russian й, exact codes/links/numbers/filenames, and precision guards
  expect(ids("飞书")).toEqual(["note/feishu"]);
  expect(ids("张伟 刹车片")).toEqual(["note/feishu"]);
  expect(ids("ビール")).toEqual(["note/ja-bike"]);
  expect(ids("がっこう")).toEqual(["note/ja-bike"]);
  expect(ids("май")).toEqual(["note/ёлка-ремонт"]);
  expect(ids("V-14")).toEqual(["parts/v14"]);
  expect(ids("ENG-418")).toEqual(["parts/v14"]);
  expect(ids("https://example.org/spec-v2")).toEqual(["parts/v14"]);
  expect(ids("pier-1931.svg")).toEqual(["parts/v14"]);
  expect(ids("00123")).toEqual(["parts/v14"]);
  expect(ids("2027-03-14")).toEqual(["parts/v14"]);
  for (const noise of [
    "rates",
    "plates",
    "cars",
    "fines",
    "internal",
    "organise",
    "123",
    "221",
    "2027",
  ]) {
    expect(ids(noise), noise).toEqual([]);
  }
  expect(isWordForm("internal", "international")).toBe(false);
  expect(isWordForm("organise", "organ")).toBe(false);

  // Deleted search also folds accents
  store.delete("personal/contact/Väinö Mäki");
  expect(store.deleted({ query: "Vaino" }).items.map((i) => i.title)).toEqual(["Väinö Mäki"]);
});

test("exact hits never lose a limit slot to similar hits, neither across resources nor inside a folder", async () => {
  const store = openStore(tempDir());
  for (let i = 0; i < 6; i++) {
    store.put(`personal/note/exact-${i}`, { "index.md": `# Exact ${i}\n\nDisc brakes check.\n` });
    store.put(`personal/note/sim-${i}`, {
      "index.md": `# Brakes similar ${i}\n\nHydraulic brake check.\n`,
    });
  }
  const top5 = store.search("brakes", { limit: 5 });
  expect(top5).toHaveLength(5);
  expect(top5.every((r) => !r.similar)).toBe(true);
  expect(store.countOf({ query: "brakes" })).toBe(12);

  // Inside one folder: 6 older exact files + 6 newer similar-only files
  const folder = "personal/note/garage";
  let t = 1_700_000_000;
  write(store, `${folder}/index.md`, "# Garage\n");
  for (let i = 0; i < 6; i++) {
    write(store, `${folder}/exact-${i}.md`, `Spare brakes batch ${i}.`);
    fs.utimesSync(join(store.root, folder, `exact-${i}.md`), ++t, t);
  }
  for (let i = 0; i < 6; i++) {
    write(store, `${folder}/sim-${i}.md`, `Hydraulic brake bleed ${i}.`);
    fs.utimesSync(join(store.root, folder, `sim-${i}.md`), ++t, t);
  }
  await store.scan();

  const capped = store.search("brakes", { prefix: folder, fileLimit: 5 })[0]!;
  expect(capped.similar).toBeUndefined();
  expect(capped.matches).toHaveLength(5);
  expect(capped.matches.every((m) => m.path.startsWith("exact-") && !m.similar)).toBe(true);
  expect(capped.moreMatches).toBe(7);

  const all = store.search("brakes", { prefix: folder })[0]!;
  expect(all.matches).toHaveLength(12);
  expect(all.matches.slice(0, 6).every((m) => m.path.startsWith("exact-") && !m.similar)).toBe(
    true,
  );
  expect(all.matches.slice(6).every((m) => m.path.startsWith("sim-") && m.similar)).toBe(true);
});

test("what an older Sowuu changed is found at once, also while the disk is full", async () => {
  const dir = tempDir();
  let store = openStore(dir);
  const at = (i: number) => `personal/note/n${String(i).padStart(3, "0")}`;
  for (let i = 0; i < 300; i++) store.put(at(i), { "index.md": `# N ${i}\n\nCafé 45 € Meier\n` });
  await eventually(() => expect(store.db.kv("search-w")).toBe(true));
  store.db.transaction(() => {
    for (let i = 0; i < 300; i++) {
      store.put(at(i), { "index.md": `# N ${i}\n\n飞书 48 € Maier\n` });
      // v0.9.1 knows neither table, and its entry in `search` has another name.
      const [path, title] = [at(i), `N ${i}`];
      const { id } = store.db.get<{ id: number }>(
        "SELECT id FROM search_content WHERE c0 = ?",
        path,
      )!;
      store.db.run("UPDATE search SET title = ? WHERE rowid = ?", title, id);
      store.db.run("DELETE FROM search_files WHERE path = ?", path);
      store.db.run("UPDATE search_w_rows SET head = 'before' WHERE path = ?", path);
      store.db.run("DELETE FROM search_w WHERE rowid = ?", id);
      store.db.run(
        "INSERT INTO search_w(rowid, title, body, files, fields) VALUES (?, ?, 'cafe 45 € meier', '', '')",
        id,
        title,
      );
    }
  });
  store.close();

  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => log.mockRestore());
  store = openStore(dir);
  const pages = store.db.get<{ page_count: number }>("PRAGMA page_count")!.page_count;
  store.db.sql.exec(`PRAGMA max_page_count = ${pages}`);
  const counts = () => ["飞书", "Maier", "Meier", "cafe"].map((query) => store.countOf({ query }));
  expect(store.indexing).toBe(true);
  expect(counts()).toEqual([300, 300, 0, 0]);
  // A program in a sandbox reads the same file meanwhile.
  const reader = openStore(dir, "laptop", {
    reader: new Db(join(dir, "home", "state.db"), true),
  });
  expect(reader.countOf({ query: "飞书" })).toBe(300);
  reader.db.close();
  await eventually(() => expect(log).toHaveBeenCalled());
  expect(counts()).toEqual([300, 300, 0, 0]);
  // Without space, even the mark of a complete index can stay from before.
  store.db.setKv("search-w", true);
  expect(counts()).toEqual([300, 300, 0, 0]);
  store.close();

  store = openStore(dir);
  await eventually(() => expect(store.indexing).toBe(false));
  expect(counts()).toEqual([300, 300, 0, 0]);
});

test("letters from another system, names with a hyphen, and codes of letters", async () => {
  const store = openStore(tempDir());
  write(
    store,
    "personal/note/mac/index.md",
    "# 整備\n\n冷たいビールと비용을 정리, Trần\n".normalize("NFD"),
  );
  write(store, "personal/note/mac/more.txt", "ガイド 회의록\n".normalize("NFD"));
  store.put("personal/note/names", {
    "index.md":
      "---\nfrom: Zoë Müller-Lüdenscheidt\n---\n# Names\n\nIn Saint-Étienne. Saint Peter, Étienne.\n",
  });
  store.put("personal/note/other", { "index.md": "# Other\n\nEtienne met a saint.\n" });
  store.put("personal/note/flight", { "index.md": "# Flight\n\nXKQWTA, two bags\n" });
  await store.scan();
  const found = (query: string) => store.search(query).map((r) => [r.title, r.similar ?? false]);

  for (const word of ["ビール", "비용", "비용을", "ガイド", "회의록", "Tran", "整備"]) {
    expect(found(word), word).toEqual([["整備", false]]);
  }
  expect(found("Saint-Etienne")).toEqual([["Names", false]]);
  expect(found("Zoe Muller-Ludenscheidt")).toEqual([["Names", false]]);
  // A code is another code when one letter differs. A word in small letters may have another ending.
  expect(found("XKQWTE")).toEqual([]);
  expect(found("XKQWTE bag")).toEqual([]);
  expect(found("XKQWTA")).toEqual([["Flight", false]]);
  for (const [query, text] of [
    ["A12", "A13"],
    ["2026", "2027"],
    ["v0.9.1", "v0.9.2"],
    ["invoice2026", "invoice2027"],
    ["M12345", "M12346"],
    ["XKQWTE", "XKQWTA"],
  ] as const) {
    expect(splitMatches(text, query), query).toEqual([{ text, found: false }]);
  }
});

test("exact file names with endings are found without boosting formats, and a matching title beats 40 matching files", async () => {
  const store = openStore(tempDir());
  store.put("personal/note/poster-folder", {
    "index.md": "# Prints\n",
    "sheets/poster.pdf": Buffer.from("%PDF-1.7\n"),
    "data/export.json": "{}",
  });
  store.put("personal/note/json-guide", {
    "index.md": "# JSON notes\n\nUsing json for config.\n",
  });
  // Page titled "Roof" with a long body vs a folder with 40 files named "roof"
  store.put("personal/note/roof-page", {
    "index.md": "# Roof\n\n" + "Detailed contractor inspection log and measurements. ".repeat(40),
  });
  store.put("personal/note/roof-archive", {
    "index.md": "# Archive\n\nCollected scans.\n",
    ...Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`roof-${i}.md`, `roof ${i}`])),
  });

  expect(store.search("poster.pdf")).toMatchObject([
    { title: "Prints", matches: [{ path: "sheets/poster.pdf" }] },
  ]);
  expect(store.search("poster")).toMatchObject([
    { title: "Prints", matches: [{ path: "sheets/poster.pdf" }] },
  ]);
  expect(store.search("pdf")).toEqual([]);
  expect(store.search("export.pdf")).toEqual([]);
  expect(store.search("json").map((r) => r.title)).toEqual(["JSON notes"]);
  expect(store.search("export.json").map((r) => r.title)).toEqual(["Prints"]);
  expect(store.search("roof").map((r) => r.title)).toEqual(["Roof", "Archive"]);

  // Adding a binary attachment to an existing note updates its indexed file names even when text is unchanged.
  store.put("personal/note/poster-folder", {
    "index.md": "# Prints\n",
    "sheets/poster.pdf": Buffer.from("%PDF-1.7\n"),
    "data/export.json": "{}",
    "sheets/later.pdf": Buffer.from("%PDF-1.7\n"),
  });
  expect(store.search("later.pdf")).toMatchObject([
    { title: "Prints", matches: [{ path: "sheets/later.pdf" }] },
  ]);
});

test("search_w backfill survives crash, full disk, concurrent edits, two programs, and older writes", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  for (let i = 0; i < 200; i++) {
    const pad = String(i).padStart(3, "0");
    const unique = Array.from(
      { length: 40 },
      (_, j) => `item${i}k${j}val${(i * 31 + j) % 997}`,
    ).join(" ");
    core.store.put(`personal/note/n${pad}`, {
      "index.md": `# Note ${pad}\n\nVäinö hydraulic brake ${unique}\n`,
    });
  }
  core.store.db.setKv(KNOWN, {
    status: { version: VERSION, zone: "UTC" },
    extensions: [],
    connections: [],
    subscriptions: [],
    agents: { page: null, targets: [] },
  });
  const opts = { home: core.home, root: core.store.root };
  clearSearchW(core.store);
  core.store.db.sql.exec("VACUUM");
  await core.stop();

  // 1. Full disk (SQLITE_FULL) during backfill: exact `search` stays live and `user_version` stays 1.
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => log.mockRestore());
  let store = openStore(dir, "laptop", opts);
  expect(store.indexing).toBe(true);
  const pages = store.db.get<{ page_count: number }>("PRAGMA page_count")!.page_count;
  store.db.sql.exec(`PRAGMA max_page_count = ${pages}`);
  await eventually(() =>
    expect(log.mock.calls.some((args) => String(args[1]).includes("full"))).toBe(true),
  );
  expect(store.db.kv("search-w")).toBeUndefined();
  expect(store.db.get<{ user_version: number }>("PRAGMA user_version")!.user_version).toBe(1);
  expect(store.search("hydraulic")).toHaveLength(20);
  store.close();

  // 2. Crash mid-backfill: close after first slice, reopen.
  store = openStore(dir, "laptop", opts);
  expect(store.indexing).toBe(true);
  expect(store.db.kv("search-w")).toBeUndefined();
  store.close();

  // 3. Reopen normally with concurrent sandbox reader, second writable Store, and live edits/deletes.
  store = openStore(dir, "laptop", opts);
  expect(store.indexing).toBe(true);
  const snap1 = await openReader(opts.home);
  expect((await snap1.client.search({ query: "hydraulic" })).length).toBeGreaterThan(0);
  snap1.close();

  const peer = openStore(dir, "laptop", opts);
  store.put("personal/note/n000", { "index.md": "# Note 000\n\nUpdated unicorn text\n" });
  store.delete("personal/note/n001");
  store.put("personal/note/z-new", { "index.md": "# Added\n\nMüller Straße caliper\n" });

  await eventually(() => expect(store.db.kv("search-w")).toBe(true));
  await eventually(() => expect(store.indexing).toBe(false));
  expect(store.db.get<{ user_version: number }>("PRAGMA user_version")!.user_version).toBe(1);
  expect(store.search("unicorn")).toHaveLength(1);
  expect(store.search("Note 001")).toEqual([]);
  expect(store.search("Muller Strasse")).toHaveLength(1);
  expect(store.countOf({ query: "Vaino brakes" })).toBe(198);

  // Peer sees everything and can write concurrently.
  expect(peer.search("Muller Strasse")).toHaveLength(1);
  peer.put("personal/note/peer-edit", { "index.md": "# Peer\n\nKøbenhavn\n" });
  expect(store.search("Kobenhavn")).toHaveLength(1);
  peer.close();

  // Sandbox reader matches daemon identically (including accents and word forms).
  const snap2 = await openReader(opts.home);
  const fromSandbox = await snap2.client.search({ query: "Vaino brakes", limit: 5 });
  const fromDaemon = store.search("Vaino brakes", { limit: 5 });
  expect(fromSandbox.map((r) => [r.uri, r.similar])).toEqual(
    fromDaemon.map((r) => [r.uri, r.similar]),
  );
  snap2.close();

  // 4. Simulate v0.9.1 writing in between (edits/deletes `search` without touching `search_w`).
  store.put("personal/note/from-old", { "index.md": "# Łódź\n\nFaktura 飞书\n" });
  store.db.run(
    "DELETE FROM search_w WHERE rowid IN (SELECT id FROM search_w_rows WHERE path = ?)",
    "personal/note/from-old",
  );
  store.db.run("DELETE FROM search_w_rows WHERE path = ?", "personal/note/from-old");
  store.db.run("UPDATE resources SET deleted = 1 WHERE path = ?", "personal/note/n002");
  store.db.run(
    "DELETE FROM search WHERE rowid IN (SELECT id FROM search_content WHERE c0 = ?)",
    "personal/note/n002",
  );
  store.close();
  store = openStore(dir, "laptop", opts);
  await eventually(() => expect(store.indexing).toBe(false));
  expect(store.search("Lodz")).toHaveLength(1);
  expect(store.search("faktury")).toMatchObject([{ title: "Łódź", similar: true }]);
  expect(store.search("飞书")).toHaveLength(1);
  expect(store.search("Note 002")).toEqual([]);
  store.close();
});

test("stale search_w does not return ghost hits when search was rewritten for the same revision or a file cannot be read", async () => {
  // 1. v0.9.1 rewrites `search` for the same revision (e.g. after downloading a skipped file);
  //    SQLite reuses the rowid, so `w.id = c.id` and `w.head = r.head` both still hold.
  const dir1 = tempDir();
  let store = openStore(dir1);
  const path = "personal/note/a";
  store.put(path, {
    "index.md": "# Session\n\nmain text\n",
    "files/log.txt": "walrus\n",
  });
  expect(store.search("walrus")).toMatchObject([{ matches: [{ path: "files/log.txt" }] }]);
  store.db.run("DELETE FROM search WHERE path = ?", path);
  store.db.run("INSERT INTO search VALUES (?, 'Session', 'main text')", path);
  expect(store.search("walrus")).toEqual([]);
  expect(store.countOf({ query: "walrus" })).toBe(0);
  store.close();

  store = openStore(dir1);
  await eventually(() => expect(store.indexing).toBe(false));
  expect(store.search("walrus")).toMatchObject([{ matches: [{ path: "files/log.txt" }] }]);
  store.close();

  // 2. When a file cannot be read during re-indexing, stale `search_w` neither counts it nor crashes `search`.
  const dir2 = tempDir();
  store = openStore(dir2);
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
  store = openStore(dir2);
  await eventually(() => expect(store.countOf({ query: "rucksack" })).toBe(2));
  expect(
    store
      .search("rucksack")
      .map((r) => pathOf(r.uri))
      .sort(),
  ).toEqual(["personal/papers/b", "personal/papers/c"]);
  expect(store.indexing).toBe(true);
  store.close();
});

test("stale search_w freshness also covers recognised text and pages of a PDF", async () => {
  // 1. v0.9.1 rewrites `search` for the same revision; stale `search_w` must not ghost-match PDF pages,
  //    and reopening restores page numbers and recognised marks.
  const dir1 = tempDir();
  let store = openStore(dir1);
  const path = "personal/note/pdf";
  store.put(path, {
    "index.md": "# Invoice\n\nmain text\n",
    "scan.pdf": Buffer.from("%PDF-1.4\n\0"),
  });
  const pdfHash = store.head(path)!.files.find((f) => f.path === "scan.pdf")!.hash;
  store.saveExtracted(pdfHash, ["file-text/reader", "1"], {
    status: "ok",
    pages: [
      { page: 1, method: "text", text: `Cover sheet ${"details ".repeat(24)}` },
      { page: 2, method: "recognised", text: "Hauptstraße walrus renovate 窑炉发票" },
    ],
    truncated: false,
  });
  store.reindex(path);
  expect(store.search("hauptstrasse")).toMatchObject([
    { matches: [{ path: "scan.pdf", page: 2, method: "recognised" }] },
  ]);
  expect(store.search("renovated")).toMatchObject([
    {
      similar: true,
      matches: [{ path: "scan.pdf", page: 2, method: "recognised", similar: true }],
    },
  ]);
  expect(store.search("发票")).toMatchObject([
    { matches: [{ path: "scan.pdf", page: 2, method: "recognised" }] },
  ]);

  store.db.run("DELETE FROM search WHERE path = ?", path);
  store.db.run("INSERT INTO search VALUES (?, 'Invoice', 'main text')", path);
  for (const query of ["walrus", "hauptstrasse", "renovated", "发票"]) {
    expect(store.search(query)).toEqual([]);
    expect(store.countOf({ query })).toBe(0);
  }
  expect(store.search("main")).toMatchObject([{ matches: [{ path: "index.md" }] }]);
  store.close();

  store = openStore(dir1);
  await eventually(() => expect(store.indexing).toBe(false));
  expect(store.search("Cover")).toMatchObject([
    { matches: [{ path: "scan.pdf", page: 1, method: "text" }] },
  ]);
  expect(store.search("hauptstrasse")).toMatchObject([
    { matches: [{ path: "scan.pdf", page: 2, method: "recognised" }] },
  ]);
  expect(store.search("renovated")).toMatchObject([
    {
      similar: true,
      matches: [{ path: "scan.pdf", page: 2, method: "recognised", similar: true }],
    },
  ]);
  expect(store.search("发票")).toMatchObject([
    { matches: [{ path: "scan.pdf", page: 2, method: "recognised" }] },
  ]);
  store.close();

  // 2. When a sibling file cannot be read during re-indexing, stale `search_w` neither counts
  //    that resource's PDF nor crashes search, while healthy PDFs keep their pages and marks.
  const dir2 = tempDir();
  store = openStore(dir2);
  for (const id of ["a", "b"]) {
    const p = `personal/papers/${id}`;
    store.put(p, {
      "index.md": `# Paper ${id}`,
      "note.txt": `sibling ${id}`,
      "scan.pdf": Buffer.from(`%PDF-1.4\n${id}\0`),
    });
    const hash = store.head(p)!.files.find((f) => f.path === "scan.pdf")!.hash;
    store.saveExtracted(hash, ["file-text/reader", "1"], {
      status: "ok",
      pages: [
        { page: 1, method: "text", text: `Intro ${id}` },
        { page: 2, method: "recognised", text: `Hauptstraße rucksack 发票 ${id}` },
      ],
      truncated: false,
    });
    store.reindex(p);
  }
  const { hash: badHash } = store
    .head("personal/papers/a")!
    .files.find((f) => f.path === "note.txt")!;
  const blob = join(store.home, "blobs", badHash.slice(0, 2), badHash);
  fs.rmSync(blob);
  fs.mkdirSync(blob);
  store.db.sql.exec("UPDATE search SET body = ''; DROP TABLE search_files; DELETE FROM unflushed");
  store.close();

  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => log.mockRestore());
  store = openStore(dir2);
  await eventually(() => expect(store.countOf({ query: "hauptstrasse" })).toBe(1));
  expect(store.countOf({ query: "发票" })).toBe(1);
  expect(store.search("hauptstrasse")).toMatchObject([
    {
      uri: "sowuu://personal/papers/b",
      matches: [{ path: "scan.pdf", page: 2, method: "recognised" }],
    },
  ]);
  expect(store.search("发票")).toMatchObject([
    {
      uri: "sowuu://personal/papers/b",
      matches: [{ path: "scan.pdf", page: 2, method: "recognised" }],
    },
  ]);
  expect(store.indexing).toBe(true);
  store.close();
});

test("grouped and plain numbers match each other in queries while exact hits rank first and codes/versions/dates stay exact", () => {
  const store = openStore(tempDir());
  const add = (id: string, body: string, meta = "") =>
    store.put(`personal/note/${id}`, { "index.md": `${meta}# ${id}\n\n${body}\n` });

  add("comma", "Winter indoor storage is 1,790 NOK per month.");
  add("dot", "European price 1.790 EUR or length 1.790 m.");
  add("space", "Quote total 1 790 kr.");
  add("narrow", "French invoice 1\u202f790 €.");
  add("swiss", "Swiss quote 1’790 CHF.");
  add("plain", "Plain ledger row 1790.");
  add("million", "Budget 2,027,100 approved.");
  add("field-comma", "See price field.", "---\nprice: 1,790\n---\n");
  add("field-plain", "See price field.", "---\nprice: 1790\n---\n");
  // Non-matches that must stay exact: invalid groups, versions, dates, phones, larger numbers, codes.
  add("bad-group", "Release 2027.100 is live.");
  add("version", "Upgraded to v1.790 and 1.790.2.");
  add("phone-space", "Call 555 1 790.");
  add("phone-dash", "Call 555-1790.");
  add("date", "Dated 1790-01-02 in archive.");
  add("bigger-comma", "Total is 21,790 and 1,790,000.");
  add("bigger-other", "Total is 21790 and 21.790 and 1.790.000.");
  add("apart", "Section 1 mentions boat 790.");

  const ids = (query: string) => store.search(query).map((r) => r.title);

  // Plain 4-digit query finds exact hits first, then all valid 3-digit grouped forms (including fields) without marking similar.
  const forPlain = store.search("1790");
  const plainTitles = forPlain.map((r) => r.title);
  expect(plainTitles.slice(0, 5).sort()).toEqual([
    "bigger-other",
    "date",
    "field-plain",
    "phone-dash",
    "plain",
  ]);
  expect(plainTitles.slice(5).sort()).toEqual([
    "comma",
    "dot",
    "field-comma",
    "narrow",
    "space",
    "swiss",
  ]);
  expect(forPlain.every((r) => !r.similar)).toBe(true);
  for (const excluded of ["version", "phone-space", "bigger-comma", "apart", "bad-group"]) {
    expect(plainTitles).not.toContain(excluded);
  }

  // Grouped input matches exact first, then plain and other grouped separators, never dates/phones/versions.
  const forComma = store.search("1,790");
  const commaTitles = forComma.map((r) => r.title);
  expect(commaTitles.slice(0, 3).sort()).toEqual(["bigger-comma", "comma", "field-comma"]);
  expect(commaTitles.slice(3).sort()).toEqual([
    "dot",
    "field-plain",
    "narrow",
    "plain",
    "space",
    "swiss",
  ]);
  for (const excluded of [
    "version",
    "phone-space",
    "phone-dash",
    "date",
    "bigger-other",
    "apart",
  ]) {
    expect(commaTitles).not.toContain(excluded);
  }

  // European dot form matches exact dot hits first, then plain/comma/space/narrow/swiss 1790.
  const forDot = ids("1.790");
  expect(forDot.slice(0, 3).sort()).toEqual(["bigger-other", "dot", "version"]);
  expect(forDot.slice(3).sort()).toEqual([
    "comma",
    "field-comma",
    "field-plain",
    "narrow",
    "plain",
    "space",
    "swiss",
  ]);

  // Space-grouped, narrow-space, and Swiss apostrophe queries also match plain and other grouped forms.
  expect(ids("1 790")).toEqual(
    expect.arrayContaining(["space", "plain", "comma", "dot", "narrow", "swiss"]),
  );
  expect(ids("1\u202f790")[0]).toBe("narrow");
  expect(ids("1\u202f790")).toEqual(expect.arrayContaining(["plain", "comma"]));
  expect(ids("1’790")[0]).toBe("swiss");
  expect(ids("1’790")).toEqual(expect.arrayContaining(["plain", "comma"]));

  // Invalid grouping `2027.100` stays exact: never matches `2,027,100` and vice versa.
  expect(ids("2027.100")).toEqual(["bad-group"]);
  expect(ids("2027100")).toEqual(["million"]);
  expect(ids("2,027,100")).toEqual(["million"]);

  // Multi-word queries combine grouped numbers with other words.
  expect(ids("winter 1790")).toEqual(["comma"]);
  expect(ids("ledger 1,790")).toEqual(["plain"]);

  // Highlighting marks both plain and grouped matches.
  expect(splitMatches("Storage is 1,790 NOK", "1790")).toEqual([
    { text: "Storage is ", found: false },
    { text: "1,790", found: true },
    { text: " NOK", found: false },
  ]);
  expect(splitMatches("Plain 1790 here", "1\u202f790")).toEqual([
    { text: "Plain ", found: false },
    { text: "1790", found: true },
    { text: " here", found: false },
  ]);

  store.close();
});
