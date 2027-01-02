import * as fs from "node:fs";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import type { Core } from "../src/core.ts";
import { uriOf } from "../src/names.ts";
import { Store } from "../src/store.ts";
import {
  eventually,
  openStore,
  read,
  savedEdits,
  startCore,
  startServer,
  tempDir,
  write,
} from "./helpers.ts";
import { World } from "./sync-helpers.ts";

const HOUSE = "personal/archive/house";
const uri = `sowuu://${HOUSE}`;
const GATE = "Mill/17 Gate.md";
const CARDS = {
  "index.md": "# House\n",
  [GATE]: "# Gate\n\noak\n",
  "Mill/18 Wheel.md": "# Wheel\n",
};

function put(store: Store, files: Record<string, string | Uint8Array | null>): void {
  for (const [file, content] of Object.entries(files)) {
    if (content === null) fs.rmSync(join(store.root, HOUSE, file));
    else write(store, `${HOUSE}/${file}`, content);
  }
}

async function house(files: Record<string, string | Uint8Array> = CARDS): Promise<Core> {
  const core = await startCore(tempDir(), "laptop");
  await change(core, files);
  return core;
}

async function change(core: Core, files: Record<string, string | Uint8Array | null>) {
  put(core.store, files);
  await core.scan();
}

const now = (store: Store, file: string) => read(store, `${HOUSE}/${file}`);
const steps = async (core: Core, file: string) =>
  (await core.history({ uri, file })).map(({ id, file: f }) => ({ id, ...f! }));

/** The same for a device of the simulated world, which has no core. */
async function versionsOf(store: Store, file: string) {
  await store.versions.complete(HOUSE);
  return store.versions.ofFile(HOUSE, file);
}
async function changesOf(store: Store) {
  await store.versions.complete(HOUSE);
  return store.versions
    .versions(HOUSE)
    .map((v) => store.versions.changes(HOUSE, v).changes.map((c) => `${c.change} ${c.file}`));
}
async function restore(store: Store, file: string, version: number) {
  const { id, entry } = (await versionsOf(store, file))[version]!;
  return store.restoreFile(HOUSE, file, entry!, id);
}
async function twoHouses(files: Record<string, string> = CARDS, policy = {}) {
  const world = new World();
  const [a, b] = [await world.add("laptop"), await world.add("desktop", policy)];
  put(a.store, files);
  await world.settle();
  return { world, a, b };
}

test("the history names the files of each version, and one file comes back by itself", async () => {
  const core = await house();
  await change(core, { [GATE]: "spoilt\n" });
  await change(core, { "Mill/18 Wheel.md": "# Wheel\n\nlater\n", "new.md": "new\n" });

  const all = await core.history({ uri });
  expect(all[0]).toMatchObject({ parent: all[1]!.id, merged: null });
  expect(all.map((v) => v.changes)).toEqual([
    [
      { file: "Mill/18 Wheel.md", change: "changed" },
      { file: "new.md", change: "added" },
    ],
    [{ file: GATE, change: "changed" }],
    Object.keys(CARDS)
      .toSorted()
      .map((file) => ({ file, change: "added" })),
  ]);
  const [spoilt, good] = await steps(core, GATE);
  expect([spoilt, good]).toMatchObject([{ change: "changed", size: 7 }, { change: "added" }]);

  expect((await core.compare({ uri, file: GATE, from: good!.id })).files).toMatchObject([
    { file: GATE, hunks: [{ lines: ["-# Gate", "-", "-oak", "+spoilt"] }] },
  ]);
  expect(await core.readFile({ uri, file: GATE, revision: good!.id })).toMatchObject({
    text: CARDS[GATE],
    onDisk: false,
  });
  const result = await core.restoreFile({ uri, file: GATE, revision: good!.id, actor: "mara" });
  expect(result).toMatchObject({ file: GATE, was: GATE, changed: true });
  expect(now(core.store, GATE)).toBe(CARDS[GATE]);
  expect(now(core.store, "Mill/18 Wheel.md")).toContain("later");
  expect(now(core.store, "new.md")).toBe("new\n");
  const [last] = await core.history({ uri });
  expect(last).toMatchObject({ actor: "mara", changes: [{ file: GATE, change: "changed" }] });
  // The same once more changes nothing.
  await core.restoreFile({ uri, file: GATE, revision: good!.id });
  expect(await core.history({ uri })).toHaveLength(4);
});

