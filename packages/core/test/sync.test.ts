import crypto from "node:crypto";
import * as fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { pathOf } from "../src/names.ts";
import { copyName } from "../src/store.ts";
import type { Store } from "../src/store.ts";
import { Api, SpaceApi } from "../src/sync/api.ts";
import {
  createSigningKeys,
  formatInvite,
  parseInvite,
  recoverySecret,
} from "../src/sync/crypto.ts";
import { SyncRunner } from "../src/sync/runner.ts";
import { createSpace, joinSpace, SpaceSync } from "../src/sync/space.ts";
import { read, savedEdits, write } from "./helpers.ts";
import { full, NOTE, twoMachines, World } from "./sync-helpers.ts";
import type { Machine } from "./sync-helpers.ts";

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
    expect(m.store.search("devbox")).toMatchObject([
      {
        conflicted: true,
        matches: [
          { path: `conflicts/${copy}/index.md`, conflict: true, snippet: "plan from devbox" },
        ],
      },
    ]);
  }
  expect(b.store.notices().map((n) => n.kind)).toEqual(["kept-both"]);
  fs.rmSync(join(a.store.dirOf(TODO), "conflicts"), { recursive: true });
  await world.settle();
  expect(fs.existsSync(join(b.store.dirOf(TODO), "conflicts"))).toBe(false);
  expect(b.store.search("devbox")).toEqual([]);
  expect(b.store.notices()).toEqual([]);

  // Resolving via resolveConflict also dismisses the notice, only once no conflicts remain.
  const c = await world.add("tablet");
  await c.cycle();
  write(a.store, `${TODO}/index.md`, "version a\n");
  write(b.store, `${TODO}/index.md`, "version b\n");
  write(c.store, `${TODO}/index.md`, "version c\n");
  await a.cycle();
  await b.cycle();
  await c.cycle();
  await b.cycle();
  const copies = b.store.head(TODO)!.conflicts;
  expect(copies).toHaveLength(2);
  expect(b.store.notices().some((n) => n.kind === "kept-both")).toBe(true);
  b.store.resolveConflict(TODO, copies[0]!.id, "current", "cli");
  expect(b.store.notices().some((n) => n.kind === "kept-both")).toBe(true);
  b.store.resolveConflict(TODO, copies[1]!.id, "current", "cli");
  expect(b.store.notices().filter((n) => n.kind === "kept-both")).toEqual([]);
});

test("offline additions to existing and new pages reach both devices exactly once", async () => {
  const { world, a, b } = await twoMachines("# Contents\n");
  write(a.store, `${NOTE}/finished.md`, "finished\n");
  await world.settle();
  fs.unlinkSync(a.store.dirOf(`${NOTE}/finished.md`));
  for (const [m, line] of [
    [a, "Elm"],
    [b, "Ash"],
  ] as const) {
    write(m.store, `${NOTE}/index.md`, `# Contents\n${line}\n`);
    write(m.store, `${NOTE}/new.md`, `# Mill\n\n${line}\n`);
    write(m.store, `${NOTE}/partial`, line);
    write(m.store, `${NOTE}/image`, `\0${line}\n`);
    write(m.store, `${NOTE}/header.md`, `---\ntitle: ${line}\n---\n${line}\n`);
  }
  await a.cycle();
  await world.settle();
  b.restart();
  await world.settle();
  for (const { store } of [a, b]) {
    expect(read(store, `${NOTE}/index.md`)).toBe("# Contents\nElm\nAsh\n");
    expect(read(store, `${NOTE}/new.md`)).toBe("# Mill\n\nElm\n\nAsh\n");
    expect(store.head(NOTE)?.conflicts.flatMap((c) => c.files.map((f) => f.path))).toEqual([
      "header.md",
      "image",
      "partial",
    ]);
  }
});

test("a comment in a script is no heading that an added line would fall under", async () => {
  const { world, a, b } = await twoMachines();
  const file = "personal/note/boiler/heat.sh";
  a.store.put("personal/note/boiler", { "index.md": "# Boiler\n", "heat.sh": "on\nwait\noff\n" });
  await world.settle();
  write(a.store, file, "# Twice a day\non\nwait\noff\n");
  write(b.store, file, "on\nwait\noff\nlog\n");
  await world.settle();
  for (const { store } of [a, b]) {
    expect(read(store, file)).toBe("# Twice a day\non\nwait\noff\nlog\n");
  }
});

test("two devices starting the same page after sync keep both complete entries", async () => {
  const { world, a, b } = await twoMachines();
  const page = "personal/note/log";
  const opening = "---\ntitle: Log\n---\n# Field work\n";
  write(a.store, `${page}/index.md`, opening + "Elm\n");
  write(b.store, `${page}/index.md`, opening + "Ash\n");
  await b.store.scan();
  b.restart();
  await world.settle();
  for (const { store } of [a, b]) {
    expect(read(store, `${page}/index.md`)).toBe(opening + "Elm\nAsh\n");
    expect(store.head(page)?.conflicts).toEqual([]);
    expect(store.head(page)?.minFormat).toBeUndefined();
  }
});

test("a page that was saved several times before the first sync is still a first write", async () => {
  const { world, a, b } = await twoMachines();
  const page = "personal/note/log";
  for (const m of [a, b]) {
    for (const text of ["# Log\n", `# Log\n${m.name}\n`]) {
      write(m.store, `${page}/index.md`, text);
      await m.store.scan();
    }
  }
  await world.settle();
  for (const { store } of [a, b]) {
    expect(read(store, `${page}/index.md`)).toBe("# Log\nlaptop\ndesktop\n");
    expect(store.head(page)?.conflicts).toEqual([]);
  }
  expect(b.store.notices()).toMatchObject([{ kind: "both-added", path: `${page}/index.md` }]);
});

test("a file that both devices moved and edited is no first write", async () => {
  const { world, a, b } = await twoMachines();
  const [from, to] = [`${NOTE}/Anna.md`, `${NOTE}/Anna B.md`];
  write(a.store, from, "# Anna\nPhone: 1\n");
  write(a.store, `${NOTE}/Ben.md`, "Ben\n");
  await world.settle();
  for (const m of [a, b]) {
    fs.renameSync(m.store.dirOf(`${NOTE}/Ben.md`), m.store.dirOf(`${NOTE}/Ben C.md`));
  }
  write(b.store, `${NOTE}/Ben C.md`, "Ben C\n");
  for (const m of [a, b]) fs.renameSync(m.store.dirOf(from), m.store.dirOf(to));
  write(a.store, to, "# Anna\nPhone: 1\nmail\n");
  write(b.store, to, "# Anna\nPhone: 2\n");
  await world.settle();
  const [copy] = a.store.head(NOTE)!.conflicts;
  expect(read(a.store, to)).toBe("# Anna\nPhone: 1\nmail\n");
  expect(read(a.store, `${NOTE}/conflicts/${copyName(copy!)}/Anna B.md`)).toBe(
    "# Anna\nPhone: 2\n",
  );
  expect(copy!.files.map((f) => f.path)).toEqual(["Anna B.md", "Ben C.md"]);
  expect(b.store.notices().map((n) => n.kind)).toEqual(["kept-both"]);
});

test("a file moved to a name that the other device has just used is no first write either", async () => {
  const { world, a, b } = await twoMachines();
  write(a.store, `${NOTE}/draft`, "moved\n");
  await world.settle();
  fs.renameSync(a.store.dirOf(`${NOTE}/draft`), a.store.dirOf(`${NOTE}/final`));
  write(b.store, `${NOTE}/final`, "unrelated\n");
  await world.settle();
  expect(read(b.store, `${NOTE}/final`)).toBe("moved\n");
  expect(b.store.head(NOTE)!.conflicts[0]!.files.map((f) => f.path)).toEqual(["final"]);
});

test("a device hears that its deletion was undone, even when it changed or synced more since", async () => {
  const { world, a, b } = await twoMachines();
  for (const name of ["x", "y"]) write(a.store, `${NOTE}/${name}`, "old\n");
  await world.settle();
  for (const name of ["x", "y"]) {
    fs.unlinkSync(a.store.dirOf(`${NOTE}/${name}`));
    await (name === "x" ? a.cycle() : a.store.scan());
    write(a.store, `${NOTE}/after-${name}`, "later\n");
    await a.store.scan();
    write(b.store, `${NOTE}/${name}`, "new\n");
  }
  await world.settle();
  expect(
    a.store
      .notices()
      .map((n) => `${n.kind} ${n.path}`)
      .toSorted(),
  ).toEqual([`delete-undone ${NOTE}/x`, `delete-undone ${NOTE}/y`]);
});

test("a folder with many files gives one notice", async () => {
  const { world, a, b } = await twoMachines();
  for (let n = 0; n < 9; n++) write(a.store, `${NOTE}/old/${n % 3}/${n}`, `${n}\n`);
  await world.settle();
  fs.renameSync(a.store.dirOf(`${NOTE}/old`), a.store.dirOf(`${NOTE}/new`));
  fs.rmSync(b.store.dirOf(`${NOTE}/old`), { recursive: true });
  await world.settle();
  expect(b.store.notices()).toMatchObject([{ kind: "move-delete", path: `${NOTE}/new` }]);
  expect(read(b.store, `${NOTE}/new/2/5`)).toBe("5\n");
});

