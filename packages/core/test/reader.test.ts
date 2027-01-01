import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { KNOWN } from "../src/core.ts";
import type { Known } from "../src/core.ts";
import { Db } from "../src/db.ts";
import { createClient } from "../src/ipc.ts";
import type { Client } from "../src/ipc.ts";
import { OutOfReach } from "../src/messages.ts";
import { openReader, READING } from "../src/reader.ts";
import { eventually, startCore, tempDir } from "./helpers.ts";

test("a process that only reads refuses all that is not on its list", async () => {
  const core = await startCore(tempDir(), "laptop");
  core.write({ uri: "personal/note/a", files: { "index.md": "# A\n" } });
  await eventually(() => expect(core.store.db.kv(KNOWN)).toBeDefined());
  const before = core.store.db.all("SELECT * FROM kv");
  const { client, endedAt } = await openReader(core.home);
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
});

test("the store of another version is not read before its background process has started", async () => {
  const core = await startCore(tempDir(), "laptop");
  await eventually(() => expect(core.store.db.kv(KNOWN)).toBeDefined());
  await core.stop();
  const { client, endedAt } = await openReader(core.home);
  expect(endedAt).toBeGreaterThan(0);
  expect(await client.status()).toMatchObject({ device: { name: "laptop" } });
  const db = new Db(join(core.home, "state.db"));
  db.setKv(KNOWN, { ...db.kv<Known>(KNOWN), version: "0.0.1" });
  db.close();
  await expect(openReader(core.home)).rejects.toThrow("Sowuu has been updated");
});