test("a version in between brings back a file that it did not change itself", async () => {
  const core = await house();
  await change(core, { "Mill/18 Wheel.md": "x\n" });
  const [between] = await core.history({ uri });
  await change(core, { [GATE]: "spoilt\n" });
  await core.restoreFile({ uri, file: GATE, revision: between!.id });
  expect(now(core.store, GATE)).toBe(CARDS[GATE]);
  expect(await core.compare({ uri, file: GATE, from: between!.id })).toMatchObject({ files: [] });
});

test("a new edit is saved and the restore waits for a fresh choice", async () => {
  const core = await house();
  const [first] = await core.history({ uri });
  put(core.store, { [GATE]: "typed just now\n", "Mill/18 Wheel.md": "and here\n" });
  const request = { uri, file: GATE, revision: first!.id };
  await expect(core.restoreFile(request)).rejects.toThrow("changed");
  expect(now(core.store, GATE)).toBe("typed just now\n");
  const [seen] = await steps(core, GATE);
  put(core.store, { "Mill/18 Wheel.md": "only here\n" });
  await core.restoreFile({ ...request, base: seen!.id });
  expect(now(core.store, GATE)).toBe(CARDS[GATE]);
  expect(now(core.store, "Mill/18 Wheel.md")).toBe("only here\n");
  const [, edit] = await steps(core, GATE);
  const old = await core.readFile({ uri, file: GATE, revision: edit!.id });
  expect(old).toMatchObject({ text: "typed just now\n" });
  expect(savedEdits(core.store)).toEqual({});
});

test("a deleted file says so, can be read, and returns unless its name is taken", async () => {
  const core = await house();
  const [first] = await core.history({ uri });
  await change(core, { [GATE]: null });
  expect(await core.readFile({ uri, file: GATE })).toMatchObject({
    size: null,
    gone: { revision: first!.id },
  });
  await expect(
    core.restoreFile({ uri, file: GATE, revision: (await core.history({ uri }))[0]!.id }),
  ).rejects.toThrow("not in this version");
  const old = await core.readFile({ uri, file: GATE, revision: first!.id });
  expect(old).toMatchObject({ text: CARDS[GATE] });
  await change(core, { [`${GATE}/inside.md`]: "x\n" });
  const again = { uri, file: GATE, revision: first!.id };
  await expect(core.restoreFile(again)).rejects.toThrow("the same name");
  await change(core, { [`${GATE}/inside.md`]: null });
  fs.rmdirSync(join(core.store.root, HOUSE, GATE));
  await core.restoreFile(again);
  expect(now(core.store, GATE)).toBe(CARDS[GATE]);
  expect((await steps(core, GATE)).map((s) => s.change)).toEqual(["added", "deleted", "added"]);
  await expect(core.history({ uri, file: "Mill/none.md" })).rejects.toThrow("never was a file");
  await expect(core.history({ uri, file: "Mill" })).rejects.toThrow("is a directory");
});

