import * as fs from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vite-plus/test";
import { placesFor, query } from "../src/files.ts";
import { directory, id, open } from "./helpers.ts";

test("a database is read with its log, and nothing appears beside it", () => {
  const { dir } = directory();
  const file = join(dir, "a.db");
  const writer = new DatabaseSync(file);
  writer.exec("PRAGMA journal_mode = WAL; CREATE TABLE t (x); INSERT INTO t VALUES (1)");
  const count = (name: string) =>
    query(name, (db) => db.prepare("SELECT count(*) AS n FROM t").get()!.n);
  expect(count(file)).toBe(1);
  // As if the program had crashed.
  fs.mkdirSync(join(dir, "crashed"));
  for (const end of ["", "-wal"]) fs.copyFileSync(file + end, join(dir, `crashed/a.db${end}`));
  writer.close();
  expect(count(join(dir, "crashed/a.db"))).toBe(1);
  expect(fs.readdirSync(join(dir, "crashed")).sort()).toEqual(["a.db", "a.db-wal"]);
  expect(count(file)).toBe(1);
  expect(fs.readdirSync(dir).sort()).toEqual(["a.db", "crashed"]);
  expect(count(join(dir, "none.db"))).toBeNull();
});

test("every file has a place that exists on all systems", () => {
  const placeOf = placesFor((name) => name);
  expect(placeOf("a/Plan.md")).toBe("original/a/Plan.md.zst");
  expect(placeOf("a/b.jsonl.zst")).toBe("original/a/b.jsonl.zst");
  const others = ["a/plan.md", "A/c.md", "a/Plan.md.zst/x", `${"d/".repeat(130)}long.md`].map(
    placeOf,
  );
  for (const [i, end] of ["plan.md", "c.md", "x", "long.md"].entries())
    expect(others[i]).toMatch(new RegExp(`^original/[0-9a-f]{10}-${end}\\.zst$`));
  expect(new Set(others).size).toBe(4);
});

test("a session keeps its project when its worktree is gone", async () => {
  const { dir, write } = directory();
  const place = join(dir, "tree");
  write("tree/.git/config", '[remote "origin"]\n\turl = https://example.org/team/shop\n');
  write(`sessions/x/${id(1)}.jsonl`, [
    { type: "user", cwd: place, message: { role: "user", content: "Open" } },
  ]);
  const { list, read } = await open("claude-code", join(dir, "sessions"));
  await list();
  const whole = await read(1);
  expect(whole.meta!.project).toBe("team/shop");
  fs.rmSync(place, { recursive: true });
  await list();
  expect((await read(1, whole)).meta!.project).toBe("team/shop");
  expect((await read(1)).meta!.project).toBe("/tmp");
});
