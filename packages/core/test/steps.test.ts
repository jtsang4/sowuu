import * as fs from "node:fs";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { read, savedEdits, write } from "./helpers.ts";
import { full, NOTE, twoMachines } from "./sync-helpers.ts";

// Each test stops the process at every single step. In parts, because that takes long on Windows.
const PARTS = [1, 2, 3, 4];

test.each(PARTS)(
  "a crash at any step of moving an edit aside loses neither the edit nor its notice (part %i)",
  async (part) => {
    for (let at = part, isDone = false; !isDone; at += PARTS.length) {
      const { b, world } = await twoMachines("x\n", { mirror: true });
      write(b.store, `${NOTE}/index.md`, "mine\n");
      const { db } = b.store;
      const run = db.run.bind(db);
      let step = 0;
      db.run = (sql, ...params) => (++step === at ? b.kill() : run(sql, ...params));
      await b.cycle().catch(() => {});
      isDone = step < at;
      if (!isDone) b.restart();
      else db.run = run;
      await world.settle();
      expect(read(b.store, `${NOTE}/index.md`)).toBe("x\n");
      expect(Object.values(savedEdits(b.store)), `step ${at}`).toEqual(["mine\n"]);
      expect(b.store.notices().map((n) => n.kind)).toEqual(["mirror"]);
    }
  },
);

test.each(PARTS)(
  "a write that stops at any step is told apart from the edits that follow (part %i)",
  async (part) => {
    for (let at = part, isDone = false; !isDone; at += PARTS.length) {
      const { a, b, world } = await twoMachines("one\n\n\ntwo\n");
      for (const name of ["a.txt", "Docs/r.txt", "old.txt", "gone.txt"]) {
        write(a.store, `${NOTE}/${name}`, "1\n");
      }
      await world.settle();
      const there = a.store.dirOf(NOTE);
      write(a.store, `${NOTE}/a.txt`, "2\n");
      write(a.store, `${NOTE}/new.txt`, "new\n");
      write(a.store, `${NOTE}/index.md`, "one\n\n\ntwo, a\n");
      fs.rmSync(join(there, "old.txt"));
      fs.renameSync(join(there, "Docs"), join(there, "docs"));
      await a.cycle();
      const { db } = b.store;
      const run = db.run.bind(db);
      let step = 0;
      db.run = (sql, ...params) => (++step === at ? b.kill() : run(sql, ...params));
      await b.cycle().catch(() => {});
      isDone = step < at;
      db.run = run;

      // A newer version takes some of it back, and arrives before anything can be written.
      write(a.store, `${NOTE}/a.txt`, "1\n");
      write(a.store, `${NOTE}/old.txt`, "1\n");
      fs.rmSync(join(there, "new.txt"));
      await a.cycle();
      b.restart();
      const { blobs } = b.store;
      const original = blobs.exportFile.bind(blobs);
      blobs.exportFile = () => {
        throw full();
      };
      await b.cycle();
      const text = read(b.store, `${NOTE}/index.md`)!;
      write(b.store, `${NOTE}/index.md`, text.replace("one", "one, b"));
      fs.rmSync(join(b.store.dirOf(NOTE), "gone.txt"));
      await b.cycle();
      blobs.exportFile = original;
      await world.settle();
      for (const m of [a, b]) {
        const names = fs.readdirSync(m.store.dirOf(NOTE)).toSorted();
        expect(names, `step ${at}`).toEqual(["a.txt", "docs", "index.md", "old.txt"]);
        expect(read(m.store, `${NOTE}/a.txt`), `step ${at}`).toBe("1\n");
        expect(read(m.store, `${NOTE}/index.md`), `step ${at}`).toBe("one, b\n\n\ntwo, a\n");
        expect(m.store.head(NOTE)!.conflicts).toEqual([]);
        expect(m.store.problems()).toEqual([]);
      }
    }
  },
);

test.each(PARTS)("a deletion that stops at any step is finished later (part %i)", async (part) => {
  for (let at = part, isDone = false; !isDone; at += PARTS.length) {
    const { a, b, world } = await twoMachines();
    write(a.store, `${NOTE}/notes/n.md`, "n\n");
    await world.settle();
    a.store.delete(NOTE);
    await a.cycle();
    const { db } = b.store;
    const run = db.run.bind(db);
    let step = 0;
    db.run = (sql, ...params) => (++step === at ? b.kill() : run(sql, ...params));
    await b.cycle().catch(() => {});
    isDone = step < at;
    if (!isDone) b.restart();
    else db.run = run;
    await world.settle();
    expect(fs.existsSync(b.store.dirOf(NOTE)), `step ${at}`).toBe(false);
    expect(b.store.problems()).toEqual([]);
  }
});