test("the history of a file goes on through a move, and an old version gets the present name", async () => {
  const core = await house();
  const [first] = await core.history({ uri });
  put(core.store, { [GATE]: null, "Old/Gate.md": CARDS[GATE] });
  await core.scan();
  await change(core, { "Old/Gate.md": "spoilt\n" });
  expect(await steps(core, "Old/Gate.md")).toMatchObject([
    { change: "changed" },
    { change: "moved", other: GATE },
    { change: "added", name: GATE },
  ]);
  expect((await core.history({ uri }))[1]!.changes).toEqual([
    { file: "Old/Gate.md", change: "moved", from: GATE },
  ]);
  expect(await core.readFile({ uri, file: GATE })).toMatchObject({ gone: { to: "Old/Gate.md" } });
  const result = await core.restoreFile({ uri, file: "Old/Gate.md", revision: first!.id });
  expect(result).toMatchObject({ file: "Old/Gate.md", was: GATE });
  expect(now(core.store, "Old/Gate.md")).toBe(CARDS[GATE]);
  expect(now(core.store, GATE)).toBeNull();
  await expect(core.restoreFile({ uri, file: GATE, revision: first!.id })).rejects.toThrow("moved");
  expect(now(core.store, GATE)).toBeNull();
  expect(now(core.store, "Old/Gate.md")).toBe(CARDS[GATE]);
});

test("a resource that was deleted and restored does not look like a change of each file", async () => {
  const core = await house();
  core.remove({ uri });
  expect(core.locate({ path: `${HOUSE}/${GATE}` })).toEqual({ uri, file: GATE });
  const [gone, first] = await core.history({ uri });
  expect(gone).toMatchObject({ deleted: true, changed: 0 });
  await expect(core.restoreFile({ uri, file: GATE, revision: first!.id })).rejects.toThrow(
    "deleted",
  );
  expect(await core.readFile({ uri, file: GATE })).toMatchObject({ gone: { revision: first!.id } });
  await core.undelete({ uris: [uri] });
  expect((await core.history({ uri }))[0]).toMatchObject({ changed: 0, count: 3 });
  const changes = (await steps(core, GATE)).map((s) => s.change);
  expect(changes).toEqual(["back", "deleted", "added"]);
});

test("what cannot be compared as text says why", async () => {
  const core = await house({ ...CARDS, "scan.pdf": Buffer.from("%PDF-1.4 one") });
  await change(core, { "scan.pdf": Buffer.from("%PDF-1.4 two!"), "long.txt": "a\n".repeat(2.5e6) });
  const { files } = await core.compare({ uri });
  expect(files).toEqual([
    { file: "long.txt", change: "added", sizes: [null, 5e6], why: "large" },
    { file: "scan.pdf", change: "changed", sizes: [12, 13], why: "binary" },
  ]);
  expect(await core.readFile({ uri, file: "scan.pdf" })).toMatchObject({
    size: 13,
    why: "binary",
    onDisk: true,
  });
});

test("content of an extension can be read by file, but not put back", async () => {
  const core = await house();
  const other = "personal/feed/a";
  const origin = { extension: "feed", source: "x" };
  for (const text of ["one\n", "two\n", "three\n"]) {
    core.store.put(other, { "index.md": "# A\n", "part.md": text }, { kind: "synced", origin });
  }
  const at = { uri: `sowuu://${other}`, file: "part.md" };
  const [, before] = await core.history(at);
  await expect(core.restoreFile({ ...at, revision: before!.id })).rejects.toThrow("read-only");
  // Only the present version of it is kept. Its history then begins there, with all files.
  core.store.collectGarbage();
  expect(await core.history(at)).toMatchObject([{ file: { change: "added", size: 6 } }]);
  expect(await core.history({ uri: at.uri })).toMatchObject([{ changed: 2 }]);
});