test("a page begun offline joins what another device has written there meanwhile", async () => {
  const { world, a, b } = await twoMachines();
  const page = "personal/note/monday";
  write(b.store, `${page}/index.md`, "# Monday\n- desktop\n");
  await b.store.scan();
  for (const line of ["one", "two", "three"]) {
    const file = `${page}/index.md`;
    write(a.store, file, `${read(a.store, file) ?? "# Monday\n"}- ${line}\n`);
    await a.cycle();
  }
  await world.settle();
  for (const { store } of [a, b]) {
    expect(read(store, `${page}/index.md`)).toBe("# Monday\n- one\n- two\n- three\n- desktop\n");
    expect(store.head(page)?.conflicts).toEqual([]);
  }
});

test("a page that another device has had is no first write, even if nobody here heard of it", async () => {
  const { world, a, b } = await twoMachines();
  const page = "personal/note/monday";
  const file = `${page}/index.md`;
  write(b.store, file, "# Monday\nPhone: 1\n");
  world.fault = (when, url) => {
    if (when === "after" && url.endsWith("/commits")) throw new Error("cut off");
  };
  await expect(b.cycle()).rejects.toThrow("cut off");
  world.fault = () => {};
  await a.cycle();
  write(a.store, file, "# Monday\nPhone: 2\n");
  await a.cycle();
  write(b.store, file, "# Monday\nPhone: 1\nmail\n");
  await world.settle();
  expect(read(b.store, file)).toBe("# Monday\nPhone: 2\n");
  expect(b.store.head(page)?.conflicts).toHaveLength(1);
});

test("deleting an unsent page ends the first write even if its address is reused", async () => {
  const { world, a, b } = await twoMachines();
  const path = "personal/note/monday";
  b.store.put(path, { "index.md": "# Monday\nOld log\n" });
  b.store.delete(path);
  b.store.put(path, { "index.md": "# Monday\nReplacement\n" });
  a.store.put(path, { "index.md": "# Monday\nOther log\n" });
  await world.settle();
  expect(read(b.store, `${path}/index.md`)).toBe("# Monday\nOther log\n");
  expect(b.store.head(path)?.conflicts).toHaveLength(1);
});

test("uploading and starting over in an older program ends a first write", async () => {
  const { world, a, b } = await twoMachines();
  const path = "personal/note/monday";
  b.store.put(path, { "index.md": "# Monday\nPhone: 1\n" });
  // Older programs update only the resource on acceptance and reset.
  const old = vi.spyOn(b.store, "markAccepted").mockImplementation((key, id) => {
    b.store.db.run("UPDATE resources SET server = ?, inflight = NULL WHERE path = ?", id, key);
  });
  await b.cycle();
  old.mockRestore();
  await a.cycle();
  a.store.put(path, { "index.md": "# Monday\nPhone: 2\n" });
  await a.cycle();
  b.store.db.run("UPDATE resources SET server = NULL, inflight = NULL WHERE path = ?", path);
  b.store.put(path, { "index.md": "# Monday\nPhone: 1\nmail\n" });
  await world.settle();
  expect(read(b.store, `${path}/index.md`)).toBe("# Monday\nPhone: 2\n");
  expect(b.store.head(path)?.conflicts).toHaveLength(1);
});

test("a page begun after a reset in an older program needs a fresh observation", async () => {
  const { world, a, b } = await twoMachines();
  const path = "personal/note/monday";
  a.store.put(path, { "index.md": "# Monday\nPhone: 2\n" });
  await a.cycle();
  // The old client reset its cursor and stopped before it could receive the space again.
  b.store.db.run(
    "UPDATE resources SET server = NULL, inflight = NULL WHERE path LIKE 'personal/%'",
  );
  b.store.db.setKv(`sync:${b.membership.space}:position`, undefined);
  b.restart();
  b.store.put(path, { "index.md": "# Monday\nPhone: 1\n" });
  await world.settle();
  expect(read(b.store, `${path}/index.md`)).toBe("# Monday\nPhone: 2\n");
  expect(b.store.head(path)?.conflicts).toHaveLength(1);
});

test("a missing base alone cannot establish two first writes", async () => {
  const world = new World();
  const a = await world.add("oak");
  const b = await world.add("pine");
  for (const m of [a, b]) write(m.store, `${NOTE}/index.md`, m.name + "\n");
  await world.settle();
  expect(b.store.head(NOTE)?.conflicts).toHaveLength(1);
  for (const name of ["reset", "headers", "extra"]) {
    const path = `personal/note/${name}`;
    for (const m of [a, b]) {
      const header = name === "headers" ? `---\ntitle: ${m.name}\n---\n` : "";
      write(m.store, `${path}/index.md`, header + m.name + "\n");
      if (name === "extra") write(m.store, `${path}/appendix`, m.name);
    }
    await b.store.scan();
    if (name === "reset") b.store.startOver("personal", b.membership.space);
    await world.settle();
    expect(b.store.head(path)?.conflicts, name).toHaveLength(1);
  }
});

test("the notice of an undone deletion names the file whichever edit arrived first", async () => {
  const { world, a, b } = await twoMachines();
  for (const path of ["a.md", "b.md"]) write(a.store, `${NOTE}/${path}`, "old\n");
  await world.settle();
  fs.unlinkSync(a.store.dirOf(`${NOTE}/a.md`));
  write(b.store, `${NOTE}/a.md`, "new a\n");
  fs.unlinkSync(b.store.dirOf(`${NOTE}/b.md`));
  write(a.store, `${NOTE}/b.md`, "new b\n");
  await world.settle();
  expect(a.store.notices()).toMatchObject([{ kind: "delete-undone", path: `${NOTE}/a.md` }]);
  expect(b.store.notices()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: "edit-restored", path: `${NOTE}/a.md` }),
      expect.objectContaining({ kind: "delete-undone", path: `${NOTE}/b.md` }),
    ]),
  );
  for (const { store } of [a, b]) {
    expect(read(store, `${NOTE}/a.md`)).toBe("new a\n");
    expect(read(store, `${NOTE}/b.md`)).toBe("new b\n");
  }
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
  expect(b.store.notices()[0]?.kind).toBe("mirror");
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

const tomorrow = () => Date.now() + 48 * 3600_000;

test("collection rechecks each orphan after a slow delete and retries failed deletes", async () => {
  const world = new World();
  const a = await world.add("laptop");
  a.store.put(TODO, { "index.md": "one", "two.txt": "two" });
  world.fault = (when, url) => {
    if (when === "before" && url.endsWith("/commits")) throw new Error("offline");
  };
  await expect(a.cycle()).rejects.toThrow("offline");
  world.fault = () => {};
  const remove = world.storage.delete.bind(world.storage);
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  world.storage.delete = async (key) => {
    started.resolve();
    await finish.promise;
    await remove(key);
  };
  const collecting = world.server.collectGarbage(tomorrow());
  await started.promise;
  const db = new DatabaseSync(join(world.dir, "server/server.db"));
  const { id } = db.prepare("SELECT id FROM blobs WHERE size >= 0").get() as { id: string };
  db.close();
  const { space, server } = a.membership;
  const api = new SpaceApi(new Api(server, world.fetch), a.membership);
  const response = await api.commit({
    resource: "resource1",
    revision: "revision1",
    parent: null,
    blobs: [id],
    payload: "",
    signature: "",
    transient: false,
  });
  finish.resolve();
  expect(response.status).toBe("accepted");
  expect(await collecting).toBe(1);
  expect(await world.storage.get(`${space}/${id}`)).not.toBeNull();

  world.storage.delete = async () => {
    throw new Error("unavailable");
  };
  await api.upload("abandoned", Buffer.from("data"));
  await expect(world.server.collectGarbage(tomorrow())).rejects.toThrow("unavailable");
  world.storage.delete = remove;
  expect(await world.server.collectGarbage(tomorrow())).toBe(1);
  expect(await world.storage.get(`${space}/abandoned`)).toBeNull();
});

test("a slow reader can finish a replaced import and catch up after its grace period", async () => {
  const world = new World();
  const a = await world.add("laptop");
  const b = await world.add("devbox");
  const update = async (text: string) => {
    a.store.put(TODO, { "index.md": text }, { kind: "synced" });
    await a.cycle();
  };
  await update("first");
  const db = new DatabaseSync(join(world.dir, "server/server.db"));
  db.exec("UPDATE blobs SET added = 0");
  db.close();
  const slow = async (replace: () => Promise<void>) => {
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    let wait = true;
    const sync = new SpaceSync(b.store, b.membership, async (url, init) => {
      if (wait && url.includes("/blobs/")) {
        wait = false;
        started.resolve();
        await finish.promise;
      }
      return world.fetch(url, init);
    });
    const reading = sync.sync();
    await started.promise;
    await replace();
    finish.resolve();
    await reading;
  };
  await slow(async () => {
    await update("second");
    expect(await world.server.collectGarbage()).toBe(0);
  });
  expect(read(b.store, `${TODO}/index.md`)).toBe("first");
  await slow(async () => {
    await update("third");
    expect(await world.server.collectGarbage(tomorrow())).toBe(2);
  });
  expect(read(b.store, `${TODO}/index.md`)).toBe("third");
});

