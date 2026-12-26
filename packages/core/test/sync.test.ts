import * as fs from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vite-plus/test";
import { createSigningKeys, recoverySecret } from "../src/sync/crypto.ts";
import { joinSpace, SpaceSync } from "../src/sync/space.ts";
import { read, write } from "./helpers.ts";
import { World } from "./sync-helpers.ts";

const TODO = "personal/todo/k3f9x2";

test("the server stores no readable name, path or text", async () => {
  const world = new World();
  const a = await world.add("laptop");
  write(
    a.store,
    `${TODO}/index.md`,
    "---\ntitle: Quarterly secrets\n---\nmerger plan\n".repeat(50),
  );
  write(a.store, `${TODO}/files/blueprint.pdf`, "drawing of the vault");
  await a.cycle();

  const files = fs.readdirSync(join(world.dir, "server"), { recursive: true, withFileTypes: true });
  const contents = files.filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name));
  expect(contents.length).toBeGreaterThan(3);
  const stored = Buffer.concat(contents.flatMap((f) => [Buffer.from(f), fs.readFileSync(f)]));
  for (const word of [
    "Quarterly",
    "merger",
    "blueprint",
    ".pdf",
    "vault",
    "todo",
    "k3f9x2",
    'laptop-device"',
  ]) {
    expect(stored.includes(word), word).toBe(false);
  }
});

test("content moved to another address by the server is refused", async () => {
  const world = new World();
  const [a, b] = [await world.add("laptop"), await world.add("desktop")];
  write(a.store, "personal/todo/one/index.md", "one\n");
  write(a.store, "personal/todo/two/index.md", "two\n");
  await a.cycle();

  const db = new DatabaseSync(join(world.dir, "server/server.db"));
  const rows = db.prepare("SELECT seq, resource, payload, signature FROM commits").all();
  const swap = db.prepare("UPDATE commits SET payload = ?, signature = ? WHERE seq = ?");
  swap.run(rows[1]!.payload!, rows[1]!.signature!, rows[0]!.seq!);
  await b.cycle();
  expect(b.sync.status().rejected).toHaveLength(1);
  expect(b.store.list()).toHaveLength(1);

  // The refusal is not final: the original content is accepted later.
  swap.run(rows[0]!.payload!, rows[0]!.signature!, rows[0]!.seq!);
  db.close();
  b.restart();
  await b.cycle();
  expect(b.sync.status().rejected).toEqual([]);
  expect(b.store.list()).toHaveLength(2);
});

test("an invitation works once, a recovery code repeatedly, a removed device not at all", async () => {
  const world = new World();
  const a = await world.add("laptop");
  write(a.store, `${TODO}/index.md`, "hello\n");
  await a.cycle();
  const secret = recoverySecret(world.recoveryCode.toLowerCase());
  const device = { id: "phone-device", name: "Phone", slug: "phone" };
  const options = { device, signing: createSigningKeys(), fetch: world.fetch };
  await joinSpace({ server: "http://server", name: "personal", secret }, options);
  await expect(
    joinSpace({ server: "http://server", name: "personal", secret: Buffer.alloc(32) }, options),
  ).rejects.toThrow("wrong, expired or already used");

  const b = await world.add("devbox");
  await b.cycle();
  expect(read(b.store, `${TODO}/index.md`)).toBe("hello\n");
  expect((await a.sync.devices()).map((d) => d.name)).toContain("Phone");
  await a.sync.revoke(b.store.device.id);
  await expect(b.sync.sync()).rejects.toThrow("no access");
});

test("offline edits of the same line keep both versions until someone merges them", async () => {
  const world = new World();
  const [a, b] = [await world.add("laptop"), await world.add("devbox")];
  write(a.store, `${TODO}/index.md`, "---\nstatus: open\n---\nplan\n");
  await a.cycle();
  await b.cycle();
  write(a.store, `${TODO}/index.md`, "---\nstatus: doing\n---\nplan from laptop\n");
  write(b.store, `${TODO}/index.md`, "---\nstatus: open\nassignee: codex\n---\nplan from devbox\n");
  await world.settle();
  for (const m of [a, b]) {
    expect(read(m.store, `${TODO}/index.md`)).toContain("plan from laptop");
    const [copy] = fs.readdirSync(join(m.store.dirOf(TODO), "conflicts"));
    expect(copy).toMatch(/^devbox-device-/);
    expect(read(m.store, `${TODO}/conflicts/${copy}/index.md`)).toContain("plan from devbox");
    expect(read(m.store, "personal/todo/LIST.md")).toContain("CONFLICT");
  }
  fs.rmSync(join(a.store.dirOf(TODO), "conflicts"), { recursive: true });
  await world.settle();
  expect(fs.existsSync(join(b.store.dirOf(TODO), "conflicts"))).toBe(false);
});