test("a path leads to the resource that has it", async () => {
  const core = await house();
  write(core.store, `${HOUSE}/small/part.md`, "x\n");
  await core.scan();
  // It has the form of an address, and is still a file in another resource.
  expect(core.locate({ path: `${HOUSE}/small` })).toEqual({ uri, file: "small" });
  expect(core.locate({ path: HOUSE })).toEqual({ uri, file: null });
  expect(core.locate({ path: "personal/archive/none/Card.md" })).toBeNull();
  write(core.store, "personal/archive/new/index.md", "# New\n");
  write(core.store, "personal/archive/new/Card.md", "x\n");
  expect(core.locate({ path: "personal/archive/new/Card.md" })).toMatchObject({ file: "Card.md" });
  // macOS can hand over names in another form, and ignores their case.
  await change(core, { "Café.md": "x\n" });
  const file = "café.md".normalize("NFD");
  expect(core.locate({ path: `${HOUSE}/${file}` })?.file).toBe("café.md");
  expect(await core.readFile({ uri, file: "café.md" })).toMatchObject({ file: "Café.md" });
  const roof = "personal/Écrits/Roof #2 屋顶";
  write(core.store, `${roof}/index.md`, "# Roof\n");
  write(core.store, `${roof}/Été.md`, "x\n");
  const asked = `${roof}/Été.md`.normalize("NFD");
  expect(core.locate({ path: asked })).toEqual({ uri: uriOf(roof), file: "Été.md" });
});

test("restoring one file here keeps what another device wrote in the others meanwhile", async () => {
  const { world, a, b } = await twoHouses();
  put(a.store, { [GATE]: "spoilt\n" });
  await world.settle();
  put(b.store, { "Mill/18 Wheel.md": "# Wheel\n\nfrom the desktop\n" });
  await b.store.scan();
  await restore(a.store, GATE, 1);
  await world.settle();
  for (const { store } of [a, b]) {
    expect(now(store, GATE)).toBe(CARDS[GATE]);
    expect(now(store, "Mill/18 Wheel.md")).toContain("from the desktop");
    expect(store.head(HOUSE)!.conflicts).toEqual([]);
  }
  // A merge changes nothing that one of its sides has not changed already.
  const merged = [a, b].map(({ store }) => store.history(HOUSE).filter((r) => r.merged).length);
  expect(merged).toEqual([1, 1]);
  for (const { store } of [a, b]) {
    const changes = (await changesOf(store)).flat();
    const { parent, merged } = store.head(HOUSE)!;
    expect(store.versions.versions(HOUSE)[0]).toMatchObject({ parent, merged });
    expect(changes.filter((c) => c === "changed Mill/18 Wheel.md")).toHaveLength(1);
    expect(changes.filter((c) => c === `changed ${GATE}`)).toHaveLength(2);
  }
});

test("a file that a merge kept against a deletion is there in its history too", async () => {
  const { world, a, b } = await twoHouses();
  put(a.store, { [GATE]: null });
  await a.cycle();
  put(b.store, { [GATE]: "changed\n" });
  await world.settle();
  for (const { store } of [a, b]) {
    const [last] = await versionsOf(store, GATE);
    expect(store.blobs.read(last!.entry!)?.toString()).toBe("changed\n");
  }
});

test("a change that was taken back does not stay the present one", async () => {
  const store = openStore(tempDir());
  put(store, CARDS);
  await store.scan();
  put(store, { [GATE]: "tentative\n" });
  await store.scan();
  const tentative = store.head(HOUSE)!.id;
  expect((await versionsOf(store, GATE))[0]!.id).toBe(tentative);
  store.undo(HOUSE, tentative);
  const head = store.head(HOUSE)!.id;
  expect((await versionsOf(store, GATE))[0]!.id).toBe(head);
  expect(store.versions.versions(HOUSE)[0]!.id).toBe(head);
  put(store, { "new.md": "x\n" });
  await store.scan();
  const [last] = await versionsOf(store, GATE);
  expect(store.blobs.read(last!.entry!)?.toString()).toBe(CARDS[GATE]);
});