test("history, unsent edits and both sides of a conflict survive collection", async () => {
  const world = new World();
  const a = await world.add("laptop");
  const b = await world.add("devbox");
  const original = a.store.put(TODO, { "index.md": "original" });
  await world.settle();
  a.store.put(TODO, { "index.md": "first edit" });
  b.store.put(TODO, { "index.md": "offline edit" });
  await a.cycle();
  b.store.collectGarbage();
  await world.settle();
  for (const m of [a, b]) {
    m.store.collectGarbage();
    const copy = m.store.head(TODO)!.conflicts[0]!;
    expect(m.store.blobs.read(copy.files[0]!)?.toString()).toBe("offline edit");
    expect(m.store.blobs.read(copy.base[0]!)?.toString()).toBe("original");
  }
  expect(await world.server.collectGarbage(tomorrow())).toBe(0);
  const c = await world.add("late-device");
  await c.cycle();
  expect(c.store.head(TODO)?.conflicts).toHaveLength(1);
  a.store.restore(TODO, original.id);
  expect(read(a.store, `${TODO}/index.md`)).toBe("original");
});

test("a full disk leaves a missing upload that can be retried", async () => {
  const world = new World();
  const a = await world.add("laptop");
  const api = new SpaceApi(new Api(a.membership.server, world.fetch), a.membership);
  const error = Object.assign(new Error("disk full"), { code: "ENOSPC" });
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(world.storage, "put").mockRejectedValueOnce(error);
  try {
    await expect(api.upload("retry-me", Buffer.from("content"))).rejects.toMatchObject({
      status: 507,
    });
    expect(log).toHaveBeenCalledWith(error);
  } finally {
    log.mockRestore();
  }
  expect(await api.missing(["retry-me"])).toEqual(["retry-me"]);
  await api.upload("retry-me", Buffer.from("content"));
  expect(Buffer.from(await api.download("retry-me")).toString()).toBe("content");
});

test("the server rejects oversized chunks and keeps event streams live behind proxies", async () => {
  const world = new World();
  const a = await world.add("laptop");
  const { server, space, token } = a.membership;
  const api = new SpaceApi(new Api(server, world.fetch), a.membership);
  await expect(api.upload("oversize", Buffer.alloc(5 * 1024 * 1024 + 1))).rejects.toMatchObject({
    status: 413,
  });
  expect(await api.missing(["oversize"])).toEqual(["oversize"]);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const response = await world.fetch(`${server}/v1/spaces/${space}/events`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.headers.get("X-Accel-Buffering")).toBe("no");
    const reader = response.body!.getReader();
    const event = async () => new TextDecoder().decode((await reader.read()).value);
    expect(await event()).toContain("event: ping");
    await vi.advanceTimersByTimeAsync(25_000);
    expect(await event()).toContain("event: ping");
    await reader.cancel();
  } finally {
    vi.useRealTimers();
  }
});

test("a directory can become a file, and a file and a directory with one name are both kept", async () => {
  const { world, a, b } = await twoMachines();
  write(a.store, `${NOTE}/draft/one.md`, "one\n");
  await world.settle();
  fs.rmSync(join(a.store.dirOf(NOTE), "draft"), { recursive: true });
  write(a.store, `${NOTE}/draft`, "a file\n");
  await world.settle();
  expect(read(b.store, `${NOTE}/draft`)).toBe("a file\n");

  write(a.store, `${NOTE}/plan`, "file\n");
  write(b.store, `${NOTE}/plan/one.md`, "in a directory\n");
  await world.settle();
  const [copy] = a.store.head(NOTE)!.conflicts;
  for (const { store } of [a, b]) {
    expect(read(store, `${NOTE}/plan`)).toBe("file\n");
    const lost = `${NOTE}/conflicts/${copyName(copy!)}/plan/one.md`;
    expect(read(store, lost)).toBe("in a directory\n");
    expect(store.problems()).toEqual([]);
  }
});

test.each(["move", "edit"])("edits follow moved files and folders, %s first", async (first) => {
  const { world, a, b } = await twoMachines();
  const files = {
    "Old/17 Mill.md": "mill",
    "Old/west/Gate.md": "gate",
    "Old/scan.png": "\0image",
    "one.md": "one",
  };
  for (const [path, text] of Object.entries(files)) write(a.store, `${NOTE}/${path}`, text);
  await world.settle();
  const dir = a.store.dirOf(NOTE);
  fs.renameSync(join(dir, "Old"), join(dir, "New"));
  fs.renameSync(join(dir, "one.md"), join(dir, "One page.md"));
  write(b.store, `${NOTE}/Old/17 Mill.md`, "mill repaired");
  write(b.store, `${NOTE}/Old/west/Gate.md`, "gate open");
  write(b.store, `${NOTE}/one.md`, "new text");
  await (first === "move" ? a : b).cycle();
  await world.settle();
  for (const { store } of [a, b]) {
    expect(read(store, `${NOTE}/New/17 Mill.md`)).toBe("mill repaired");
    expect(read(store, `${NOTE}/New/west/Gate.md`)).toBe("gate open");
    expect(read(store, `${NOTE}/New/scan.png`)).toBe("\0image");
    expect(read(store, `${NOTE}/One page.md`)).toBe("new text");
    expect(read(store, `${NOTE}/one.md`)).toBeNull();
    expect(fs.existsSync(store.dirOf(`${NOTE}/Old`))).toBe(false);
    expect(store.head(NOTE)?.conflicts).toEqual([]);
    expect(store.notices()).toEqual([]);
  }
});

test("different moves, deletion and a taken destination leave the alternatives available", async () => {
  const { world, a, b } = await twoMachines();
  for (const file of ["first", "second", "third"]) write(a.store, `${NOTE}/${file}`, file + "\n");
  await world.settle();
  const move = (m: Machine, from: string, to: string) =>
    fs.renameSync(m.store.dirOf(`${NOTE}/${from}`), m.store.dirOf(`${NOTE}/${to}`));
  move(a, "first", "left");
  move(b, "first", "right");
  move(a, "second", "away");
  fs.unlinkSync(b.store.dirOf(`${NOTE}/second`));
  move(b, "third", "taken");
  write(a.store, `${NOTE}/third`, "edited\n");
  write(a.store, `${NOTE}/taken`, "unrelated\n");
  await world.settle();
  for (const { store } of [a, b]) {
    for (const name of ["left", "right"]) expect(read(store, `${NOTE}/${name}`)).toBe("first\n");
    expect(read(store, `${NOTE}/away`)).toBe("second\n");
    expect(read(store, `${NOTE}/third`)).toBe("edited\n");
    expect(read(store, `${NOTE}/taken`)).toBe("unrelated\n");
    const [copy] = store.head(NOTE)!.conflicts;
    expect(read(store, `${NOTE}/conflicts/${copyName(copy!)}/taken`)).toBe("third\n");
  }
  const paths = b.store.notices().map((n) => n.path);
  for (const file of ["left", "right", "away"]) expect(paths).toContain(`${NOTE}/${file}`);
});

test("a new file at a moved folder's old location needs a decision", async () => {
  const { world, a, b } = await twoMachines();
  write(a.store, `${NOTE}/old/book/one.md`, "page\n");
  await world.settle();
  fs.renameSync(a.store.dirOf(`${NOTE}/old`), a.store.dirOf(`${NOTE}/new`));
  write(b.store, `${NOTE}/old/two.md`, "another page\n");
  await world.settle();
  for (const { store } of [a, b]) {
    expect(read(store, `${NOTE}/old/two.md`)).toBe("another page\n");
    expect(read(store, `${NOTE}/new/book/one.md`)).toBe("page\n");
  }
  expect(b.store.notices()).toMatchObject([{ kind: "move-folder", path: `${NOTE}/old/two.md` }]);
});

test("one changed copy among duplicate files stays separate when a move is uncertain", async () => {
  const { world, a, b } = await twoMachines();
  for (const name of ["x", "y"]) write(a.store, `${NOTE}/old/${name}`, "same\n");
  await world.settle();
  fs.renameSync(a.store.dirOf(`${NOTE}/old`), a.store.dirOf(`${NOTE}/new`));
  write(b.store, `${NOTE}/old/x`, "edited\n");
  await world.settle();
  for (const { store } of [a, b]) {
    expect(read(store, `${NOTE}/old/x`)).toBe("edited\n");
    expect(read(store, `${NOTE}/new/x`)).toBe("same\n");
    expect(read(store, `${NOTE}/new/y`)).toBe("same\n");
  }
  expect(b.store.notices().some((n) => n.path === `${NOTE}/old/x`)).toBe(true);
});

test("a directory that changes only its case is renamed everywhere", async () => {
  const { world, a, b } = await twoMachines();
  write(a.store, `${NOTE}/Docs/one.md`, "one\n");
  await world.settle();
  // Something that Sowuu ignores keeps the directory from disappearing.
  write(b.store, `${NOTE}/Docs/.DS_Store`, "");
  const dir = a.store.dirOf(NOTE);
  fs.renameSync(join(dir, "Docs"), join(dir, "docs"));
  await world.settle();
  for (const { store } of [a, b]) {
    expect(store.head(NOTE)!.files.map((f) => f.path)).toEqual(["docs/one.md", "index.md"]);
    expect(fs.readdirSync(store.dirOf(NOTE))).toContain("docs");
  }
  expect(a.store.history(NOTE)).toHaveLength(3);
});

test("edits next to a missing index.md are saved", async () => {
  const { world, a, b } = await twoMachines();
  write(a.store, `${NOTE}/notes.md`, "old\n");
  await world.settle();
  const dir = b.store.dirOf(NOTE);
  fs.renameSync(join(dir, "index.md"), join(dir, "README.md"));
  write(b.store, `${NOTE}/notes.md`, "an afternoon of work\n");
  await b.store.scan();
  expect(b.store.problems()).toMatchObject([{ path: NOTE }]);
  write(a.store, `${NOTE}/index.md`, "changed\n");
  await world.settle();
  for (const { store } of [a, b]) {
    expect(read(store, `${NOTE}/notes.md`)).toBe("an afternoon of work\n");
    expect(read(store, `${NOTE}/README.md`)).toBe("x\n");
    expect(read(store, `${NOTE}/index.md`)).toBe("changed\n");
    expect(store.problems()).toEqual([]);
  }
});

