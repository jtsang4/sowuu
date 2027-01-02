import { renameSync } from "node:fs";
import { join } from "node:path";
import type { Changes } from "@sowuu/server/protocol";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { CHUNK, sha256 } from "../src/blobs.ts";
import { mergeRevisions } from "../src/merge.ts";
import { sameFiles, sameSnapshot } from "../src/model.ts";
import { createSigningKeys, parseInvite } from "../src/sync/crypto.ts";
import { SyncRunner } from "../src/sync/runner.ts";
import { createSpace, joinSpace, SpaceSync } from "../src/sync/space.ts";
import { read, write } from "./helpers.ts";
import { NOTE, publish, twoMachines, World } from "./sync-helpers.ts";

// An update changes only what the reader understands. The server still holds the same bytes.
const reader = vi.hoisted(() => ({ updated: false }));
vi.mock(import("../src/model.ts"), async (original) => {
  const model = await original();
  return {
    ...model,
    get REVISION_FORMAT() {
      return reader.updated ? model.REVISION_FORMAT : 1;
    },
  };
});

const update = "This content was made by a newer version of Sowuu. Update Sowuu on this device.";

test("only the newer resource waits, then the same commit arrives after an update", async () => {
  const { a, b } = await twoMachines();
  a.store.put(NOTE, { "index.md": "new\n" });
  await a.cycle();
  const id = await publish(a, NOTE, { minFormat: 2, label: "keep" });
  a.store.put("personal/note/other", { "index.md": "other\n" });
  await a.cycle();
  b.store.put(NOTE, { "index.md": "local\n" });
  await b.cycle();
  expect(b.sync.status()).toMatchObject({ rejected: [{ message: update }], unsent: 1 });
  expect(read(b.store, "personal/note/other/index.md")).toBe("other\n");
  expect(read(b.store, `${NOTE}/index.md`)).toBe("local\n");
  b.restart();
  await b.cycle();
  expect(b.sync.status().rejected).toHaveLength(1);

  reader.updated = true;
  onTestFinished(() => {
    reader.updated = false;
  });
  b.restart();
  await b.cycle();
  expect(b.sync.status()).toMatchObject({ rejected: [], unsent: 0 });
  expect(b.store.head(NOTE)).toMatchObject({ parent: id, minFormat: 2, label: "keep" });
  expect(read(b.store, `${NOTE}/index.md`)).toBe("new\n");
  const copy = b.store.head(NOTE)!.conflicts[0]!;
  expect(b.store.blobs.read(copy.files[0]!)?.toString()).toBe("local\n");
});

test.each([
  [{ minFormat: 2, files: "future" }, undefined, update],
  [{}, 2, update],
  [{ minFormat: "2" }, undefined, "This change is invalid."],
  [{ files: [{ path: "../bad" }] }, undefined, "This change is invalid."],
] as const)(
  "a refused change explains why, fields %j, sealed version %s",
  async (fields, version, message) => {
    const { a, b } = await twoMachines();
    await publish(a, NOTE, fields, version);
    await b.cycle();
    expect(b.sync.status().rejected).toMatchObject([{ message }]);
  },
);

