import * as fs from "node:fs";
import { join, sep } from "node:path";
import { expect, test } from "vite-plus/test";
import { allFiles } from "../src/model.ts";
import { copyName } from "../src/store.ts";
import type { Store } from "../src/store.ts";
import { read, write } from "./helpers.ts";
import { World } from "./sync-helpers.ts";
import type { Machine } from "./sync-helpers.ts";

const RUNS = Number(process.env.SIMULATION_RUNS ?? 60);
const FIRST_SEED = Number(process.env.SIMULATION_SEED ?? 1);
const STEPS = 60;

function random(seed: number) {
  let state = seed * 2654435761;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    chance: (p: number) => next() < p,
    pick: <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T,
  };
}

class Unplugged extends Error {}

/** Everything visible in the context directory, apart from generated lists. */
function visible(store: Store): Record<string, string> {
  const files = fs.readdirSync(store.root, { recursive: true, withFileTypes: true });
  const entries = files
    .filter((f) => f.isFile() && !["LIST.md", "README.md", ".sowuu"].includes(f.name))
    .map((f) => join(f.parentPath, f.name))
    .map((file) => [
      file.slice(store.root.length + 1).replaceAll(sep, "/"),
      fs.readFileSync(file, "utf8"),
    ]);
  return Object.fromEntries(entries.toSorted(([a], [b]) => (a! < b! ? -1 : 1)));
}

/**
 * Several machines edit, delete, resolve, lose the network and crash at random. Every edit adds a
 * unique token and nobody removes one, so a token that is missing at the end is lost user content.
 */
async function simulate(seed: number): Promise<void> {
  const { chance, pick } = random(seed);
  const world = new World();
  for (const name of ["laptop", "desktop", "devbox"]) await world.add(name);
  const paths = ["personal/todo/a", "personal/todo/b", "personal/note/c"];
  const deleted = new Set<string>();
  const tokens = new Map<string, string[]>(paths.map((p) => [p, []]));
  let count = 0;

  const edit = (m: Machine) => {
    const path = pick(paths);
    const token = `<t${++count}>`;
    const file = `${path}/${pick(["index.md", "index.md", "index.md", "notes/n.md", "files/x.bin"])}`;
    const current = read(m.store, file);
    if (!file.endsWith("index.md") && read(m.store, `${path}/index.md`) === null) return;
    if (file.endsWith(".bin")) {
      write(m.store, file, `${current ?? "\0"}${token}`);
    } else {
      const lines = (current ?? "---\nstatus: open\n---\none\n\ntwo\n\nthree\n\nfour\n").split(
        "\n",
      );
      const start = lines.indexOf("---", 1) + 1;
      const at = pick(lines.map((_, i) => i).filter((i) => i >= start && lines[i] !== ""));
      lines[at] += token;
      if (chance(0.3) && start > 0) lines[1] = `status: ${pick(["open", "doing", "done"])}`;
      write(m.store, file, lines.join("\n"));
    }
    tokens.get(path)!.push(token);
  };
  const remove = (m: Machine) => {
    const path = pick(paths);
    if (!fs.existsSync(m.store.dirOf(path))) return;
    fs.rmSync(m.store.dirOf(path), { recursive: true });
    deleted.add(path);
  };
  /** What an agent does: copy the other version's text over, then delete its directory. */
  const resolve = (m: Machine) => {
    for (const path of paths) {
      const head = m.store.head(path);
      const copy = head?.conflicts[0];
      const dir = copy && join(m.store.dirOf(path), "conflicts", copyName(copy));
      if (!copy || !dir || !fs.existsSync(dir)) continue;
      const lost = copy.files.map((f) =>
        read(m.store, `${path}/conflicts/${copyName(copy)}/${f.path}`),
      );
      const found = lost.join("").match(/<t\d+>/g) ?? [];
      const index = read(m.store, `${path}/index.md`) ?? "";
      write(m.store, `${path}/index.md`, `${index}\nmerged ${found.join("")}\n`);
      fs.rmSync(dir, { recursive: true });
    }
  };
  const sync = async (m: Machine) => {
    const unreliable = chance(0.4);
    world.fault = () => {
      if (unreliable && chance(0.15)) throw new Unplugged();
    };
    if (chance(0.15)) {
      const original = m.store.blobs.exportFile.bind(m.store.blobs);
      m.store.blobs.exportFile = (entry, temp) => {
        if (chance(0.3)) throw new Unplugged();
        original(entry, temp);
      };
    }
    try {
      await m.cycle();
    } catch (error) {
      if (!(error instanceof Unplugged)) throw error;
      if (chance(0.5)) m.restart();
    } finally {
      world.fault = () => {};
      delete (m.store.blobs as Partial<Store["blobs"]>).exportFile;
    }
  };

  for (let step = 0; step < STEPS; step++) {
    const m = pick(world.machines);
    const before = process.env.SIMULATION_TRACE ? visible(m.store) : {};
    const action = pick([
      "edit",
      "edit",
      "edit",
      "scan",
      "sync",
      "sync",
      "restart",
      "resolve",
      "remove",
    ]);
    if (action === "edit") edit(m);
    else if (action === "scan") await m.store.scan();
    else if (action === "sync") await sync(m);
    else if (action === "restart") m.restart();
    else if (action === "resolve") resolve(m);
    else if (chance(0.2)) remove(m);
    if (step % 10 === 9) {
      m.store.collectGarbage();
      await world.server.collectGarbage(Date.now() + 48 * 3600_000);
    }
    if (process.env.SIMULATION_TRACE) {
      const after = visible(m.store);
      const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])]
        .filter((file) => before[file] !== after[file])
        .map((file) => `\n    ${file}: ${JSON.stringify(after[file] ?? null)}`);
      const heads = paths.map((path) => {
        const row = m.store.row(path);
        return `${path.slice(-1)} ${row?.head.slice(0, 5)}/${row?.server?.slice(0, 5)}`;
      });
      console.log(`${step} ${m.name} ${action} [${heads.join(", ")}]${changed.join("")}`);
    }
  }
  await world.settle();

  const [first, ...others] = world.machines as [Machine, ...Machine[]];
  const expected = visible(first.store);
  for (const m of others) expect(visible(m.store), m.name).toEqual(expected);
  for (const m of world.machines) {
    expect(m.sync.status()).toMatchObject({ unsent: 0, rejected: [] });
    expect(m.store.problems()).toEqual([]);
    m.store.collectGarbage();
    for (const path of paths) {
      for (const revision of m.store.history(path)) {
        for (const entry of allFiles(revision)) expect(m.store.blobs.read(entry)).not.toBeNull();
      }
    }
  }
  for (const [path, written] of tokens) {
    if (deleted.has(path)) continue;
    const text = Object.entries(expected)
      .filter(([file]) => file.startsWith(`${path}/`))
      .map(([, content]) => content)
      .join("\n");
    expect(written.filter((t) => !text.includes(t))).toEqual([]);
  }
  for (const m of world.machines) m.store.close();
}

const BATCH = 10;
for (let first = FIRST_SEED; first < FIRST_SEED + RUNS; first += BATCH) {
  test(`machines converge without losing edits, seeds from ${first}`, async () => {
    for (let seed = first; seed < Math.min(first + BATCH, FIRST_SEED + RUNS); seed++) {
      try {
        await simulate(seed);
      } catch (error) {
        throw new Error(`Seed ${seed}: ${(error as Error).message}`, { cause: error });
      }
    }
  });
}
