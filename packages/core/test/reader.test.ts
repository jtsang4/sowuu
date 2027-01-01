import * as fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { KNOWN } from "../src/core.ts";
import type { Known } from "../src/core.ts";
import { Db } from "../src/db.ts";
import { createClient } from "../src/ipc.ts";
import type { Client } from "../src/ipc.ts";
import { OutOfReach } from "../src/messages.ts";
import { uriOf } from "../src/names.ts";
import { openReader, READING } from "../src/reader.ts";
import { eventually, startCore, startServer, tempDir } from "./helpers.ts";
import { install, publish } from "./mail.ts";

test("a process that only reads refuses all that is not on its list", async () => {
  const core = await startCore(tempDir(), "laptop");
  core.write({ uri: "personal/note/a", files: { "index.md": "# A\n" } });
  await eventually(() => expect(core.store.db.kv(KNOWN)).toBeDefined());
  const before = core.store.db.all("SELECT * FROM kv");
  const { client, endedAt, close } = await openReader(core.home);
  expect(endedAt).toBeNull();
  expect(await client.list({ prefix: "note" })).toHaveLength(1);

  const others = (Object.keys(createClient(core.home)) as (keyof Client)[]).filter(
    (name) => !READING.methods.includes(name),
  );
  expect(others).toContain("write");
  const params = { uri: "personal/note/a", files: { "index.md": "# B\n" } };
  for (const name of others) {
    const answer = (client[name] as (params: unknown) => Promise<unknown>)(params);
    await expect(answer, name).rejects.toThrow(OutOfReach);
  }
  const secret = { file: join(core.store.root, "x.ts"), method: "secret", params: "token" };
  await expect(client.answerScript(secret as never)).rejects.toThrow(OutOfReach);
  expect(core.list({ prefix: "note" })).toMatchObject([{ title: "A" }]);
  expect(core.store.db.all("SELECT * FROM kv")).toEqual(before);
  close();
});

test("the store of another version is not read before its background process has started", async () => {
  const core = await startCore(tempDir(), "laptop");
  await eventually(() => expect(core.store.db.kv(KNOWN)).toBeDefined());
  await core.stop();
  const { client, endedAt, close } = await openReader(core.home);
  expect(endedAt).toBeGreaterThan(0);
  expect(await client.status()).toMatchObject({ device: { name: "laptop" } });
  close();
  const db = new Db(join(core.home, "state.db"));
  const known = db.kv<Known>(KNOWN)!;
  db.setKv(KNOWN, { ...known, status: { ...known.status, version: "99.0.0" } });
  db.close();
  await expect(openReader(core.home)).rejects.toThrow("sowuu daemon restart");
});

test("one answer sees one commit, even while the writer is changing the tables", async () => {
  const core = await startCore(tempDir(), "desk");
  const uri = "personal/note/a";
  core.write({ uri, files: { "index.md": "# One\n" } });
  const { db } = core.store;
  await eventually(() => expect(db.kv(KNOWN)).toBeDefined());
  db.sql.exec("BEGIN IMMEDIATE; ALTER TABLE resources RENAME TO unfinished");
  const first = await openReader(core.home);
  db.sql.exec("ROLLBACK");
  core.write({ uri, files: { "index.md": "# Two\n" } });
  expect((await first.client.read({ uri }))?.title).toBe("One");
  first.close();
  const next = await openReader(core.home);
  expect((await next.client.read({ uri }))?.title).toBe("Two");
  next.close();
});

test("old, new and broken stores are left as they are", async () => {
  const core = await startCore(tempDir(), "desk");
  await eventually(() => expect(core.store.db.kv(KNOWN)).toBeDefined());
  await core.stop();
  const file = join(core.home, "state.db");
  const check = async (message: string) => {
    const before = fs.readFileSync(file);
    await expect(openReader(core.home)).rejects.toThrow(message);
    expect(fs.readFileSync(file).equals(before)).toBe(true);
    expect(fs.readdirSync(core.home).filter((f) => f.startsWith("state."))).toEqual(["state.db"]);
  };
  const change = (sql: string) => {
    const db = new DatabaseSync(file);
    db.exec(sql);
    db.close();
  };
  const writer = new DatabaseSync(file);
  try {
    writer.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE");
    await expect(openReader(core.home)).rejects.toThrow("busy");
  } finally {
    writer.close();
  }
  change("PRAGMA user_version = 3");
  await check("newer version");
  change("PRAGMA user_version = 1; DELETE FROM kv WHERE key = 'known'; DROP TABLE marks");
  await check("sowuu daemon restart");
  fs.writeFileSync(file, "broken".repeat(100));
  await check("Cannot read");
});

test("a damaged piece stays for the background process to repair", async () => {
  const core = await startCore(tempDir(), "desk");
  const uri = "personal/note/ink";
  core.write({ uri, files: { "index.md": "# Indigo\n" } });
  await eventually(() => expect(core.store.db.kv(KNOWN)).toBeDefined());
  const { hash } = core.store.head(uri)!.files[0]!;
  await core.stop();
  const file = join(core.home, "blobs", hash.slice(0, 2), hash);
  fs.writeFileSync(file, "broken");
  const reader = await openReader(core.home);
  await expect(reader.client.read({ uri })).rejects.toThrow("damaged");
  reader.close();
  expect(fs.readFileSync(file, "utf8")).toBe("broken");
});