test("an edit, conflict resolution, deletion and restore carry the resource's fields", async () => {
  const { world, a, b } = await twoMachines();
  const original = a.store.head(NOTE)!;
  a.store.put(NOTE, { "index.md": "left", pic: "picture" });
  b.store.put(NOTE, { "index.md": "right" });
  await world.settle();
  const head = a.store.head(NOTE)!;
  const copy = head.conflicts[0]!;
  const state = { label: { tags: ["one"] }, origin: { extension: "notes", color: "red" } };
  const fields = {
    ...state,
    minFormat: 1,
    ["__proto__"]: { deleted: true },
    files: head.files.map((f) => ({ ...f, description: f.path })),
    conflicts: [
      {
        ...copy,
        reason: "overlap",
        files: [{ ...copy.files[0], caption: "right" }],
        base: [{ ...copy.base[0], caption: "before" }],
      },
    ],
  };
  await publish(a, NOTE, fields);
  await b.cycle();
  b.restart();
  b.store.put(NOTE, { "index.md": "edited", pic: "picture" }, { origin: { extension: "notes" } });
  await b.cycle();
  const c = await world.add("third");
  await c.cycle();
  expect(c.store.head(NOTE)).toMatchObject({
    ...state,
    deleted: false,
    files: [{ path: "index.md" }, { description: "pic" }],
    conflicts: fields.conflicts,
  });
  expect(c.store.head(NOTE)!.files[0]).not.toHaveProperty("description");
  expect(Object.hasOwn(c.store.head(NOTE)!, "__proto__")).toBe(false);
  expect(c.store.head(NOTE)).not.toHaveProperty("minFormat");
  c.store.resolveConflict(NOTE, copy.id, "copy", null);
  await world.settle();
  expect(a.store.head(NOTE)).toMatchObject({
    ...state,
    files: [{ caption: "right" }, { description: "pic" }],
  });
  c.store.delete(NOTE);
  await world.settle();
  expect(a.store.head(NOTE)).toMatchObject({ ...state, deleted: true });
  a.store.restore(NOTE, original.id);
  await world.settle();
  expect(c.store.head(NOTE)).toMatchObject({ ...state, deleted: false });
  expect(read(c.store, `${NOTE}/index.md`)).toBe("x\n");
});

test("three devices converge when an older one edits offline between two field changes", async () => {
  const { world, a, b } = await twoMachines();
  const c = await world.add("third");
  const fields = (value: number) => ({
    priority: value,
    origin: { extension: "notes", rank: value },
    files: [{ ...a.store.head(NOTE)!.files[0], stars: value }],
  });
  await publish(a, NOTE, fields(1));
  await world.settle();
  write(b.store, `${NOTE}/index.md`, "x\n");
  write(b.store, `${NOTE}/another.md`, "local\n");
  await publish(c, NOTE, fields(2));
  await b.cycle();
  await world.settle();
  const id = b.store.head(NOTE)!.id;
  await world.settle();
  for (const m of world.machines) {
    expect(m.store.head(NOTE)).toMatchObject({
      id,
      priority: 2,
      origin: { rank: 2 },
      files: [{ path: "another.md" }, { stars: 2 }],
    });
    expect(m.sync.status()).toMatchObject({ unsent: 0, rejected: [] });
    expect(read(m.store, `${NOTE}/another.md`)).toBe("local\n");
  }
});

test("fields merge independently, including removals and ties, in either order", async () => {
  const { a } = await twoMachines();
  const head = a.store.head(NOTE)!;
  const file = head.files[0]!;
  const copy = { id: "copy01", device: "phone", files: [file], base: [file] };
  const base = {
    ...head,
    priority: 1,
    obsolete: true,
    conflicts: [copy],
    origin: { extension: "notes" },
  };
  const ours = {
    ...head,
    priority: 2,
    left: true,
    conflicts: [{ ...copy, label: 1 }],
    origin: { ...base.origin, extra: 1 },
  };
  const theirs = {
    ...base,
    priority: 3,
    right: null,
    conflicts: [{ ...copy, base: [{ ...file, tag: "a" }] }],
  };
  for (const changed of [
    { ...base, priority: 2 },
    { ...base, origin: ours.origin },
    { ...base, files: [{ ...file, label: "x" }] },
    { ...base, conflicts: ours.conflicts },
    { ...base, conflicts: theirs.conflicts },
  ]) {
    expect(sameSnapshot(base, changed)).toBe(false);
  }
  const io = { read: () => null, put: () => expect.unreachable() };
  const merge = (reverse: boolean) =>
    mergeRevisions(base, reverse ? theirs : ours, reverse ? ours : theirs, "laptop", io).snapshot;
  const merged = merge(false);
  expect(merged).toMatchObject({
    left: true,
    right: null,
    origin: { extra: 1 },
    conflicts: [{ label: 1, base: [{ tag: "a" }] }],
  });
  expect(merged).not.toHaveProperty("obsolete");
  expect([2, 3]).toContain((merged as typeof ours).priority);
  expect(sameSnapshot(merged, merge(true))).toBe(true);
});

