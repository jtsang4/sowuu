import * as fs from "node:fs";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { CHUNK } from "../src/blobs.ts";
import { isResourcePath, safeId } from "../src/names.ts";
import { copyName } from "../src/store.ts";
import { openStore, read, tempDir, write } from "./helpers.ts";

const NOTE = "personal/note/a1";

test("files written directly become resources with history", async () => {
  const store = openStore(tempDir());
  write(store, `${NOTE}/index.md`, "# First\n\nhello sowuu://personal/project/x1 飞书会议\n");
  write(store, `${NOTE}/files/a.png`, new Uint8Array([0, 1, 2]));
  await store.scan();
  write(store, `${NOTE}/index.md`, "# Second\n");
  await store.scan();
  await store.scan();

  expect(store.history(NOTE)).toHaveLength(2);
  expect(store.read(`sowuu://${NOTE}`)).toMatchObject({ title: "Second", type: "note" });
  expect(store.read(NOTE)?.files.map((f) => f.path)).toEqual(["files/a.png", "index.md"]);

  store.restore(NOTE, store.history(NOTE)[1]!.id);
  expect(read(store, `${NOTE}/index.md`)).toContain("# First");
  expect(store.backlinks("personal/project/x1").map((r) => r.title)).toEqual(["First"]);
  expect(store.search("飞书").map((r) => r.title)).toEqual(["First"]);
  expect(store.search("HELLO 会议")[0]?.snippet).toContain("hello");
  store.flush();
  expect(read(store, "personal/note/LIST.md")).toContain("[First](a1/index.md)");
});

test("synced content is restored and the edit is kept aside", async () => {
  const store = openStore(tempDir());
  const path = "personal/lark/meeting/m1";
  store.put(path, { "index.md": "# Meeting\n" }, { kind: "synced", origin: { extension: "lark" } });
  write(store, `${path}/index.md`, "# Changed by mistake\n");
  await store.scan();
  expect(read(store, `${path}/index.md`)).toBe("# Meeting\n");
  const [notice] = store.notices();
  const saved = /moved to (.*)$/.exec(notice!.message)![1]!;
  expect(fs.readFileSync(join(saved, "index.md"), "utf8")).toBe("# Changed by mistake\n");
});

test("one missing directory is a deletion, a mass disappearance is not", async () => {
  const store = openStore(tempDir());
  for (let i = 0; i < 30; i++) write(store, `personal/note/n${i}/index.md`, `# ${i}\n`);
  await store.scan();
  fs.rmSync(store.dirOf("personal/note/n0"), { recursive: true });
  await store.scan();
  expect(store.list()).toHaveLength(29);

  fs.rmSync(join(store.root, "personal"), { recursive: true });
  await store.scan();
  expect(store.paused()).toMatchObject({ reason: "many-deletions", count: 29 });
  expect(store.list()).toHaveLength(29);
  store.restoreMissing();
  expect(read(store, "personal/note/n7/index.md")).toBe("# 7\n");

  fs.renameSync(store.root, `${store.root}-unplugged`);
  await store.scan();
  expect(store.paused()?.reason).toBe("root-missing");
  expect(store.list()).toHaveLength(29);
  fs.renameSync(`${store.root}-unplugged`, store.root);
  await store.scan();
  expect(store.paused()).toBeUndefined();
});