test("the reader leaves a download in progress and a crash's WAL and shared index alone", async () => {
  const core = await startCore(tempDir(), "desk");
  await eventually(() => expect(core.store.db.kv(KNOWN)).toBeDefined());
  const uri = "personal/note/ink";
  core.write({ uri, files: { "index.md": "# Ink\n" } });
  // A separate copy with nobody holding a lock, as after a crash.
  const home = tempDir();
  const download = join(home, "extensions", "staging-part");
  fs.mkdirSync(download, { recursive: true });
  for (const name of ["config.json", "blobs", "state.db", "state.db-wal", "state.db-shm"]) {
    fs.cpSync(join(core.home, name), join(home, name), { recursive: true });
  }
  const state = () =>
    ["state.db", "state.db-wal", "state.db-shm"].map((file) => fs.readFileSync(join(home, file)));
  const before = state();
  const reader = await openReader(home);
  expect((await reader.client.read({ uri }))?.title).toBe("Ink");
  reader.close();
  await wait(50);
  expect(fs.existsSync(download)).toBe(true);
  for (const [i, data] of state().entries()) expect(data.equals(before[i]!)).toBe(true);
  for (const suffix of ["-wal", "-shm"]) {
    const path = join(home, "state.db" + suffix);
    fs.renameSync(path, path + ".hidden");
    await expect(openReader(home)).rejects.toThrow("incomplete");
    expect(fs.existsSync(path)).toBe(false);
    fs.renameSync(path + ".hidden", path);
  }
});

test("repeated reports with nothing new write nothing", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "desk", { builtinDir: join(dir, "none") });
  const { db } = core.store;
  await eventually(() => expect(db.kv(KNOWN)).toBeDefined());
  const changes = () => db.get("SELECT total_changes() AS n");
  const before = changes();
  for (let i = 0; i < 5; i++) core.events.emit("status");
  await wait(300);
  expect(changes()).toEqual(before);
});

test("a reader sees uploads and new content between reports without the keys", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "desk");
  const server = await startServer(dir);
  const { recoveryCode } = await core.connect(server);
  await core.sync();
  const { db } = core.store;
  await eventually(() => expect(db.kv<Known>(KNOWN)?.connections[0]?.state).toBe("idle"));
  const saved = JSON.stringify(db.kv(KNOWN));
  expect(saved).not.toContain(server.token);
  expect(saved).not.toContain(recoveryCode);
  expect(saved).not.toMatch(/"token"\s*:|"keyring"\s*:|"privateKey"\s*:/);
  core.write({ uri: "personal/note/ink", files: { "index.md": "# Indigo\n" } });
  const reader = await openReader(core.home);
  expect(await reader.client.status()).toMatchObject({ resources: 1, spaces: [{ unsent: 1 }] });
  reader.close();
  await core.sync();
  const next = await openReader(core.home);
  expect(await next.client.status()).toMatchObject({ resources: 1, spaces: [{ unsent: 0 }] });
  next.close();
});

test("a folder named in any script does not shut readers out", async () => {
  const core = await startCore(tempDir(), "laptop");
  const uri = uriOf("personal/家人/妈妈 #2");
  core.write({ uri, files: { "index.md": "# Mum\n", "吃药.md": "早上\n" } });
  await eventually(() => expect(core.store.db.kv(KNOWN)).toBeDefined());
  const { client, close } = await openReader(core.home);
  expect(await client.list({ prefix: "家人" })).toMatchObject([{ uri, title: "Mum" }]);
  expect(await client.search({ query: "妈妈" })).toMatchObject([{ uri }]);
  const path = "personal/家人/妈妈 #2/吃药.md";
  expect(await client.locate({ path })).toEqual({ uri, file: "吃药.md" });
  expect(await client.history({ uri, file: "吃药.md" })).toHaveLength(1);
  close();
});

test("a later page of changes still describes what the reader saw before cleanup", async () => {
  const core = await startCore(tempDir(), "desk");
  const { store } = core;
  const pull = (id: number, text: string) =>
    store.put(
      `personal/prints/p${id}`,
      { "index.md": text },
      { kind: "synced", origin: { extension: "archive", source: "prints" } },
    );
  pull(0, "First");
  const since = core.changes({ since: "now" }).mark;
  pull(0, "Second");
  for (let i = 1; i < 205; i++) pull(i, "Next");
  store.flush();
  await eventually(() =>
    expect(store.db.get("SELECT 1 FROM marks WHERE position = ?", store.lastMove())).toBeDefined(),
  );
  const reader = await openReader(core.home);
  const first = await reader.client.changes({ since, prefix: "prints" });
  reader.close();
  expect(first.rest).toMatchObject([{ changed: 1 }]);
  pull(0, "Third");
  store.db.setKv("compact", true);
  store.collectGarbage();
  const next = core.changes({ since: first.mark, prefix: "prints" });
  expect(next.changes.at(-1)).toMatchObject({
    uri: "sowuu://personal/prints/p0",
    change: "changed",
  });
});