test.each([
  [{ protocol: 0 }, "Update the Sowuu server"],
  [{ protocol: 3, minProtocol: 2 }, "Update Sowuu on this device"],
] as const)(
  "protocol %j stops connect, join and sync until the versions agree",
  async (range, message) => {
    const { world, a, b } = await twoMachines();
    const { server } = a.membership;
    let info: object = range;
    let checks = 0;
    const fetch = async (url: string, init?: RequestInit) => {
      if (url.endsWith("/v1")) {
        checks++;
        return Response.json({ service: "sowuu", ...info });
      }
      return world.fetch(url, init);
    };
    const options = { device: b.store.device, signing: createSigningKeys(), fetch };
    const invite = parseInvite(await a.sync.invite());
    await expect(createSpace(server, world.server.accessToken, "test", options)).rejects.toThrow(
      message,
    );
    await expect(joinSpace(invite, options)).rejects.toThrow(message);

    const runner = new SyncRunner(new SpaceSync(b.store, b.membership, fetch), () => {});
    onTestFinished(() => runner.stop());
    b.store.put(NOTE, { "index.md": "waiting" });
    await expect(runner.now()).rejects.toThrow(message);
    expect(runner.status()).toMatchObject({
      state: "offline",
      error: expect.stringContaining(message),
      unsent: 1,
    });
    info = { protocol: 1 };
    await vi.waitFor(() => expect(runner.status().state).toBe("idle"), { timeout: 5000 });
    const count = checks;
    await runner.now();
    expect(checks).toBe(count);
    expect(runner.status()).toMatchObject({ error: null, unsent: 0 });
    await a.cycle();
    expect(read(a.store, `${NOTE}/index.md`)).toBe("waiting");
  },
);

test("a connection lost and made again checks the server again", async () => {
  const { world, b } = await twoMachines();
  let minProtocol = 1;
  let offline = false;
  const sync = new SpaceSync(b.store, b.membership, async (url, init) => {
    if (offline) throw new Error("offline");
    if (url.endsWith("/v1")) return Response.json({ service: "sowuu", protocol: 2, minProtocol });
    if (url.endsWith("/events")) return new Response("");
    return world.fetch(url, init);
  });
  await sync.sync();
  minProtocol = 2;
  await sync.listen(() => {}, new AbortController().signal);
  await expect(sync.sync()).rejects.toThrow("Update Sowuu on this device");
  minProtocol = 1;
  await sync.sync();
  offline = true;
  await expect(sync.sync()).rejects.toThrow("offline");
  await expect(sync.sync()).rejects.toThrow("No server answers");
  offline = false;
  minProtocol = 2;
  await expect(sync.sync()).rejects.toThrow("Update Sowuu on this device");
});

test("a newer sealed attachment holds just its resource until it can be read", async () => {
  const { world, a, b } = await twoMachines();
  const get = world.storage.get.bind(world.storage);
  a.store.put(NOTE, { "index.md": "x\n", attachment: "new" });
  await a.cycle();
  world.storage.get = async (key) => {
    const sealed = await get(key);
    if (sealed) sealed[0] = 2;
    return sealed;
  };
  await b.cycle();
  expect(b.sync.status().rejected).toMatchObject([{ message: update }]);
  world.storage.get = get;
  b.restart();
  await b.cycle();
  expect(read(b.store, `${NOTE}/attachment`)).toBe("new");
});

test("restoring a version keeps today's resource fields, even if it had different ones", async () => {
  const { world, a, b } = await twoMachines();
  const file = a.store.head(NOTE)!.files[0]!;
  const old = await publish(a, NOTE, {
    label: "old",
    files: [{ ...file, rating: 1 }],
    origin: { extension: "notes", rating: 1, stale: true },
  });
  await world.settle();
  await publish(a, NOTE, {
    label: "new",
    files: [{ ...file, rating: 2 }],
    origin: { extension: "notes", rating: 2 },
  });
  await world.settle();
  a.store.restore(NOTE, old);
  await world.settle();
  expect(b.store.head(NOTE)).toMatchObject({
    label: "new",
    files: [{ rating: 2 }],
    origin: { rating: 2 },
  });
  expect(b.store.head(NOTE)!.origin).not.toHaveProperty("stale");
});