test("a merge in progress stays in place, and moves aside when another device resolves it", async () => {
  const { world, a, b } = await twoMachines();
  write(a.store, `${NOTE}/index.md`, "from a\n");
  write(b.store, `${NOTE}/index.md`, "from b\n");
  await a.cycle();
  await world.settle();
  const [conflict] = b.store.head(NOTE)!.conflicts;
  const copy = `${NOTE}/conflicts/${copyName(conflict!)}/index.md`;
  write(b.store, copy, "from b, and a\n");
  write(a.store, `${NOTE}/other.md`, "unrelated\n");
  await world.settle();
  expect(read(b.store, copy)).toBe("from b, and a\n");
  expect(b.store.problems()).toMatchObject([{ path: copy }]);

  a.store.resolveConflict(NOTE, conflict!.id, "copy", null);
  await world.settle();
  expect(read(b.store, `${NOTE}/index.md`)).toBe("from b\n");
  expect(savedEdits(b.store)).toEqual({ [copy]: "from b, and a\n" });
  expect(b.store.problems()).toEqual([]);
});

test("files written where a type is left out are reported and stay", async () => {
  const { a, b } = await twoMachines("one\n", { exclude: ["note"] });
  write(b.store, `${NOTE}/index.md`, "one, continued\n");
  write(b.store, "personal/note/fresh/index.md", "new\n");
  write(a.store, `${NOTE}/index.md`, "two\n");
  await a.cycle();
  await b.cycle();
  await b.cycle();
  expect(b.store.problems().map((p) => p.path)).toEqual(["personal/note/fresh", NOTE]);
  expect(read(b.store, `${NOTE}/index.md`)).toBe("one, continued\n");
  // Once the type is back, the files count.
  b.store.applyPolicy({});
  await b.cycle();
  await a.cycle();
  expect(read(a.store, "personal/note/fresh/index.md")).toBe("new\n");
  expect(JSON.stringify(b.store.head(NOTE)!.conflicts)).toContain("index.md");
});

test("attachments that are wanted but not there hold nothing back and arrive later", async () => {
  const { world, a, b } = await twoMachines("x\n", { maxFileSize: 1000 });
  write(a.store, `${NOTE}/big.bin`, Buffer.alloc(5000, 7));
  await world.settle();
  b.store.applyPolicy({});
  b.store.put(NOTE, {
    ...Object.fromEntries(b.store.head(NOTE)!.files.map((f) => [f.path, f])),
    "index.md": "typed on b\n",
  });
  write(b.store, "personal/note/typed/index.md", "also typed\n");
  await b.store.scan();
  expect(b.store.problems()).toEqual([]);
  expect(b.store.head(NOTE)!.files).toHaveLength(2);
  await b.cycle();
  await a.cycle();
  expect(read(a.store, `${NOTE}/index.md`)).toBe("typed on b\n");
  expect(read(a.store, "personal/note/typed/index.md")).toBe("also typed\n");
  expect(fs.statSync(join(b.store.dirOf(NOTE), "big.bin")).size).toBe(5000);
});

test("what cannot be sent to a new server is reported, and the rest is sent", async () => {
  const { world, a, b } = await twoMachines("x\n", { maxFileSize: 1000 });
  write(a.store, `${NOTE}/big.bin`, Buffer.alloc(5000, 7));
  for (let i = 0; i < 9; i++) write(a.store, `personal/todo/t${i}/index.md`, `${i}\n`);
  await world.settle();
  const other = new World();
  const options = { device: b.store.device, signing: createSigningKeys(), fetch: other.fetch };
  const token = other.server.accessToken;
  const { membership } = await createSpace("http://server", token, "personal", options);
  b.store.enterSpace("personal", membership.space);
  const sync = new SpaceSync(b.store, membership, other.fetch);
  await sync.sync();
  expect(sync.status().unsent).toBe(1);
  expect(b.store.problems()).toMatchObject([{ path: NOTE }]);
  write(b.store, `${NOTE}/big.bin`, Buffer.alloc(5000, 7));
  await b.store.scan();
  await sync.sync();
  expect(sync.status().unsent).toBe(0);
  expect(b.store.problems()).toEqual([]);
});