test("a file that is edited elsewhere while it is restored keeps both versions", async () => {
  const { world, a, b } = await twoHouses();
  put(a.store, { [GATE]: "spoilt\n" });
  await world.settle();
  put(b.store, { [GATE]: "written over it\n" });
  await restore(a.store, GATE, 1);
  await world.settle();
  for (const { store } of [a, b]) {
    const { files, conflicts } = store.head(HOUSE)!;
    const all = [...files, ...conflicts.flatMap((c) => c.files)].filter((f) => f.path === GATE);
    expect(all.map((f) => store.blobs.read(f)!.toString()).toSorted()).toEqual([
      CARDS[GATE],
      "written over it\n",
    ]);
  }
  // Restoring the file settles nothing by itself: the other version stays until somebody looked at it.
  const first = (await versionsOf(a.store, GATE)).length - 1;
  await restore(a.store, GATE, first);
  expect(a.store.head(HOUSE)!.conflicts).toHaveLength(1);
});

test("a device that skips a large file can bring back its small version, and skips nothing else for it", async () => {
  const large = "x".repeat(5000);
  const { world, a, b } = await twoHouses({ ...CARDS, "other.txt": large }, { maxFileSize: 1000 });
  put(a.store, { [GATE]: large });
  await world.settle();
  expect(now(b.store, GATE)).toBeNull();
  const [skipped] = await versionsOf(b.store, GATE);
  expect(() => b.store.restoreFile(HOUSE, GATE, skipped!.entry!, skipped!.id)).toThrow(
    "not on this device",
  );
  await restore(b.store, GATE, 1);
  await world.settle();
  for (const { store } of [a, b]) expect(now(store, GATE)).toBe(CARDS[GATE]);
  expect(now(a.store, "other.txt")).toBe(large);
  expect(now(b.store, "other.txt")).toBeNull();
  expect(b.store.head(HOUSE)!.files).toHaveLength(4);
});

test("versions that an older Sowuu or another device added are completed", async () => {
  const dir = tempDir();
  const store = openStore(dir);
  put(store, CARDS);
  await store.scan();
  await store.versions.complete(HOUSE);
  put(store, { [GATE]: "one\n" });
  await store.scan();
  put(store, { [GATE]: "two\n" });
  await store.scan();
  // Both at once, as the app and the command line can ask.
  await Promise.all([store.versions.complete(HOUSE), store.versions.complete(HOUSE)]);
  expect(await changesOf(store)).toHaveLength(3);
  // The numbers of rows in the database can change when it is written anew.
  store.db.sql.exec("VACUUM");
  put(store, { [GATE]: "three\n" });
  await store.scan();
  const sizes = (await versionsOf(store, GATE)).map((v) => v.entry?.size);
  expect(sizes).toEqual([6, 4, 4, CARDS[GATE].length]);
});

test("a name that two files had one after the other means each in its time", async () => {
  const core = await house({ "index.md": "# House\n", "plan.md": "old plan\n" });
  await change(core, { "plan-new.md": "new plan\n" });
  const [both] = await core.history({ uri });
  await change(core, { "plan.md": null });
  await change(core, { "plan-new.md": "new plan, longer\n" });
  const [between] = await core.history({ uri });
  await change(core, { "plan-new.md": null, "plan.md": "new plan, longer\n" });

  expect((await steps(core, "plan.md")).map(({ name, change: c }) => `${c} ${name}`)).toEqual([
    "moved plan.md",
    "changed plan-new.md",
    "deleted plan.md",
    "added plan.md",
  ]);
  const text = async (revision: string) => {
    const found = await core.readFile({ uri, file: "plan.md", revision });
    return found && "text" in found ? found.text : null;
  };
  expect(await text(both!.id)).toBe("old plan\n");
  expect(await text(between!.id)).toBe("new plan, longer\n");
  await expect(core.restoreFile({ uri, file: "plan.md", revision: both!.id })).rejects.toThrow(
    "another file",
  );
  expect(now(core.store, "plan.md")).toBe("new plan, longer\n");
});