test("the Overview and its changes agree on shown, missed and answered requests", async () => {
  const core = await startCore(tempDir(), "studio");
  const ask = (id: string, until: string) =>
    core.write({
      uri: `personal/question/${id}`,
      files: { "index.md": `---\nstatus: open\nuntil: ${until}\n---\n# ${id}\n` },
    });
  const card = ask("paper", "2999-01-01");
  const { mark: since } = core.changes({ since: "now" });
  core.write({
    uri: card.uri,
    files: { "index.md": "---\nstatus: answered\n---\n# Cotton\n" },
    actor: "desktop",
  });
  const shown = ask("ink", "2999-01-02");
  const running = core.write({
    uri: "personal/question/press",
    files: {
      "index.md": "---\nstatus: doing\nworkingUntil: 2999-01-01T00:00:00.000Z\n---\n# press\n",
    },
  });
  const earlier = ask("proof", "2000-01-01");
  const note = core.write({
    uri: "personal/note/order",
    files: { "index.md": "# Order\n" },
    actor: "desktop",
  });
  await eventually(() => {
    expect(core.store.db.kv<Known>(KNOWN)?.starting).toBe(false);
    expect(core.store.historyAt(core.store.lastMove())).toBeDefined();
  });
  const reader = await openReader(core.home);
  try {
    const options = { complete: true, limit: 1 };
    const overview = await reader.client.overview(options);
    expect(overview).toEqual(await core.overview(options));
    expect(overview.open.count).toBe(2);
    expect(overview.open.waiting).toBe(1);
    expect(overview.open.revisions).toEqual([shown.revision, running.revision]);
    expect(overview.ended.deadlines).toMatchObject([{ revision: earlier.revision }]);
    const request = {
      since,
      overview: {
        shown: overview.open.revisions,
        earlier: [earlier.revision],
        cards: [card.revision],
      },
    };
    const changes = await reader.client.changes(request);
    expect(changes).toEqual(core.changes(request));
    expect(changes).toMatchObject({
      missed: 1,
      answered: true,
      changes: [{ revision: note.revision, written: expect.any(Number) }],
    });
  } finally {
    reader.close();
  }
});

test.each([false, true])(
  "a reader completes the file index only in memory (partly indexed: %s)",
  async (partial) => {
    const core = await startCore(tempDir(), "studio");
    const uri = "personal/note/prints";
    const file = "paper.txt";
    const first = core.write({ uri, files: { "index.md": "# Prints\n", [file]: "cotton\n" } });
    if (partial) await core.history({ uri });
    core.write({ uri, files: { [file]: "linen\n" } });
    await core.stop();
    const state = join(core.home, "state.db");
    const before = fs.readFileSync(state);
    const reader = await openReader(core.home);
    try {
      const { client } = reader;
      expect(await client.readFile({ uri, file, revision: first.revision })).toMatchObject({
        text: "cotton\n",
      });
      expect(await client.history({ uri, file })).toMatchObject([
        { file: { change: "changed" } },
        { file: { change: "added" } },
      ]);
      expect((await client.compare({ uri, file })).files[0]?.hunks?.[0]?.lines).toEqual([
        "-cotton",
        "+linen",
      ]);
      await expect(client.restoreFile({ uri, file, revision: first.revision })).rejects.toThrow(
        OutOfReach,
      );
    } finally {
      reader.close();
    }
    expect(fs.readFileSync(state).equals(before)).toBe(true);
    expect(fs.readdirSync(core.home).filter((name) => name.startsWith("state."))).toEqual([
      "state.db",
    ]);
  },
);

test("once the background process has ended, nobody here carries anything on", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  const types = `
import { defineTypes } from "@sowuu/sdk";
export default defineTypes((ctx) => ctx.type({
  id: "mail", title: "Mail", overview: { stage: ["agreed"] },
  inProgress: { when: [], source: { id: "post", when: { stage: ["agreed"] } } },
}));`;
  const collector = `
import { defineCollector } from "@sowuu/sdk";
export default defineCollector((ctx) => ctx.source({
  id: "post", title: "Post", interval: 3600, relation: "own", writes: "mail",
  changes: async () => ({ items: [] }), fetch: async () => null,
}));`;
  await install(core, publish(dir, { types, collector }));
  const { id } = await core.subscribe({ extension: "mail", source: "post" });
  await core.runSubscription({ id });
  core.write({ uri: "personal/mail/a", files: { "index.md": "---\nstage: agreed\n---\n" } });
  const waiting = async () => {
    const { client, close } = await openReader(core.home);
    const { open } = await client.overview();
    close();
    return [open.count, open.waiting, open.items[0]?.left?.why];
  };
  await eventually(async () => expect(await waiting()).toEqual([1, 0, undefined]));
  await core.stop();
  // It is quiet for a day, as after any answer.
  expect(await waiting()).toEqual([1, 0, "away"]);
});