test("a crash while replacing files does not look like an edit", async () => {
  const dir = tempDir();
  let store = openStore(dir);
  store.put(NOTE, { "index.md": "old\n", "files/a.txt": "old a\n", "files/b.txt": "old b\n" });
  store.put(NOTE, { "index.md": "new\n", "files/a.txt": "new a\n", "files/b.txt": "new b\n" });
  const [head, before] = store.history(NOTE);
  // The state after stopping between a.txt and b.txt, plus an edit the user made meanwhile.
  write(store, `${NOTE}/files/b.txt`, "old b\n");
  write(store, `${NOTE}/index.md`, "old\n");
  store.db.run("UPDATE resources SET disk = ?, writing = ?", before!.id, head!.id);
  store.close();

  store = openStore(dir);
  await store.scan();
  expect(store.history(NOTE)).toHaveLength(2);
  expect(read(store, `${NOTE}/index.md`)).toBe("new\n");
  expect(read(store, `${NOTE}/files/b.txt`)).toBe("new b\n");

  store.db.run("UPDATE resources SET disk = ?, writing = ?", before!.id, head!.id);
  write(store, `${NOTE}/index.md`, "user text\n");
  write(store, `${NOTE}/files/b.txt`, "old b\n");
  await store.scan();
  // The edit was made on top of the old version, so it must not silently replace the new one.
  const [copy] = store.head(NOTE)!.conflicts;
  expect(read(store, `${NOTE}/index.md`)).toBe("new\n");
  expect(read(store, `${NOTE}/conflicts/${copyName(copy!)}/index.md`)).toBe("user text\n");
  expect(read(store, `${NOTE}/files/b.txt`)).toBe("new b\n");
});

test("unusable names are reported instead of failing on another device", async () => {
  const store = openStore(tempDir());
  write(store, `${NOTE}/index.md`, "# ok\n");
  write(store, `${NOTE}/${"x".repeat(240)}.txt`, "x");
  write(store, "personal/note/Bad_Name/index.md", "x");
  await store.scan();
  expect(
    store
      .problems()
      .map((p) => p.path)
      .sort(),
  ).toEqual([NOTE, "personal/note/Bad_Name"].sort());
  expect(store.read(NOTE)?.files.map((f) => f.path)).toEqual(["index.md"]);
});

test("large files are stored in pieces and history can be collected", () => {
  const store = openStore(tempDir());
  const log = Buffer.alloc(CHUNK * 2 + 10, "a");
  const path = "personal/log/l1";
  store.put(path, { "index.md": "log\n", "original/log.txt": log }, { kind: "synced" });
  store.put(path, { "index.md": "log 2\n", "original/log.txt": log }, { kind: "synced" });
  expect(fs.statSync(join(store.dirOf(path), "original/log.txt")).size).toBe(log.length);
  expect(store.head(path)!.files[1]!.chunks).toHaveLength(3);
  store.collectGarbage();
  expect(store.history(path)).toHaveLength(1);
  fs.rmSync(join(store.dirOf(path), "original/log.txt"));
  store.refresh(path);
  expect(fs.statSync(join(store.dirOf(path), "original/log.txt")).size).toBe(log.length);
});

test("pruning imports protects pending writes, the last server copy and an unconfirmed upload", () => {
  const store = openStore(tempDir());
  const put = (text: string) => store.put(NOTE, { "index.md": text }, { kind: "synced" });
  const authored = store.put(NOTE, { "index.md": "authored" });
  const server = put("server");
  const sent = put("sent");
  const writing = put("writing");
  const before = put("before");
  const old = put("obsolete");
  const current = put("unsent");
  store.db.run(
    "UPDATE resources SET server = ?, inflight = ?, writing = ?, disk = ?",
    server.id,
    sent.id,
    writing.id,
    before.id,
  );
  expect(store.collectGarbage()).toBe("obsolete".length);
  expect(store.revision(old.id)).toBeNull();
  for (const revision of [authored, server, sent, writing, before, current]) {
    expect(store.revision(revision.id)).toEqual(revision);
    expect(store.blobs.read(revision.files[0]!)).not.toBeNull();
  }
});

test("any text becomes an ID that is valid, stable and its own", () => {
  const texts = [
    "abc-1",
    "ABC-1",
    "https://example.com/a?b=1",
    "https://example.com/a?b=2",
    "会议",
  ];
  const ids = [...texts, "con", "conflicts", "a".repeat(300)].map(safeId);
  expect(ids[0]).toBe("abc-1");
  expect(new Set(ids).size).toBe(8);
  for (const id of ids) expect(isResourcePath(`personal/x/${id}`)).toBe(true);
});