test("each device is named only for what it changed itself", async () => {
  const { world, a, b } = await twoHouses({
    "index.md": "# House\n",
    "1.md": "a\n\nb\n\ne\n",
    "2.md": "two\n",
  });
  put(a.store, { "1.md": "A\n\nb\n\ne\n" });
  // The first of these never arrives on the laptop, only the second.
  put(b.store, { "2.md": "two and\n" });
  await b.cycle();
  put(b.store, { "1.md": "a\n\nb\n\nE\n", "2.md": "two and more\n" });
  await b.cycle();
  await world.settle();
  expect(now(a.store, "1.md")).toBe("A\n\nb\n\nE\n");

  const [merged, theirs] = await changesOf(a.store);
  expect(theirs).toEqual(["changed 1.md", "changed 2.md"]);
  expect(merged).toEqual(["changed 1.md"]);
  const sent = a.store.versions.versions(HOUSE)[1]!;
  const before = a.store.versions.entries(HOUSE, sent)[0]!.before!;
  expect(a.store.blobs.read(before)!.toString()).toBe("a\n\nb\n\ne\n");

  // A file that only the laptop changed.
  put(a.store, { "1.md": "only here\n" });
  put(b.store, { "2.md": "2\n" });
  await b.cycle();
  put(b.store, { "2.md": "22\n" });
  await b.cycle();
  await world.settle();
  expect((await changesOf(a.store)).slice(0, 2)).toEqual([[], ["changed 2.md"]]);
});

test("a comparison of much text names what it leaves out, and lets others work", async () => {
  const lines = (seed: number) =>
    Array.from({ length: 10_000 }, (_, i) => `line ${(i * (7919 + seed * 613)) % 10_007}`).join(
      "\n",
    );
  const many = (seed: number) =>
    Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`${n}.md`, lines(seed * n)]));
  const core = await house({ "index.md": "# House\n", ...many(1), "long.json": "1".repeat(3e6) });
  await change(core, { ...many(5), "long.json": "2".repeat(3e6) });
  let turns = 0;
  let longest = 0;
  let last = performance.now();
  let running = true;
  const tick = () => {
    const now = performance.now();
    longest = Math.max(longest, now - last);
    last = now;
    if (!running) return;
    turns++;
    setImmediate(tick);
  };
  setImmediate(tick);
  const started = performance.now();
  const { files } = await core.compare({ uri });
  const total = performance.now() - started;
  running = false;
  const compared = files.filter((f) => f.hunks !== undefined || f.why === "large").length;
  expect(files).toHaveLength(7);
  expect(files.some((f) => f.hunks === undefined)).toBe(true);
  expect(JSON.stringify(files).length).toBeLessThan(5e6);
  // Other work ran between compared files, rather than waiting for the entire comparison.
  expect(compared).toBeGreaterThanOrEqual(1);
  expect(turns).toBeGreaterThanOrEqual(compared);
  if (compared >= 2) expect(longest).toBeLessThan(total);
});

test("a deleted file returns into its directory, also when that is written differently now", async () => {
  const core = await house();
  await change(core, { [GATE]: null });
  fs.renameSync(join(core.store.root, HOUSE, "Mill"), join(core.store.root, HOUSE, "other"));
  fs.renameSync(join(core.store.root, HOUSE, "other"), join(core.store.root, HOUSE, "mill"));
  await core.scan();
  const { id } = (await steps(core, GATE)).find((s) => s.change === "added")!;
  await core.restoreFile({ uri, file: GATE, revision: id });
  expect(now(core.store, "mill/17 Gate.md")).toBe(CARDS[GATE]);
});

test("the old name of a moved file tells where it went, and a deleted directory that it was one", async () => {
  const core = await house();
  await change(core, { [GATE]: null, "gate.md": CARDS[GATE] });
  const { files } = await core.compare({ uri, file: GATE });
  expect(files).toMatchObject([{ file: "gate.md", change: "moved", from: GATE, hunks: [] }]);
  await change(core, { "Mill/18 Wheel.md": null });
  await expect(core.history({ uri, file: "Mill" })).rejects.toThrow(/Mill was a directory/);
});

