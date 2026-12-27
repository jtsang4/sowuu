import * as fs from "node:fs";
import { join } from "node:path";
import { DiskStorage, SyncServer } from "@sowuu/server";
import { expect, onTestFinished, test } from "vite-plus/test";
import { SpaceSync } from "../src/sync/space.ts";
import { eventually, files, read, startCore, startServer, tempDir, write } from "./helpers.ts";
import { NOTE, twoMachines } from "./sync-helpers.ts";

// What people and programs do at an unlucky moment.

test("an edit made right after Sowuu replaced a file is noticed", async () => {
  const { world, a, b } = await twoMachines("one\n");
  write(a.store, `${NOTE}/index.md`, "two\n");
  await a.cycle();
  const { db } = b.store;
  const run = db.run.bind(db);
  let isDone = false;
  // The first thing that happens after the file was put in place is the record of it.
  db.run = (sql, ...params) => {
    if (!isDone && sql.includes("INTO shown") && read(b.store, `${NOTE}/index.md`) === "two\n") {
      isDone = true;
      write(b.store, `${NOTE}/index.md`, "two, and more\n");
    }
    return run(sql, ...params);
  };
  await b.cycle();
  db.run = run;
  expect(isDone).toBe(true);
  await world.settle();
  expect(read(a.store, `${NOTE}/index.md`)).toBe("two, and more\n");
});

test("saving index.md through the app keeps another file saved at that moment", async () => {
  const core = await startCore(tempDir(), "one");
  const { store } = core;
  core.write({ uri: NOTE, files: { "index.md": "text\n", "notes.md": "old\n" } });
  write(store, `${NOTE}/notes.md`, "new\n");
  core.write({ uri: NOTE, files: { "index.md": "text 2\n" } });
  expect(read(store, `${NOTE}/notes.md`)).toBe("new\n");
  expect(read(store, `${NOTE}/index.md`)).toBe("text 2\n");
});

test("saving a text that was deleted elsewhere meanwhile keeps its attachments", async () => {
  const core = await startCore(tempDir(), "one");
  const { revision: base } = core.write({
    uri: NOTE,
    files: { "index.md": "text\n", "photo.txt": "photo\n" },
  });
  core.remove({ uri: NOTE });
  core.write({ uri: NOTE, files: { "index.md": "text, continued\n" }, base });
  expect(read(core.store, `${NOTE}/photo.txt`)).toBe("photo\n");
  expect(read(core.store, `${NOTE}/index.md`)).toBe("text, continued\n");
});

test("an exclusive action without a result takes back nothing", async () => {
  const dir = tempDir();
  files(join(dir, "builtin/job"), {
    "package.json": {
      name: "job",
      version: "1.0.0",
      type: "module",
      sowuu: { title: "Job", api: 1, types: "types.ts", owns: ["job"] },
    },
    "types.ts": `export default (ctx) => ctx.type({
      id: "job", title: "Job", plural: "Jobs",
      create: { input: {}, run: () => ({ title: "t", body: "b" }) },
      actions: { check: { title: "Check", exclusive: true, run: async () => {
        const { existsSync, writeFileSync } = process.getBuiltinModule("node:fs");
        writeFileSync(${JSON.stringify(join(dir, "started"))}, "");
        while (!existsSync(${JSON.stringify(join(dir, "go"))})) {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        return { message: "Nothing to do" };
      } } },
    });`,
  });
  const options = { builtinDir: join(dir, "builtin") };
  const [one, two] = await Promise.all([
    startCore(dir, "one", options),
    startCore(dir, "two", options),
  ]);
  const uri = "personal/job/a";
  one.write({ uri, files: { "index.md": "text\n", "other.md": "x\n" } });
  await one.connect(await startServer(dir));
  await two.join({ invite: await one.invite() });
  await eventually(() => expect(read(two.store, `${uri}/index.md`)).toBe("text\n"));
  const acting = two.act({ target: uri, action: "check" });
  await eventually(() => expect(fs.existsSync(join(dir, "started"))).toBe(true));
  write(two.store, `${uri}/index.md`, "text, and more\n");
  one.write({ uri, files: { "other.md": "changed on one\n" } });
  await one.sync();
  fs.writeFileSync(join(dir, "go"), "");
  expect(await acting).toMatchObject({ message: "Nothing to do", tentative: false });
  await two.sync();
  expect(read(two.store, `${uri}/index.md`)).toBe("text, and more\n");
  expect(read(two.store, `${uri}/other.md`)).toBe("changed on one\n");
});

test("a disk that comes back after its files were put back elsewhere reverts nothing", async () => {
  const { world, a, b } = await twoMachines("one\n");
  write(a.store, `${NOTE}/a.txt`, "1\n");
  await world.settle();
  const { root } = b.store;
  fs.renameSync(root, `${root}-away`);
  await b.store.scan();
  expect(b.store.paused()?.reason).toBe("root-missing");
  b.store.restoreMissing();
  expect(read(b.store, `${NOTE}/a.txt`)).toBe("1\n");
  write(a.store, `${NOTE}/index.md`, "one, and much more\n");
  write(a.store, `${NOTE}/a.txt`, "2\n");
  await world.settle();
  expect(read(b.store, `${NOTE}/index.md`)).toBe("one, and much more\n");

  // The disk is plugged in again, and covers the directory that was made in its place.
  fs.rmSync(root, { recursive: true });
  fs.renameSync(`${root}-away`, root);
  write(b.store, `${NOTE}/index.md`, "one, typed on the other computer\n");
  await world.settle();
  expect(b.store.paused()?.reason).toBe("root-missing");
  b.store.restoreMissing();
  await world.settle();
  for (const m of [a, b]) {
    expect(read(m.store, `${NOTE}/a.txt`)).toBe("2\n");
    expect(read(m.store, `${NOTE}/index.md`)).toBe("one, and much more\n");
    const [copy] = m.store.head(NOTE)!.conflicts;
    const text = m.store.blobs.read(copy!.files[0]!)!.toString();
    expect(text).toBe("one, typed on the other computer\n");
  }
});