test("a deletion stays deleted, but not over an edit made elsewhere", async () => {
  const world = new World();
  const [a, b] = [await world.add("laptop"), await world.add("devbox")];
  write(a.store, `${TODO}/index.md`, "one\n");
  write(a.store, "personal/todo/other/index.md", "two\n");
  await world.settle();
  fs.rmSync(a.store.dirOf(TODO), { recursive: true });
  fs.rmSync(a.store.dirOf("personal/todo/other"), { recursive: true });
  write(b.store, "personal/todo/other/index.md", "two, still needed\n");
  await world.settle();
  for (const m of [a, b]) {
    expect(fs.existsSync(m.store.dirOf(TODO))).toBe(false);
    expect(read(m.store, "personal/todo/other/index.md")).toBe("two, still needed\n");
  }
});

test("content kept off a device is not mistaken for a deletion", async () => {
  const world = new World();
  const a = await world.add("laptop");
  const b = await world.add("devbox", { maxFileSize: 1000, exclude: ["agent-session"] });
  const video = Buffer.alloc(5000, 7);
  write(a.store, `${TODO}/index.md`, "with video\n");
  write(a.store, `${TODO}/files/video.mp4`, video);
  write(a.store, "personal/agent-session/s1/index.md", "talk\n");
  await world.settle();
  const file = join(b.store.dirOf(TODO), "files/video.mp4");
  expect(fs.existsSync(file)).toBe(false);
  expect(fs.existsSync(b.store.dirOf("personal/agent-session/s1"))).toBe(false);

  write(b.store, `${TODO}/index.md`, "edited without the video\n");
  await world.settle();
  expect(fs.readFileSync(join(a.store.dirOf(TODO), "files/video.mp4")).equals(video)).toBe(true);
  expect(read(a.store, `${TODO}/index.md`)).toBe("edited without the video\n");
  expect(a.store.list()).toHaveLength(2);

  b.store.pin(TODO);
  await b.sync.fetchContent(b.store.head(TODO)!);
  b.store.refresh(TODO);
  expect(fs.readFileSync(file).equals(video)).toBe(true);
  await world.settle();
  expect(a.store.history(TODO)).toHaveLength(2);

  b.store.applyPolicy({ exclude: ["todo"] });
  await world.settle();
  expect(fs.existsSync(b.store.dirOf(TODO))).toBe(false);
  expect(fs.existsSync(a.store.dirOf(TODO))).toBe(true);
  b.store.applyPolicy({});
  expect(read(b.store, `${TODO}/index.md`)).toBe("edited without the video\n");
});

test("a mirror restores the synced version and keeps the edit aside", async () => {
  const world = new World();
  const a = await world.add("laptop");
  const b = await world.add("ci", { mirror: true });
  write(a.store, `${TODO}/index.md`, "truth\n");
  await world.settle();
  write(b.store, `${TODO}/index.md`, "local\n");
  await world.settle();
  expect(read(b.store, `${TODO}/index.md`)).toBe("truth\n");
  expect(b.store.notices()[0]?.kind).toBe("edit-reverted");
});

test("an unfinished upload can be cleaned up without touching live content", async () => {
  const world = new World();
  const a = await world.add("laptop");
  write(a.store, `${TODO}/index.md`, "kept\n");
  await a.cycle();
  write(a.store, `${TODO}/index.md`, "orphan\n");
  world.fault = (when, url) => {
    if (when === "before" && url.endsWith("/commits")) throw new Error("offline");
  };
  await expect(a.cycle()).rejects.toThrow("offline");
  world.fault = () => {};
  expect(await world.server.collectGarbage(Date.now() + 48 * 3600_000)).toBe(1);
  await a.cycle();
  const b = await world.add("devbox");
  await b.cycle();
  expect(read(b.store, `${TODO}/index.md`)).toBe("orphan\n");
  expect(new SpaceSync(b.store, b.membership, world.fetch).status().unsent).toBe(0);
});