test("a version says whether it did the same to all of its files", async () => {
  const of = (dir: string) =>
    Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`${dir}/${i}.md`, `${dir} ${i}\n`]));
  const core = await house({ "index.md": "# House\n", ...of("z") });
  await change(core, {
    ...of("a"),
    ...Object.fromEntries(Object.keys(of("z")).map((file) => [file, null])),
  });
  const [mixed, first] = await core.history({ uri });
  expect([mixed!.changed, mixed!.all, first!.all]).toEqual([60, null, "added"]);
});

test("a file that is saved while its history is completed does not disturb it", async () => {
  const core = await house();
  for (let n = 0; n < 5; n++) await change(core, { [GATE]: `${n}\n` });
  // So slow that it pauses after each version.
  let time = Date.now();
  const clock = vi.spyOn(Date, "now").mockImplementation(() => (time += 50));
  onTestFinished(() => clock.mockRestore());
  const asked = core.history({ uri, file: GATE });
  await new Promise((resolve) => setImmediate(resolve));
  put(core.store, { [GATE]: "the last\n" });
  core.store.refresh(HOUSE);
  expect((await asked)[0]!.id).toBe(core.store.head(HOUSE)!.id);
});

test("a limit counts changes of the file, not other files in the folder", async () => {
  const core = await house();
  for (let n = 0; n < 6; n++) await change(core, { [GATE]: `${n}\n` });
  await change(core, { "Mill/18 Wheel.md": "later\n" });
  expect(await core.history({ uri })).toHaveLength(8);
  expect(await core.history({ uri, file: GATE })).toHaveLength(7);
  expect(await core.history({ uri, file: GATE, limit: 2 })).toHaveLength(2);
});

test("restoring stops if another file took the name or the chosen file changed during the request", async () => {
  const core = await house();
  const [first] = await steps(core, GATE);
  const request = { uri, file: GATE, revision: first!.id };
  await change(core, { [GATE]: "bad" });
  const [seen] = await steps(core, GATE);
  await change(core, { [GATE]: "before restoring" });
  await expect(core.restoreFile({ ...request, base: seen!.id })).rejects.toThrow("changed");
  expect(now(core.store, GATE)).toBe("before restoring");
  const restore = core.restoreFile(request);
  put(core.store, { [GATE]: "while restoring" });
  await expect(restore).rejects.toThrow("changed");
  expect(now(core.store, GATE)).toBe("while restoring");
  await change(core, { [GATE]: null });
  await change(core, { [GATE]: "different" });
  await expect(core.restoreFile(request)).rejects.toThrow("another file");
  expect(now(core.store, GATE)).toBe("different");
});

test("a damaged old piece cannot become the current version", async () => {
  const core = await house();
  const [first] = await versionsOf(core.store, GATE);
  await change(core, { [GATE]: "keep me" });
  const hash = first!.entry!.hash;
  fs.writeFileSync(join(core.store.home, "blobs", hash.slice(0, 2), hash), "broken");
  await expect(core.restoreFile({ uri, file: GATE, revision: first!.id })).rejects.toThrow(
    "not on this device",
  );
  expect(now(core.store, GATE)).toBe("keep me");
});

test("a skipped old version is fetched by itself and a newer edit from sync wins", async () => {
  const dir = tempDir();
  const server = await startServer(dir);
  const a = await startCore(dir, "desk");
  const b = await startCore(dir, "laptop");
  const long = "oak".repeat(1000);
  await change(a, { ...CARDS, [GATE]: long, "other.txt": "pine".repeat(1000) });
  await a.connect(server);
  b.configure({ policy: { maxFileSize: 1000 } });
  await b.join({ invite: await a.invite() });
  await eventually(() => expect(now(b.store, "index.md")).toBe(CARDS["index.md"]));
  const [first] = await steps(b, GATE);
  expect(first!.available).toBe(false);
  await change(a, { [GATE]: "bad" });
  await eventually(() => expect(now(b.store, GATE)).toBe("bad"));
  const request = { uri, file: GATE, revision: first!.id };
  const [seen] = await steps(b, GATE);
  await change(a, { [GATE]: "fresh" });
  await eventually(() => expect(now(b.store, GATE)).toBe("fresh"));
  await expect(b.restoreFile({ ...request, base: seen!.id })).rejects.toThrow("changed");
  expect(now(b.store, GATE)).toBe("fresh");
  await b.restoreFile(request);
  await eventually(() => expect(now(a.store, GATE)).toBe(long));
  expect(now(b.store, GATE)).toBe(long);
  expect(now(b.store, "other.txt")).toBeNull();
});