test("a new pull carries fields even when the other device won the choice of content", async () => {
  const { world, a, b } = await twoMachines();
  const origin = { extension: "mail" };
  const options = { kind: "synced", origin } as const;
  a.store.put(NOTE, { "index.md": "first" }, options);
  await world.settle();
  await publish(a, NOTE, { label: "keep", origin: { ...origin, folder: "inbox" } });
  b.store.put(NOTE, { "index.md": "second" }, options);
  await world.settle();
  for (const m of [a, b]) {
    expect(read(m.store, `${NOTE}/index.md`)).toBe("second");
    expect(m.store.head(NOTE)).toMatchObject({ label: "keep", origin: { folder: "inbox" } });
  }
});

test("a change to a file field alone syncs once, even with the old bytes cached", async () => {
  const { world, a, b } = await twoMachines();
  const file = a.store.head(NOTE)!.files[0]!;
  const tagged = { ...file, tags: ["first"] };
  const changed = a.store.put(NOTE, { "index.md": tagged });
  await world.settle();
  expect(b.store.head(NOTE)).toMatchObject({ id: changed.id, files: [tagged] });
  await publish(b, NOTE, { files: [file] });
  await world.settle();
  expect(a.store.head(NOTE)!.files).toEqual([file]);
  expect(a.store.history(NOTE)).toHaveLength(3);
});

test("a file keeps a field added elsewhere while it was renamed", async () => {
  const { world, a, b } = await twoMachines();
  a.store.put(NOTE, { "index.md": "x\n", photo: "pic" });
  await world.settle();
  const dir = b.store.dirOf(NOTE);
  renameSync(join(dir, "photo"), join(dir, "portrait"));
  const [index, photo] = a.store.head(NOTE)!.files;
  await publish(a, NOTE, { files: [index, { ...photo, label: "family" }] });
  await world.settle();
  expect(a.store.head(NOTE)!.files).toMatchObject([
    { path: "index.md" },
    { path: "portrait", label: "family" },
  ]);
});

test("a newer format costs one request per page and waits for a restart", async () => {
  const { world, a, b } = await twoMachines("x", {}, 20);
  const paths = Array.from({ length: 41 }, (_, i) => `personal/note/n${i}`);
  for (const path of paths) a.store.put(path, { "index.md": "shared" });
  await a.sync.sync();
  await b.sync.sync();
  for (const path of paths) await publish(a, path, { minFormat: 2, label: "x".repeat(2000) });

  let requests = 0;
  world.fault = (when) => {
    if (when === "before") requests++;
  };
  const measure = async () => {
    requests = 0;
    await b.sync.sync();
    return requests;
  };
  const first = await measure();
  expect(b.sync.status().rejected).toHaveLength(paths.length);
  b.restart();
  const restart = await measure();
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => {
    reader.updated = false;
    vi.useRealTimers();
  });
  vi.setSystemTime(Date.now() + 10 * 60_000);
  const later = await measure();
  expect(b.sync.status().rejected).toHaveLength(paths.length);
  reader.updated = true;
  b.restart();
  const updated = await measure();
  expect(b.sync.status().rejected).toEqual([]);
  for (const path of paths) expect(b.store.head(path)?.minFormat).toBe(2);
  expect({ first, restart, later, updated }).toEqual({
    first: 3,
    restart: 5,
    later: 1,
    updated: 5,
  });
});

