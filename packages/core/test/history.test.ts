import * as fs from "node:fs";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import type { Core } from "../src/core.ts";
import { Store } from "../src/store.ts";
import { openStore, read, savedEdits, startCore, tempDir, write } from "./helpers.ts";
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
  const entry = (await versionsOf(store, file))[version]!.entry!;
  return store.restoreFile(HOUSE, file, entry);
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

test("an edit from a moment ago is a version of its own before a file is restored", async () => {
  const core = await house();
  const [first] = await core.history({ uri });
  put(core.store, { [GATE]: "typed just now\n", "Mill/18 Wheel.md": "and here\n" });
  await core.restoreFile({ uri, file: GATE, revision: first!.id });
  expect(now(core.store, GATE)).toBe(CARDS[GATE]);
  expect(now(core.store, "Mill/18 Wheel.md")).toBe("and here\n");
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
  // Whoever names the old place gets the file there, and the other one stays.
  await core.restoreFile({ uri, file: GATE, revision: first!.id });
  expect(now(core.store, GATE)).toBe(CARDS[GATE]);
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
  store.undo(HOUSE, store.head(HOUSE)!.id);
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
  expect(() => b.store.restoreFile(HOUSE, GATE, skipped!.entry!)).toThrow("not on this device");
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