test("a device that comes back to an earlier server sends what it wrote meanwhile", async () => {
  const dir = tempDir();
  const [first, second] = [await startServer(dir), await startServer(dir, "second")];
  const [laptop, devbox] = await Promise.all([startCore(dir, "laptop"), startCore(dir, "devbox")]);
  laptop.write({ uri: NOTE, files: { "index.md": "one\n" } });
  await laptop.connect(first);
  await laptop.sync();
  await devbox.join({ invite: await laptop.invite() });
  await devbox.sync();
  await devbox.disconnect();
  await devbox.connect(second);
  await devbox.sync();
  await devbox.disconnect();
  devbox.write({ uri: NOTE, files: { "index.md": "changed while away\n" } });
  await devbox.join({ invite: await laptop.invite() });
  await devbox.sync();
  await laptop.sync();
  expect(read(laptop.store, `${NOTE}/index.md`)).toBe("changed while away\n");
});

test.each([true, false])("devices send what a restored server lost (%s)", async (hasReceived) => {
  const { world, a, b } = await twoMachines("one\n");
  const backup = join(world.dir, "backup");
  fs.cpSync(join(world.dir, "server"), backup, { recursive: true });
  write(a.store, `${NOTE}/index.md`, "two\n");
  write(a.store, "personal/note/new/index.md", "new\n");
  await a.cycle();

  const storage = new DiskStorage(join(backup, "blobs"));
  const server = new SyncServer({ dataDir: backup, storage });
  onTestFinished(() => server.close());
  const fetch = async (url: string, init?: RequestInit) => server.app.request(url, init);
  if (hasReceived) await world.settle();
  for (const m of [a, b]) m.sync = new SpaceSync(m.store, m.membership, fetch);
  // The restored server gives numbers again that the other device has seen already.
  write(a.store, "personal/note/later/index.md", "later\n");
  await a.cycle();
  write(b.store, `${NOTE}/b.txt`, "three\n");
  await world.settle();
  for (const m of [a, b]) {
    expect(read(m.store, `${NOTE}/index.md`)).toBe("two\n");
    expect(read(m.store, `${NOTE}/b.txt`)).toBe("three\n");
    expect(read(m.store, "personal/note/new/index.md")).toBe("new\n");
    expect(read(m.store, "personal/note/later/index.md")).toBe("later\n");
    expect(m.sync.status()).toMatchObject({ unsent: 0, rejected: [] });
    expect(m.store.head(NOTE)!.conflicts).toEqual([]);
  }
});

test("a restored server that gives a revision its old number again is noticed", async () => {
  const { world, a, b } = await twoMachines("one\n");
  const backup = join(world.dir, "backup");
  fs.cpSync(join(world.dir, "server"), backup, { recursive: true });
  const [second, third, late] = ["second", "third", "late"].map((id) => `personal/note/${id}`);
  for (const path of [second!, third!]) {
    write(a.store, `${path}/index.md`, "text\n");
    await a.cycle();
  }
  await world.settle();

  const server = new SyncServer({
    dataDir: backup,
    storage: new DiskStorage(join(backup, "blobs")),
  });
  onTestFinished(() => server.close());
  const fetch = async (url: string, init?: RequestInit) => server.app.request(url, init);
  for (const m of [a, b]) m.sync = new SpaceSync(m.store, m.membership, fetch);
  write(a.store, `${late}/index.md`, "late\n");
  await a.store.scan();
  a.store.startOver("personal", a.membership.space);
  for (const path of [late!, third!]) expect(await a.sync.sendFirst(path, null)).toBe(true);
  await world.settle();
  expect(read(b.store, `${late}/index.md`)).toBe("late\n");
});

test("a deleted resource that the user puts back has the attachments that were never here", async () => {
  const { world, a, b } = await twoMachines("x\n", { maxFileSize: 10 });
  write(a.store, `${NOTE}/big.txt`, "a large attachment\n");
  await world.settle();
  const trash = join(world.dir, "trash");
  fs.renameSync(b.store.dirOf(NOTE), trash);
  await b.cycle();
  fs.mkdirSync(join(b.store.root, "personal/note"), { recursive: true });
  fs.renameSync(trash, b.store.dirOf(NOTE));
  await world.settle();
  expect(read(a.store, `${NOTE}/big.txt`)).toBe("a large attachment\n");
});

test("a LIST.md of the user inside a resource is noticed", async () => {
  const core = await startCore(tempDir(), "one");
  core.write({ uri: NOTE, files: { "index.md": "x\n" } });
  write(core.store, `${NOTE}/LIST.md`, "my list\n");
  expect(core.store.scanFiles([`${NOTE}/LIST.md`, "personal/note/LIST.md"])).toBe(true);
  expect(core.store.head(NOTE)!.files.map((f) => f.path)).toContain("LIST.md");
});