test.each(["offline", "killed"])("a first sync resumes where it stopped (%s)", async (failure) => {
  const world = new World(20);
  const writer = await world.add("writer");
  const paths = Array.from({ length: 50 }, (_, i) => `personal/note/n${i}`);
  // Each newer revision takes another sequence number and replaces the original in the feed.
  const newer = new Set([0, 41, 47]);
  for (const [i, path] of paths.entries()) {
    writer.store.put(path, { "index.md": path });
    await writer.sync.sendFirst(path, null);
    if (newer.has(i)) await publish(writer, path, { minFormat: 2 });
  }

  const pages: number[] = [];
  const fetch = world.fetch;
  vi.spyOn(world, "fetch").mockImplementation(async (url, init) => {
    const response = await fetch(url, init);
    if (url.includes("/changes?")) {
      const page = (await response.clone().json()) as Changes;
      pages.push(page.commits.length);
    }
    return response;
  });
  const receiver = await world.add("receiver");
  let downloads = 0;
  let during = 0;
  world.fault = (when, url) => {
    if (when !== "before" || !url.includes("/blobs/") || ++downloads !== 45) return;
    during = receiver.sync.status().cursor;
    if (failure === "killed") receiver.kill();
    throw new Error("offline");
  };
  await expect(receiver.sync.sync()).rejects.toThrow(failure);
  world.fault = () => {};
  const killed = failure === "killed";
  if (killed) receiver.restart();
  const { cursor, rejected } = receiver.sync.status();
  expect(receiver.store.count()).toBe(44);
  expect(pages).toEqual([20, 20, 10]);

  pages.length = 0;
  await receiver.cycle();
  // A restart also asks once for the page containing the saved refusal.
  expect({ during, cursor, refused: rejected.length, pages }).toEqual({
    during: 41,
    cursor: killed ? 41 : 48,
    refused: killed ? 1 : 2,
    pages: killed ? [20, 10] : [4],
  });
  expect(receiver.sync.status().cursor).toBe(53);
  expect(receiver.sync.status().rejected).toHaveLength(newer.size);
  expect(receiver.store.notices().filter((n) => n.kind === "rejected")).toHaveLength(1);
  for (const [i, path] of paths.entries()) {
    expect(read(receiver.store, `${path}/index.md`)).toBe(newer.has(i) ? null : path);
  }
});

test("refusals keep the full list, with one notice per reason across restarts", async () => {
  const { world, a, b } = await twoMachines();
  const paths = [NOTE, "personal/note/two", "personal/note/three"];
  for (const path of paths) a.store.put(path, { "index.md": "shared" });
  await world.settle();
  await publish(a, paths[0]!, { minFormat: 2 });
  await publish(a, paths[1]!, { minFormat: 2 });
  await publish(a, paths[2]!, { files: "bad" });
  await b.cycle();
  b.restart();
  await b.cycle();
  expect(b.sync.status().rejected.map((r) => r.message)).toEqual([
    update,
    update,
    "This change is invalid.",
  ]);
  expect(b.store.notices().filter((n) => n.kind === "rejected")).toHaveLength(2);
});

test("a damaged change is retried after ten minutes alongside a newer format", async () => {
  const { world, a, b } = await twoMachines();
  const other = "personal/note/other";
  await publish(a, NOTE, { minFormat: 2 });
  const id = a.store.put(other, { "index.md": "other" }).id;
  await a.cycle();
  let damaged = true;
  const sync = new SpaceSync(b.store, b.membership, async (url, init) => {
    const response = await world.fetch(url, init);
    if (!damaged || !url.includes("/changes?")) return response;
    const changes = (await response.json()) as Changes;
    for (const commit of changes.commits) if (commit.revision === id) commit.signature = "";
    return Response.json(changes);
  });
  await sync.sync();
  expect(sync.status().rejected).toHaveLength(2);
  damaged = false;
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  vi.setSystemTime(Date.now() + 10 * 60_000);
  let pages = 0;
  world.fault = (when, url) => {
    if (when === "before" && url.includes("/changes?")) pages++;
  };
  await sync.sync();
  expect(read(b.store, `${other}/index.md`)).toBe("other");
  expect(sync.status().rejected).toMatchObject([{ message: update }]);
  expect(pages).toBeLessThanOrEqual(2);
});