test("reading a current file does not build the history of the folder", async () => {
  const core = await house();
  await change(core, { [GATE]: "today" });
  const build = vi.spyOn(core.store.versions, "complete");
  expect(await core.readFile({ uri, file: GATE })).toMatchObject({ text: "today" });
  expect(build).not.toHaveBeenCalled();
});

test("the current spelling wins after a move that only changed case", async () => {
  const core = await house();
  const [first] = await steps(core, GATE);
  const lower = "Mill/17 gate.md";
  await change(core, { [GATE]: null, [lower]: CARDS[GATE] });
  await change(core, { [lower]: "spoilt" });
  expect((await steps(core, GATE))[0]!.name).toBe(lower);
  await core.restoreFile({ uri, file: GATE, revision: first!.id });
  expect(now(core.store, lower)).toBe(CARDS[GATE]);
});

test("a deletion does not connect two files through a name they once shared", async () => {
  const core = await house();
  const [first] = await steps(core, GATE);
  await change(core, { [GATE]: null });
  await change(core, { [GATE]: "different" });
  await change(core, { [GATE]: null, "new.md": "different" });
  expect(await core.readFile({ uri, file: "new.md", revision: first!.id })).toMatchObject({
    size: null,
  });
  expect((await steps(core, "new.md")).map((s) => s.change)).toEqual(["moved", "added"]);
});

test.each(["move", "edit"])(
  "history follows the folder when sync merges the %s first",
  async (first) => {
    const { world, a, b } = await twoHouses();
    const next = "East/17 Gate.md";
    const dir = a.store.dirOf(HOUSE);
    fs.renameSync(join(dir, "Mill"), join(dir, "East"));
    put(b.store, { [GATE]: "repaired", "Mill/18 Wheel.md": "new wheel" });
    await (first === "move" ? a : b).cycle();
    await world.settle();
    for (const { store } of [a, b]) {
      const history = await versionsOf(store, next);
      expect(history[0]!.entry?.path).toBe(next);
      expect(history.at(-1)?.file).toBe(GATE);
      expect(history.filter((s) => s.change === "moved")).toHaveLength(1);
    }
    await restore(a.store, next, (await versionsOf(a.store, next)).length - 1);
    await world.settle();
    for (const { store } of [a, b]) {
      expect(now(store, next)).toBe(CARDS[GATE]);
      expect(now(store, GATE)).toBeNull();
      expect(now(store, "East/18 Wheel.md")).toBe("new wheel");
    }
  },
);

test("whole-resource restore refuses an unscanned disk edit by default", async () => {
  const core = await house({ "index.md": "# House\n\nFirst.\n" });
  const [first] = await core.history({ uri });
  await change(core, { "index.md": "# House\n\nSecond.\n" });
  // Edit on disk without scanning: default restore must not silently replace it.
  put(core.store, { "index.md": "# House\n\nUnsaved.\n" });
  expect(() => core.restore({ uri, revision: first!.id })).toThrow("changed");
  expect(now(core.store, "index.md")).toBe("# House\n\nUnsaved.\n");
  // Now that the edit is recorded in history, restore succeeds.
  core.restore({ uri, revision: first!.id });
  expect(now(core.store, "index.md")).toBe("# House\n\nFirst.\n");
});