test("damaged content on the server is reported and does not stop later changes", async () => {
  const { world, a, b } = await twoMachines();
  const blobs = () =>
    fs
      .readdirSync(join(world.dir, "server/blobs"), { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile())
      .map((f) => join(f.parentPath, f.name));
  const damage = async (path: string, file: string) => {
    const before = new Set(blobs());
    write(a.store, `${path}/${file}`, `content of ${path}/${file}\n`);
    await a.cycle();
    const [fresh] = blobs().filter((f) => !before.has(f));
    const intact = fs.readFileSync(fresh!);
    fs.writeFileSync(fresh!, Buffer.alloc(200, 1));
    return () => fs.writeFileSync(fresh!, intact);
  };
  const repairs = [await damage("personal/note/p", "index.md"), await damage(NOTE, "a.png")];
  write(a.store, "personal/note/q/index.md", "fine\n");
  await a.cycle();
  await b.cycle();
  expect(read(b.store, "personal/note/q/index.md")).toBe("fine\n");
  expect(b.store.problems().map((p) => p.path)).toEqual([NOTE, "personal/note/p"]);
  // The intact files of a resource are there, and an edit of them is sent.
  write(b.store, `${NOTE}/index.md`, "edited on b\n");
  await b.cycle();
  await a.cycle();
  expect(read(a.store, `${NOTE}/index.md`)).toBe("edited on b\n");
  expect(read(a.store, `${NOTE}/a.png`)).not.toBeNull();

  for (const repair of repairs) repair();
  b.restart();
  await b.cycle();
  expect(read(b.store, "personal/note/p/index.md")).toContain("content of");
  expect(read(b.store, `${NOTE}/a.png`)).toContain("content of");
  expect(b.sync.status().rejected).toEqual([]);
  expect(b.store.problems()).toEqual([]);
});

test("a revision that this device already replaced is refused when the server sends it again", async () => {
  for (const kind of ["authored", "synced"] as const) {
    const world = new World();
    const [a, b] = [await world.add("laptop"), await world.add("desktop")];
    a.store.put(NOTE, { "index.md": "one\n" }, { kind });
    await world.settle();
    const [old] = (
      await new SpaceApi(new Api("http://server", world.fetch), b.membership).changes({ seq: 0 })
    ).commits;
    a.store.put(NOTE, { "index.md": "two\n" }, { kind });
    await world.settle();
    b.store.collectGarbage();
    const replay = async (url: string, init?: RequestInit) =>
      url.includes("/changes?after=2&")
        ? Response.json({ commits: [{ ...old, seq: 3 }], more: false })
        : world.fetch(url, init);
    const sync = new SpaceSync(b.store, b.membership, replay);
    await sync.sync();
    expect(read(b.store, `${NOTE}/index.md`), kind).toBe("two\n");
    expect(sync.status().rejected).toHaveLength(1);
  }
});

test("removing a device ends its connection and its invitations", async () => {
  const world = new World();
  const [a, b] = [await world.add("laptop"), await world.add("stolen")];
  const invite = parseInvite(await b.sync.invite());
  const kept = parseInvite(await a.sync.invite());
  const listening = b.sync.listen(() => {}, new AbortController().signal);
  await new Promise((resolve) => setTimeout(resolve, 50));
  await a.sync.revoke(b.store.device.id);
  await listening;
  const options = { device: b.store.device, signing: createSigningKeys(), fetch: world.fetch };
  await expect(joinSpace(invite, options)).rejects.toThrow("already used");
  await expect(joinSpace(kept, options)).resolves.toBeDefined();
});

test("an action that lost to another device is taken back without edits made meanwhile", async () => {
  const { world, a, b } = await twoMachines("---\nstatus: open\n---\ntext\n");
  const claim = (name: string) => ({ "index.md": `---\nstatus: ${name}\n---\ntext\n` });
  a.store.put(NOTE, claim("a"), { actor: "a" });
  await a.sync.sync();
  const { id } = b.store.put(NOTE, claim("b"), { actor: "b" });
  world.fault = (when, url) => {
    if (when === "before" && url.endsWith("/commits")) {
      write(b.store, `${NOTE}/notes.md`, "typed during the request\n");
    }
  };
  expect(await b.sync.sendFirst(NOTE, id)).toBe(false);
  world.fault = () => {};
  expect(b.store.read(NOTE)?.meta.status).toBe("open");
  await world.settle();
  expect(read(a.store, `${NOTE}/notes.md`)).toBe("typed during the request\n");
  expect(a.store.read(NOTE)?.meta.status).toBe("a");
});

test("a space has a name that works as a directory", () => {
  const invite = { server: "https://example.com", secret: Buffer.alloc(32) };
  expect(parseInvite(formatInvite({ ...invite, name: "work" })).name).toBe("work");
  for (const name of ["..", ".", "", "a/b", "A", "conflicts"]) {
    expect(() => parseInvite(formatInvite({ ...invite, name })), name).toThrow("invitation");
  }
});

/** All current files, to be stored again. */
const entriesOf = (store: Store) =>
  Object.fromEntries(store.head(NOTE)!.files.map((f) => [f.path, f]));
test("leaving out a type deletes nothing elsewhere, even when it stops half way", async () => {
  const { a, b, world } = await twoMachines();
  write(a.store, `${NOTE}/a.txt`, "a\n");
  write(a.store, `${NOTE}/z/b.txt`, "b\n");
  await world.settle();
  const run = b.store.db.run.bind(b.store.db);
  // The files are gone from this disk, but nothing says so yet.
  b.store.db.run = (sql, ...params) => (sql.includes("SET disk") ? b.kill() : run(sql, ...params));
  b.store.applyPolicy({ exclude: ["note"] });
  expect(fs.existsSync(b.store.dirOf(NOTE))).toBe(false);
  b.restart();
  b.store.policy = {};
  await world.settle();
  for (const m of [a, b]) expect(read(m.store, `${NOTE}/z/b.txt`)).toBe("b\n");

  // The disk is not there when the choice changes.
  fs.renameSync(b.store.root, `${b.store.root}-away`);
  b.store.applyPolicy({ exclude: ["note"] });
  fs.renameSync(`${b.store.root}-away`, b.store.root);
  await world.settle();
  expect(fs.existsSync(b.store.dirOf(NOTE))).toBe(false);
  expect(read(a.store, `${NOTE}/z/b.txt`)).toBe("b\n");
});

test("putting back missing files deletes nothing elsewhere when the disk is full", async () => {
  const { a, b, world } = await twoMachines();
  for (let i = 0; i < 30; i++) write(a.store, `personal/note/n${i}/index.md`, `# ${i}\n`);
  await world.settle();
  fs.rmSync(join(b.store.root, "personal"), { recursive: true });
  await b.store.scan();
  const { blobs } = b.store;
  const original = blobs.exportFile.bind(blobs);
  let left = 25;
  blobs.exportFile = (entry, temp) => {
    if (left-- <= 0) throw full();
    original(entry, temp);
  };
  b.store.restoreMissing();
  await world.settle();
  expect(a.store.list()).toHaveLength(31);
  blobs.exportFile = original;
  await world.settle();
  expect(b.store.problems()).toEqual([]);
  expect(fs.readdirSync(join(b.store.root, "personal/note"))).toHaveLength(32);
});

test("index.md is on every disk, however large it is", async () => {
  const { a, b, world } = await twoMachines("x\n", { maxFileSize: 1000 });
  const text = "long ".repeat(1000);
  write(a.store, `${NOTE}/index.md`, text);
  await world.settle();
  for (const m of [a, b]) expect(read(m.store, `${NOTE}/index.md`)).toBe(text);
});

for (const interrupted of [false, true]) {
  test(`deleting a conflict directory settles only the files shown${interrupted ? " during an interrupted write" : ""}`, async () => {
    const { a, b, world } = await twoMachines();
    a.store.put(NOTE, { "index.md": "one", draft: "first" });
    b.store.put(NOTE, { "index.md": "two", draft: "a longer draft" });
    await world.settle();
    const c = await world.add("phone", { maxFileSize: 10 });
    await c.cycle();
    const copy = c.store.head(NOTE)!.conflicts[0]!;
    const dir = `${NOTE}/conflicts/${copyName(copy)}`;
    expect(read(c.store, `${dir}/index.md`)).toBe("two");
    expect(read(c.store, `${dir}/draft`)).toBeNull();

    const { blobs } = c.store;
    const save = blobs.exportFile.bind(blobs);
    if (interrupted)
      blobs.exportFile = () => {
        throw full();
      };
    write(a.store, `${NOTE}/other`, "edited");
    await a.cycle();
    if (interrupted) await c.cycle();
    write(c.store, `${NOTE}/index.md`, "one and two");
    fs.rmSync(c.store.dirOf(dir), { recursive: true });
    await c.cycle();
    blobs.exportFile = save;
    c.restart();
    await world.settle();
    for (const { store } of world.machines) {
      expect(store.head(NOTE)!.conflicts.map((c) => c.files.map((f) => f.path))).toEqual([
        ["draft"],
      ]);
      expect(read(store, `${NOTE}/index.md`)).toBe("one and two");
    }
    expect(read(a.store, `${dir}/draft`)).toBe("a longer draft");
    c.store.pin(NOTE);
    await world.settle();
    expect(read(c.store, `${dir}/draft`)).toBe("a longer draft");
    c.store.resolveConflict(NOTE, copy.id, "copy", null);
    await world.settle();
    for (const { store } of world.machines) {
      expect(store.head(NOTE)!.conflicts).toEqual([]);
      expect(read(store, `${NOTE}/draft`)).toBe("a longer draft");
    }
  });
}

for (const via of ["disk", "API"]) {
  test(`deleting a resource via the ${via} keeps the complete conflict copy in history`, async () => {
    const { a, b, world } = await twoMachines("original", { maxFileSize: 100 });
    const draft = "x".repeat(101);
    a.store.put(NOTE, { "index.md": "one", draft });
    b.store.put(NOTE, { "index.md": "two", draft: "short" });
    await b.cycle();
    await world.settle();
    const last = a.store.head(NOTE)!;
    const dir = `${NOTE}/conflicts/${copyName(last.conflicts[0]!)}`;
    expect(read(b.store, `${dir}/index.md`)).toBe("one");
    expect(read(b.store, `${dir}/draft`)).toBeNull();
    expect(read(a.store, `${dir}/draft`)).toBe(draft);

    if (via === "disk") fs.rmSync(b.store.dirOf(NOTE), { recursive: true });
    else b.store.delete(NOTE);
    await world.settle();
    for (const { store } of [a, b]) {
      expect(store.read(NOTE)).toBeNull();
      expect(fs.existsSync(store.dirOf(NOTE))).toBe(false);
      expect(store.history(NOTE)[1]).toEqual(last);
    }
    const copy = a.store.history(NOTE)[1]!.conflicts[0]!;
    const contents = copy.files.map((f) => [f.path, a.store.blobs.read(f)?.toString()]);
    expect(Object.fromEntries(contents)).toEqual({ "index.md": "one", draft });
  });
}

test("a conflict copy whose content is late is reported, arrives, and cannot be chosen before", async () => {
  const { a, b, world } = await twoMachines();
  write(a.store, `${NOTE}/index.md`, "from a\n");
  await a.cycle();
  write(b.store, `${NOTE}/index.md`, "from b\n");
  await b.cycle();
  const get = world.storage.get.bind(world.storage);
  world.storage.get = async () => null;
  await a.cycle();
  expect(a.store.problems().map((p) => p.path)).toEqual([NOTE]);
  const { id } = a.store.head(NOTE)!.conflicts[0]!;
  expect(() => a.store.resolveConflict(NOTE, id, "copy", null)).toThrow("not on this device");
  expect(() => a.store.resolveConflict(NOTE, id, "current", null)).toThrow("not on this device");
  world.storage.get = get;
  a.restart();
  await world.settle();
  expect(a.store.problems()).toEqual([]);
  a.store.resolveConflict(NOTE, id, "copy", null);
  await world.settle();
  expect(read(b.store, `${NOTE}/index.md`)).toBe("from b\n");
});

test("resources inside each other in the store of an earlier version all survive", async () => {
  const { a, b, world } = await twoMachines();
  const work = "personal/note/work";
  write(b.store, `${work}/a/index.md`, "a\n");
  await b.store.scan();
  // Earlier versions took in a resource above others, with their files as its own.
  b.store.db.run("UPDATE resources SET disk = NULL WHERE path = ?", `${work}/a`);
  write(b.store, `${work}/index.md`, "all\n");
  await b.store.scan();
  b.store.db.run("UPDATE resources SET disk = head WHERE path = ?", `${work}/a`);
  expect(b.store.head(work)?.files).toHaveLength(2);
  b.restart();
  // The other device has only the outer one on its disk.
  a.store.applyPolicy({ exclude: ["note/work/a"] });
  await world.settle();
  b.store.restoreMissing();

  write(a.store, `${work}/index.md`, "all, and more\n");
  write(a.store, `${work}/a/index.md`, "a, changed there\n");
  write(a.store, `${work}/a/new.txt`, "new\n");
  write(b.store, `${work}/a/index.md`, "a, changed here\n");
  expect(b.store.scanFiles([`${work}/a/index.md`])).toBe(true);
  await world.settle();
  expect(b.store.read(`${work}/a`)?.body).toBe("a, changed here\n");
  expect(read(b.store, `${work}/index.md`)).toBe("all, and more\n");
  expect(b.store.problems().map((p) => p.path)).toEqual([`${work}/a/new.txt`]);
  expect(read(a.store, `${work}/a/index.md`)).toBe("a, changed there\n");
  expect(read(a.store, `${work}/a/new.txt`)).toBe("new\n");

  a.store.delete(`${work}/a`);
  await world.settle();
  for (const m of [a, b]) {
    expect(read(m.store, `${work}/a/index.md`)).toBe("a, changed there\n");
    expect(m.store.problems()).toEqual([]);
  }
});

test("changes that arrive while the disk is unplugged resolve no conflict", async () => {
  const { a, b, world } = await twoMachines();
  write(a.store, `${NOTE}/index.md`, "from a\n");
  write(b.store, `${NOTE}/index.md`, "from b\n");
  await world.settle();
  fs.renameSync(b.store.root, `${b.store.root}-away`);
  for (const text of ["1", "2"]) {
    write(a.store, `${NOTE}/other.md`, text);
    await a.cycle();
    await b.cycle();
  }
  fs.renameSync(`${b.store.root}-away`, b.store.root);
  await world.settle();
  expect(a.store.head(NOTE)!.conflicts).toHaveLength(1);
  expect(b.store.notices().map((n) => n.kind)).not.toContain("delete-undone");
});

test("edits made while a write has to wait are merged once, and in their order", async () => {
  const { a, b, world } = await twoMachines("text\n");
  for (const name of ["a.txt", "b.txt", "c.txt"]) write(a.store, `${NOTE}/${name}`, "1\n");
  await world.settle();
  const { blobs } = b.store;
  const original = blobs.exportFile.bind(blobs);
  blobs.exportFile = () => {
    throw full();
  };
  write(a.store, `${NOTE}/a.txt`, "2\n");
  await a.cycle();
  await b.cycle();
  for (const text of ["draft\n", "draft, final version\n"]) {
    write(b.store, `${NOTE}/index.md`, text);
    await b.cycle();
  }
  fs.rmSync(join(b.store.dirOf(NOTE), "c.txt"));
  write(a.store, `${NOTE}/b.txt`, "from a\n");
  await a.cycle();
  write(b.store, `${NOTE}/b.txt`, "from b\n");
  for (let i = 0; i < 4; i++) await b.cycle();
  blobs.exportFile = original;
  await world.settle();
  for (const m of [a, b]) {
    expect(read(m.store, `${NOTE}/index.md`)).toBe("draft, final version\n");
    expect(read(m.store, `${NOTE}/a.txt`)).toBe("2\n");
    expect(read(m.store, `${NOTE}/c.txt`)).toBeNull();
    expect(m.store.head(NOTE)!.conflicts).toHaveLength(1);
  }
});

test("an object that the server cannot read does not stop later changes", async () => {
  const { a, b, world } = await twoMachines();
  const { storage } = world;
  const put = storage.put.bind(storage);
  const get = storage.get.bind(storage);
  const unreadable = new Set<string>();
  storage.put = (key, content) => (unreadable.add(key), put(key, content));
  write(a.store, `${NOTE}/pic.png`, "pic\n");
  await a.cycle();
  storage.put = put;
  storage.get = async (key) => {
    if (unreadable.has(key)) throw Object.assign(new Error("i/o error"), { code: "EIO" });
    return get(key);
  };
  write(a.store, "personal/note/later/index.md", "fine\n");
  await a.cycle();
  await b.cycle();
  expect(read(b.store, "personal/note/later/index.md")).toBe("fine\n");
  expect(b.store.problems().map((p) => p.path)).toEqual([NOTE]);
});

test("nothing with the name of an attachment that is not here replaces it", async () => {
  const { a, b, world } = await twoMachines("x\n", { maxFileSize: 10 });
  write(a.store, `${NOTE}/plan.txt`, "a long plan\n");
  write(a.store, `${NOTE}/draft`, "a long draft\n");
  await world.settle();
  expect(read(b.store, `${NOTE}/plan.txt`)).toBeNull();
  write(b.store, `${NOTE}/plan.txt`, "short\n");
  write(b.store, `${NOTE}/draft/one.md`, "one\n");
  await world.settle();
  const [copy] = a.store.head(NOTE)!.conflicts;
  const dir = `${NOTE}/conflicts/${copyName(copy!)}`;
  expect(read(a.store, `${NOTE}/plan.txt`)).toBe("a long plan\n");
  expect(read(a.store, `${NOTE}/draft`)).toBe("a long draft\n");
  expect(read(a.store, `${dir}/plan.txt`)).toBe("short\n");
  expect(read(a.store, `${dir}/draft/one.md`)).toBe("one\n");

  // The same while an earlier version of Sowuu left a write unfinished.
  a.store.resolveConflict(NOTE, copy!.id, "current", null);
  await world.settle();
  const older = b.store.row(NOTE)!.disk;
  a.store.put(NOTE, { ...entriesOf(a.store), "index.md": "x2\n" });
  await world.settle();
  b.store.db.run("UPDATE resources SET disk = ?, writing = head", older);
  b.store.db.setKv("recordsShown", undefined);
  b.restart();
  write(b.store, `${NOTE}/plan.txt`, "short\n");
  await world.settle();
  expect(read(a.store, `${NOTE}/plan.txt`)).toBe("a long plan\n");
  expect(a.store.head(NOTE)!.conflicts).toHaveLength(1);
});

test("what a waiting write already put on the disk is not taken for an edit", async () => {
  const { a, b, world } = await twoMachines();
  write(a.store, `${NOTE}/a.txt`, "1\n");
  await world.settle();
  const { blobs } = b.store;
  const original = blobs.exportFile.bind(blobs);
  blobs.exportFile = (entry, temp) => {
    if (entry.path === "index.md") throw full();
    original(entry, temp);
  };
  write(a.store, `${NOTE}/a.txt`, "2\n");
  write(a.store, `${NOTE}/new.txt`, "new\n");
  write(a.store, `${NOTE}/index.md`, "from a\n");
  await a.cycle();
  await b.cycle();
  expect(read(b.store, `${NOTE}/new.txt`)).toBe("new\n");
  // Taken back there, before this disk can show it.
  write(a.store, `${NOTE}/a.txt`, "1\n");
  fs.rmSync(join(a.store.dirOf(NOTE), "new.txt"));
  await a.cycle();
  fs.renameSync(b.store.root, `${b.store.root}-away`);
  await b.cycle();
  fs.renameSync(`${b.store.root}-away`, b.store.root);
  write(b.store, `${NOTE}/other.txt`, "from b\n");
  await b.cycle();
  blobs.exportFile = original;
  await world.settle();
  for (const m of [a, b]) {
    expect(read(m.store, `${NOTE}/a.txt`)).toBe("1\n");
    expect(read(m.store, `${NOTE}/new.txt`)).toBeNull();
    expect(read(m.store, `${NOTE}/other.txt`)).toBe("from b\n");
    expect(m.store.head(NOTE)!.conflicts).toEqual([]);
  }
});

test("an edit counts even when it equals a version that this disk never showed", async () => {
  const text = (status: string) => `---\nstatus: ${status}\n---\nx\n`;
  const { a, b, world } = await twoMachines(text("todo"));
  fs.renameSync(b.store.root, `${b.store.root}-away`);
  for (const status of ["done", "blocked"]) {
    write(a.store, `${NOTE}/index.md`, text(status));
    await a.cycle();
    await b.cycle();
  }
  fs.renameSync(`${b.store.root}-away`, b.store.root);
  write(b.store, `${NOTE}/index.md`, text("done"));
  await world.settle();
  for (const m of [a, b]) expect(m.store.read(NOTE)?.meta.status).toBe("done");
});

test("a deletion here is not undone silently", async () => {
  const { a, b, world } = await twoMachines();
  for (let i = 0; i < 30; i++) write(a.store, `personal/note/m${i}/index.md`, `# ${i}\n`);
  await world.settle();
  fs.rmSync(b.store.dirOf(NOTE), { recursive: true });
  write(a.store, `${NOTE}/index.md`, "changed\n");
  await a.cycle();
  // The change arrives before anyone looks at the disk.
  await b.sync.sync();
  expect(read(b.store, `${NOTE}/index.md`)).toBe("changed\n");
  expect(b.store.notices().map((n) => n.kind)).toEqual(["delete-undone"]);

  fs.rmSync(join(b.store.root, "personal"), { recursive: true });
  await b.store.scan();
  expect(b.store.paused()?.reason).toBe("many-deletions");
  b.store.applyPolicy({ maxFileSize: 1_000_000 });
  await b.store.scan({ confirmDeletions: true });
  expect(b.store.list()).toEqual([]);
});

test.runIf(process.platform !== "win32")(
  "a conflict copy that cannot be read while a write waits is not resolved",
  async () => {
    const { a, b, world } = await twoMachines();
    write(a.store, `${NOTE}/index.md`, "from a\n");
    write(b.store, `${NOTE}/index.md`, "from b\n");
    await world.settle();
    const [copy] = b.store.head(NOTE)!.conflicts;
    const file = join(b.store.dirOf(NOTE), "conflicts", copyName(copy!), "index.md");
    const { blobs } = b.store;
    const original = blobs.exportFile.bind(blobs);
    blobs.exportFile = () => {
      throw full();
    };
    write(a.store, `${NOTE}/other.txt`, "other\n");
    await a.cycle();
    await b.cycle();
    fs.chmodSync(file, 0);
    await b.cycle();
    fs.chmodSync(file, 0o600);
    blobs.exportFile = original;
    await world.settle();
    for (const m of [a, b]) expect(m.store.head(NOTE)!.conflicts).toEqual([copy]);
    expect(savedEdits(b.store)).toEqual({});
  },
);

test("a type that is left out during a first write leaves nothing behind", async () => {
  const { a, b, world } = await twoMachines();
  const path = "personal/note/second";
  const { blobs } = b.store;
  const original = blobs.exportFile.bind(blobs);
  blobs.exportFile = (entry, temp) => {
    if (entry.path === "index.md") throw full();
    original(entry, temp);
  };
  write(a.store, `${path}/index.md`, "new\n");
  write(a.store, `${path}/a.txt`, "a\n");
  await a.cycle();
  await b.cycle();
  expect(read(b.store, `${path}/a.txt`)).toBe("a\n");
  b.store.applyPolicy({ exclude: ["note"] });
  expect(fs.existsSync(b.store.dirOf(path))).toBe(false);
  blobs.exportFile = original;
  fs.rmSync(join(a.store.dirOf(path), "a.txt"));
  await world.settle();
  b.store.applyPolicy({});
  await world.settle();
  for (const m of [a, b]) expect(read(m.store, `${path}/a.txt`)).toBeNull();
});

test("news that arrives while a sync is ending is not put off until the next check", async () => {
  let syncs = 0;
  const space = {
    membership: { name: "personal", server: "" },
    status: () => ({}),
    sync: async () => {
      // The server announces another change after this sync has already asked for changes.
      if (++syncs === 1) runner.kick(20);
    },
  } as unknown as SpaceSync;
  const runner = new SyncRunner(space, () => {});
  onTestFinished(() => runner.stop());
  await runner.now();
  await vi.waitFor(() => expect(syncs).toBe(2), { timeout: 2000 });
});

test("changes that never pause are sent anyway, and a short series only once", async () => {
  let syncs = 0;
  const space = {
    membership: { name: "personal", server: "" },
    status: () => ({}),
    sync: async () => {
      syncs++;
    },
  } as unknown as SpaceSync;
  const runner = new SyncRunner(space, () => {});
  onTestFinished(() => runner.stop());
  const write = async (ms: number) => {
    const end = performance.now() + ms;
    while (performance.now() < end) {
      runner.kick();
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  await write(1000);
  expect(syncs).toBe(0);
  await vi.waitFor(() => expect(syncs).toBe(1), { timeout: 2000 });
  await write(7000);
  expect(syncs).toBe(3);
});

test("a device hears of news again soon after interruptions, however many there were", async () => {
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
  let isOnline = true;
  let drop = () => {};
  let isListening = false;
  const space = {
    membership: { name: "personal", server: "" },
    status: () => ({}),
    sync: async () => {
      if (!isOnline) throw new Error("offline");
    },
    listen: async () => {
      if (!isOnline) throw new Error("offline");
      isListening = true;
      await new Promise<void>((resolve) => (drop = resolve));
      isListening = false;
    },
  } as unknown as SpaceSync;
  const runner = new SyncRunner(space, () => {});
  runner.start();
  for (let i = 0; i < 6; i++) {
    await vi.advanceTimersByTimeAsync(10_000);
    expect(isListening).toBe(true);
    drop();
    await vi.advanceTimersByTimeAsync(2000);
    expect(isListening, `after interruption ${i + 1}`).toBe(true);
  }

  isOnline = false;
  drop();
  await expect(runner.now()).rejects.toThrow("offline");
  await vi.advanceTimersByTimeAsync(20 * 60_000);
  isOnline = true;
  await runner.now();
  await vi.advanceTimersByTimeAsync(0);
  expect(isListening).toBe(true);
  // Even when no sync failed during a brief outage, a later successful sync wakes a backed-off listener.
  isOnline = false;
  drop();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(isListening).toBe(false);
  isOnline = true;
  await runner.now();
  await vi.advanceTimersByTimeAsync(0);
  expect(isListening).toBe(true);
  drop();
  void runner.stop();
});

test("a server that closes /events at once does not trigger a tight loop", async () => {
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
  let events = 0;
  const api = new SpaceApi(
    new Api("https://sync.example", async (url) => {
      if (url.endsWith("/v1"))
        return Response.json({ service: "sowuu", protocol: 2, minProtocol: 1 });
      if (url.includes("/events")) {
        events++;
        return new Response(new ReadableStream({ start: (c) => c.close() }), { status: 200 });
      }
      return Response.json({ changes: [], seq: 0 });
    }),
    { space: "s", token: "t" },
  );
  const space = {
    membership: { name: "personal", server: "https://sync.example" },
    status: () => ({}),
    sync: async () => {},
    listen: (onChange: () => void, signal: AbortSignal) => api.listen(onChange, signal),
  } as unknown as SpaceSync;
  const runner = new SyncRunner(space, () => {});
  onTestFinished(() => runner.stop());
  runner.start();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(events).toBeLessThanOrEqual(6);
});

test("a broken event connection reports offline without waiting for the next poll", async () => {
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
  let isOnline = true;
  let drop = () => {};
  const space = {
    membership: { name: "personal", server: "https://sync.example" },
    status: () => ({ cursor: 0, unsent: 0, rejected: [] }),
    sync: async () => {
      if (!isOnline) throw new Error("No server answers at this address");
    },
    listen: async () => {
      if (!isOnline) throw new Error("No server answers at this address");
      await new Promise<void>((resolve) => (drop = resolve));
    },
  } as unknown as SpaceSync;
  const runner = new SyncRunner(space, () => {});
  onTestFinished(() => runner.stop());
  runner.start();
  await vi.advanceTimersByTimeAsync(100);
  expect(runner.status().state).toBe("idle");

  isOnline = false;
  drop();
  await vi.advanceTimersByTimeAsync(3000);
  expect(runner.status()).toMatchObject({
    state: "offline",
    error: "No server answers at this address",
  });
});

test("of two pulls of the same content the newer one stays, whichever device connects last", async () => {
  const { world, a, b } = await twoMachines();
  const path = "personal/mail/one";
  const pull = async (m: Machine, text: string, kind: "synced" | "derived" = "synced") => {
    m.store.put(path, { "index.md": text }, { kind, origin: { extension: "mail" } });
    await new Promise((resolve) => setTimeout(resolve, 5));
  };
  const both = (text: string | null) => {
    for (const m of [a, b]) {
      expect(read(m.store, `${path}/index.md`)).toBe(text);
      expect(m.store.conflicted()).toEqual([]);
    }
  };
  for (const kind of ["synced", "derived"] as const) {
    await pull(a, `from the ${kind} past\n`, kind);
    await pull(b, `${kind} today\n`, kind);
    await b.cycle();
    // The laptop was away and only now sends what it pulled first.
    await a.cycle();
    await world.settle();
    both(`${kind} today\n`);

    await pull(b, `${kind} early\n`, kind);
    await pull(a, `${kind} late\n`, kind);
    await b.cycle();
    await a.cycle();
    await world.settle();
    both(`${kind} late\n`);
  }

  // What the user deleted stays deleted, whichever device hears of it first.
  await pull(a, "again\n");
  await world.settle();
  a.store.delete(path);
  await pull(b, "newer upstream\n");
  await b.cycle();
  await a.cycle();
  await world.settle();
  both(null);
  expect(a.store.notices()).toEqual([]);
});

test("a new server's access token cannot be mistaken for an option", () => {
  const random = vi
    .spyOn(crypto, "randomBytes")
    .mockImplementationOnce(() => Buffer.alloc(24, 249));
  syncBuiltinESMExports();
  try {
    const { server } = new World();
    expect(server.accessToken).toMatch(/^[a-zA-Z0-9_][a-zA-Z0-9_-]{31}$/);
  } finally {
    random.mockRestore();
    syncBuiltinESMExports();
  }
});

test("only downloaded text is searchable, including after fetching and excluding a type", async () => {
  const { a, b, world } = await twoMachines("departure", { maxFileSize: 50 });
  write(a.store, `${NOTE}/when.ics`, "SUMMARY:Sandwich");
  write(a.store, `${NOTE}/mail`, "Subject: CC418\n" + "a".repeat(100));
  await world.settle();
  expect(b.store.search("sandwich")).toMatchObject([{ matches: [{ path: "when.ics" }] }]);
  expect(b.store.search("CC418")).toEqual([]);
  expect(b.store.unsearched({})).toMatchObject([{ path: "mail", reason: "missing" }]);
  b.store.pin(NOTE);
  await b.sync.fetchContent(b.store.head(NOTE)!);
  b.store.refresh(NOTE);
  expect(b.store.unsearched({})).toEqual([]);
  expect(b.store.search("CC418")).toHaveLength(1);
  b.store.applyPolicy({ exclude: ["note"] });
  expect(read(b.store, `${NOTE}/mail`)).toBeNull();
  expect(b.store.search("CC418")).toHaveLength(1);
  write(a.store, `${NOTE}/mail`, "Subject: Changed");
  await world.settle();
  expect(b.store.search("CC418")).toEqual([]);
  expect(b.store.search("departure")).toHaveLength(1);
  expect(b.store.search("Changed")).toEqual([]);
  b.store.applyPolicy({});
  await world.settle();
  expect(b.store.search("Changed")).toHaveLength(1);
});

test.each([
  "rename mine",
  "rename mine to theirs",
  "delete mine",
  "delete theirs",
  "delete mine in the app",
])("two folders that differ only by case: %s", async (way) => {
  const world = new World();
  const [a, b] = [await world.add("laptop"), await world.add("desktop")];
  write(a.store, "personal/Family/Mum/index.md", "A");
  write(b.store, "personal/Family/mum/index.md", "B");
  await world.settle();
  const [theirs, mine] = ["personal/Family/Mum", "personal/Family/mum"];
  for (const [m, other] of [
    [a, mine],
    [b, theirs],
  ] as const) {
    expect(m.store.problems()).toEqual([
      { path: other, message: expect.stringContaining("Rename that folder") },
    ]);
  }
  const at = (path: string) => join(b.store.root, path);
  const isSame = fs.existsSync(at(theirs));
  if (way === "rename mine") fs.renameSync(at(mine), at("personal/Family/Mother"));
  if (way === "rename mine to theirs") fs.renameSync(at(mine), at(theirs));
  if (way === "delete mine") fs.rmSync(at(mine), { recursive: true });
  if (way === "delete theirs") {
    // The program stops when the deletion is stored, and before it looked at the disk.
    const { db } = b.store;
    const run = db.run.bind(db);
    db.run = (sql, ...params) =>
      /SET disk = .*writing = NULL/.test(sql) ? b.kill() : run(sql, ...params);
    b.store.delete(theirs);
    expect(db.sql.isOpen).toBe(false);
  }
  if (way === "delete mine in the app") b.store.delete(mine);
  b.restart();
  await world.settle();

  const bodies = (m: Machine) =>
    Object.fromEntries(m.store.addresses({}).map((uri) => [pathOf(uri), m.store.read(uri)?.body]));
  const copies = (m: Machine) =>
    (m.store.head(theirs)?.conflicts ?? []).map((c) => String(m.store.blobs.read(c.files[0]!)));
  for (const m of [a, b]) {
    if (way === "rename mine")
      expect(bodies(m)).toEqual({ [theirs]: "A", "personal/Family/Mother": "B" });
    else if (way === "delete theirs") expect(bodies(m)).toEqual({ [mine]: "B" });
    else if (way !== "rename mine to theirs") expect(bodies(m)).toEqual({ [theirs]: "A" });
    // Where both names lead to one directory, only its looks changed. Elsewhere the two are merged.
    else if (isSame) expect(bodies(m)).toEqual({ [theirs]: "A", [mine]: "B" });
    else expect([bodies(m), copies(m)]).toEqual([{ [theirs]: "A" }, ["B"]]);
    if (way !== "rename mine to theirs" || !isSame) expect(m.store.problems()).toEqual([]);
    for (const [path, body] of Object.entries(bodies(m))) {
      if (way !== "rename mine to theirs") expect(read(m.store, `${path}/index.md`)).toBe(body);
    }
    expect(savedEdits(m.store)).toEqual({});
  }
});

test("a proxy error page names the server, the status, and what to do instead of printing HTML", async () => {
  const html =
    "<!doctype html><html><head><title>502 Bad Gateway</title></head><body><h1>502 Bad Gateway</h1><p>nginx</p></body></html>";
  for (const status of [502, 503]) {
    const api = new Api(
      "https://sync.example/",
      async () => new Response(html, { status, headers: { "content-type": "text/html" } }),
    );
    await expect(api.check()).rejects.toThrow(
      `https://sync.example answered ${status}. Try again shortly, or check the server.`,
    );
    const error = await api.check().catch((e: Error) => e.message);
    expect(error).not.toContain("<html");
  }
  // A JSON error from Sowuu itself still comes through unchanged, while a later proxy page does not.
  let calls = 0;
  const api = new Api("https://sync.example", async () => {
    calls++;
    if (calls === 1) return Response.json({ service: "sowuu", protocol: 2, minProtocol: 1 });
    if (calls === 2) return Response.json({ error: "Access denied" }, { status: 401 });
    return new Response(html, { status: 503, headers: { "content-type": "text/html" } });
  });
  await expect(api.json("/v1/spaces/x/devices")).rejects.toThrow("Access denied");
  await expect(api.json("/v1/spaces/x/devices")).rejects.toThrow(
    "https://sync.example answered 503. Try again shortly, or check the server.",
  );
});

test("network error codes like UND_ERR_SOCKET and ENOSPC become plain messages", async () => {
  const { describe } = await import("../src/sync/runner.ts");
  const { PROBLEMS } = await import("../src/messages.ts");
  const net = (code: string) => Object.assign(new TypeError("fetch failed"), { cause: { code } });
  expect(describe(net("UND_ERR_SOCKET"))).toBe("The connection closed unexpectedly");
  expect(describe(net("ECONNREFUSED"))).toBe("Could not reach the server");
  expect(describe(net("UND_ERR_CONNECT_TIMEOUT"))).toBe("The server did not answer in time");
  expect(describe(new TypeError("fetch failed"))).toBe("Could not reach the server");
  expect(describe(Object.assign(new Error("full"), { code: "ENOSPC" }))).toBe(PROBLEMS.full);
});

test("GET requests retry once on a reset keep-alive connection, while writes never retry", async () => {
  const net = await import("node:net");
  const { PROTOCOL } = await import("@sowuu/server/protocol");
  const jsonReply = (body: unknown) => {
    const text = JSON.stringify(body);
    return (
      "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: keep-alive\r\nKeep-Alive: timeout=5\r\nContent-Length: " +
      Buffer.byteLength(text) +
      "\r\n\r\n" +
      text
    );
  };
  const info = jsonReply({ service: "sowuu", protocol: PROTOCOL, minProtocol: 1 });
  const spaces = jsonReply({ count: 3 });

  let mode: "ok" | "reset-reused" | "reset-always" = "ok";
  let posts = 0;
  let gets = 0;
  const sockets = new Set<import("node:net").Socket>();
  const server = net.createServer((sock) => {
    sockets.add(sock);
    sock.on("close", () => sockets.delete(sock));
    sock.on("error", () => {});
    let seenOnSocket = 0;
    sock.on("data", (chunk) => {
      const head = chunk.toString("utf8").split("\r\n", 1)[0] ?? "";
      const [method = "", path = ""] = head.split(" ");
      if (method === "POST") posts++;
      else gets++;
      seenOnSocket++;
      if (mode === "reset-always" || (mode === "reset-reused" && seenOnSocket > 1)) {
        sock.resetAndDestroy();
        return;
      }
      sock.write(path === "/v1" ? info : spaces);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(async () => {
    for (const sock of sockets) sock.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const { port } = server.address() as import("node:net").AddressInfo;
  const api = new Api(`http://127.0.0.1:${port}`);

  // Warm a keep-alive connection, then reset reused sockets before replying.
  await api.check();
  expect(gets).toBe(1);
  mode = "reset-reused";
  api.forgetProtocol();
  // Both `#check` (GET /v1) and `spaceCount` (GET /v1/spaces) hit a reset pooled socket and recover once.
  expect(await api.spaceCount("tok")).toBe(3);
  expect(gets).toBeGreaterThanOrEqual(4);

  // A write (POST) hitting a reset keep-alive socket must fail without repeating.
  posts = 0;
  await expect(api.openGrant({ id: "g1", auth: "a1" })).rejects.toThrow();
  expect(posts).toBe(1);

  // A GET retries at most once when even a fresh connection is reset.
  mode = "reset-always";
  gets = 0;
  api.forgetProtocol();
  await expect(api.check()).rejects.toThrow("No server answers at this address");
  expect(gets).toBe(2);
});

test("join sync reports exact progress from server remaining counts and omits totals on older servers", async () => {
  const world = new World(3);
  const a = await world.add("laptop");
  for (let i = 1; i <= 8; i++) {
    write(a.store, `personal/note/n${i}/index.md`, `# Note ${i}\n`);
  }
  await a.cycle();

  // Direct API check: `/changes` reports exact `remaining` after each page.
  const b = await world.add("desktop");
  const api = new SpaceApi(new Api("http://server", world.fetch), b.membership);
  const p1 = await api.changes({ seq: 0 });
  expect(p1.commits).toHaveLength(3);
  expect(p1.more).toBe(true);
  expect(p1.remaining).toBe(5);
  const p2 = await api.changes({ seq: p1.commits.at(-1)!.seq });
  expect(p2.commits).toHaveLength(3);
  expect(p2.more).toBe(true);
  expect(p2.remaining).toBe(2);
  const p3 = await api.changes({ seq: p2.commits.at(-1)!.seq });
  expect(p3.commits).toHaveLength(2);
  expect(p3.more).toBe(false);
  expect(p3.remaining).toBe(0);

  // SpaceSync reports `{ received, total }` while pulling and clears progress when done.
  const seen: ({ received: number; total?: number } | undefined)[] = [];
  const inFlight: ({ received: number; total?: number } | undefined)[] = [];
  b.sync.onProgress = (progress) => {
    seen.push(progress ? { ...progress } : undefined);
    inFlight.push(b.sync.status().progress);
  };
  await b.sync.sync();
  expect(b.sync.status().progress).toBeUndefined();
  const defined = seen.filter((p): p is { received: number; total?: number } => p !== undefined);
  expect(defined.length).toBeGreaterThanOrEqual(4);
  expect(defined[0]).toEqual({ received: 0, total: 8 });
  expect(defined.at(-1)).toEqual({ received: 8, total: 8 });
  expect(defined.every((p) => p.total === 8)).toBe(true);
  expect(seen.at(-1)).toBeUndefined();
  expect(inFlight.at(-1)).toBeUndefined();

  // Against an older server that omits `remaining`, progress reports `received` without guessing `total`.
  const c = await world.add("older-client");
  const withoutRemaining = async (url: string, init?: RequestInit) => {
    const response = await world.fetch(url, init);
    if (!url.includes("/changes?")) return response;
    const body = (await response.json()) as Record<string, unknown>;
    delete body.remaining;
    return Response.json(body);
  };
  const olderSync = new SpaceSync(c.store, c.membership, withoutRemaining);
  const olderSeen: ({ received: number; total?: number } | undefined)[] = [];
  olderSync.onProgress = (progress) => olderSeen.push(progress ? { ...progress } : undefined);
  await olderSync.sync();
  const olderDefined = olderSeen.filter(
    (p): p is { received: number; total?: number } => p !== undefined,
  );
  expect(olderDefined.length).toBeGreaterThanOrEqual(2);
  expect(olderDefined.every((p) => p.total === undefined && p.received > 0)).toBe(true);
  expect(olderDefined.at(-1)).toEqual({ received: 8 });
});