test("piece boundaries and size do not distinguish the same file, even in a conflict", async () => {
  const { a } = await twoMachines();
  const head = a.store.head(NOTE)!;
  const file = head.files[0]!;
  const other = { ...file, size: file.size + 1, chunks: [sha256("x"), sha256("\n")] };
  expect(sameFiles([file], [other])).toBe(true);
  const annotated = { ...other, caption: "x" };
  expect(sameFiles([file], [annotated])).toBe(false);
  const copy = { id: "copy01", device: "other", files: [file], base: [file] };
  expect(
    sameSnapshot(
      { ...head, conflicts: [copy] },
      {
        ...head,
        conflicts: [{ ...copy, files: [other], base: [other] }],
      },
    ),
  ).toBe(true);
});

test.each([false, true])(
  "a scan keeps readable pieces through collection and upload (skipped: %s)",
  async (skipped) => {
    const { a, b } = await twoMachines("note", skipped ? { maxFileSize: 10 } : {});
    const bytes = Buffer.alloc(CHUNK + 23, 7);
    const chunks = [bytes.subarray(0, CHUNK / 2), bytes.subarray(CHUNK / 2)].map((part) =>
      a.store.blobs.put(part),
    );
    const file = { path: "photo", hash: sha256(bytes), size: bytes.length, chunks, label: "one" };
    const original = a.store.put(NOTE, { "index.md": "note", photo: file });
    await a.cycle();
    await b.cycle();
    write(b.store, `${NOTE}/photo`, bytes);
    await b.store.scan();
    expect(b.store.head(NOTE)!.id).toBe(original.id);
    b.store.collectGarbage();
    b.restart();
    expect(b.store.blobs.read(b.store.head(NOTE)!.files[1]!)?.equals(bytes)).toBe(true);
    write(b.store, `${NOTE}/index.md`, "edited");
    await b.store.scan();
    b.store.collectGarbage();
    const entry = b.store.head(NOTE)!.files[1]!;
    expect(entry).toMatchObject({ label: "one" });
    if (!skipped) expect(entry.chunks).toEqual(chunks);
    expect(b.store.blobs.read(entry)?.equals(bytes)).toBe(true);
    const next = new World();
    const first = await next.add("first");
    const membership = await joinSpace(parseInvite(await first.sync.invite()), {
      device: b.store.device,
      signing: createSigningKeys(),
      fetch: next.fetch,
    });
    b.store.enterSpace("personal", membership.space);
    await new SpaceSync(b.store, membership, next.fetch).sync();
    await first.cycle();
    expect(first.store.blobs.read(first.store.head(NOTE)!.files[1]!)?.equals(bytes)).toBe(true);
  },
);

test("a format 1 reader waits for named folders while other edits travel both ways", async () => {
  const { a, b } = await twoMachines();
  const paths = ["personal/妈妈/降压药", "personal/person/Mum", "personal/person/Roof 2019"];
  for (const path of paths) a.store.put(path, { "index.md": path });
  await a.cycle();
  a.store.put("personal/note/later", { "index.md": "after" });
  await a.cycle();
  b.store.put(NOTE, { "index.md": "old device" });
  await b.cycle();
  expect(b.sync.status().rejected.map((r) => r.message)).toEqual(paths.map(() => update));
  expect(b.store.notices().filter((n) => n.kind === "rejected")).toHaveLength(1);
  expect(read(b.store, "personal/note/later/index.md")).toBe("after");
  await a.cycle();
  expect(read(a.store, NOTE + "/index.md")).toBe("old device");
  reader.updated = true;
  onTestFinished(() => {
    reader.updated = false;
  });
  b.restart();
  await b.cycle();
  expect(b.sync.status().rejected).toEqual([]);
  for (const path of paths) {
    expect(read(b.store, path + "/index.md")).toBe(path);
    const first = b.store.head(path)!;
    b.store.delete(path);
    expect(b.store.head(path)?.minFormat).toBe(2);
    b.store.restore(path, first.id);
    expect(b.store.head(path)?.minFormat).toBe(2);
  }
});
