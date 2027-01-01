import * as fs from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import type { ChangesRequest } from "@sowuu/sdk";
import { expect, test, vi } from "vite-plus/test";
import { PROBLEMS } from "../src/messages.ts";
import { changesSince } from "../src/changes.ts";
import { pathOf } from "../src/names.ts";
import { allFiles, isHeld } from "../src/model.ts";
import { copyName, filesOf } from "../src/store.ts";
import type { FileEntry } from "../src/model.ts";
import type { Store } from "../src/store.ts";
import { random, read, savedEdits, write } from "./helpers.ts";
import { publish, World } from "./sync-helpers.ts";
import type { Machine } from "./sync-helpers.ts";

const RUNS = Number(process.env.SIMULATION_RUNS ?? 60);
const FIRST_SEED = Number(process.env.SIMULATION_SEED ?? 1);
const STEPS = 60;

class Unplugged extends Error {}

/** Files and directories below a directory. What cannot be read counts as empty. */
function entriesOf(dir: string): string[] {
  let names: fs.Dirent[] = [];
  try {
    names = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    // Made unreadable by the simulation, or not there.
  }
  return names.flatMap((e) => {
    const path = join(dir, e.name);
    return e.isDirectory() ? [path, ...entriesOf(path)] : [path];
  });
}

const relativeTo = (dir: string, file: string) => file.slice(dir.length + 1).replaceAll(sep, "/");
const isFile = (file: string) => fs.lstatSync(file).isFile();
const tokensIn = (text: string): string[] => text.match(/<t\d+>/g) ?? [];

function textOf(file: string): string {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "(unreadable)";
  }
}

/** Everything visible in the context directory, apart from generated lists. */
function visible(store: Store): Record<string, string> {
  const files = entriesOf(store.root)
    .filter(isFile)
    .filter((file) => !["LIST.md", "README.md", ".sowuu"].includes(basename(file)))
    .map((file) => [relativeTo(store.root, file), textOf(file)]);
  return Object.fromEntries(files.toSorted(([a], [b]) => (a! < b! ? -1 : 1)));
}

/**
 * Somebody who comes back to a device with an old mark must hear of everything that is different, and of nothing
 * else. Returns a check for that, which reads on as long as there is more.
 */
function lookAway(machine: Machine): () => void {
  const prefix = "personal";
  const ask = (request: ChangesRequest) => changesSince(machine.store, request, (device) => device);
  const states = () => {
    const rows = machine.store.db.all<{ path: string; head: string }>(
      "SELECT path, head FROM resources WHERE kind != 'system'",
    );
    return new Map(
      rows.map(({ path, head }) => {
        const revision = machine.store.revision(head)!;
        const files = filesOf(revision).map(([file, { hash }]) => `${file} ${hash}`);
        return [path, { head, files: revision.deleted ? null : files.toSorted().join("\n") }];
      }),
    );
  };
  const before = states();
  const { mark: since } = ask({ since: "now", prefix });
  return () => {
    const told = new Map<string, string>();
    for (let next: ChangesRequest | undefined = { since, prefix }; next;) {
      const part = ask(next);
      for (const { uri, change, files } of part.changes) {
        told.set(pathOf(uri), files || change !== "changed" ? change : "unknown");
      }
      next = part.rest[0]?.request;
    }
    for (const [path, { head, files }] of states()) {
      const was = before.get(path);
      const change = told.get(path);
      if (files === null) expect(change, path).toBe(was?.files != null ? "deleted" : undefined);
      else if (!was) expect(change, path).toBe("new");
      else if (was.files === null) expect(change, path).toBe("back");
      else if (was.files !== files) expect(["changed", "unknown"], path).toContain(change);
      // Of pulled content, the version from before may be gone, and then it can only say that there was a change.
      else if (was.head === head || change !== "unknown") expect(change, path).toBeUndefined();
    }
  };
}

/**
 * Several machines edit, delete, resolve, lose the network and crash at random. Files change while
 * Sowuu writes, cannot be read for a while, change the case of their names, and turn into directories.
 * The app, agents and exclusive actions write at the same time. The disk goes away and comes back, and
 * a machine leaves out a type or large files for a while. Every edit adds a unique token, so one that
 * nobody removed and that is missing at the end is lost user content.
 */
async function simulate(seed: number): Promise<void> {
  const { chance, pick } = random(seed);
  const world = new World();
  for (const name of ["laptop", "desktop", "devbox"]) await world.add(name);
  const paths = [
    "personal/todo/a",
    "personal/todo/b",
    seed % 2 ? "personal/妈妈/降压药" : "personal/note/Café 2019 #2",
  ];
  const source = world.machines[0]!;
  const marked = paths[0]!;
  source.store.put(marked, { "index.md": "one\n\ntwo\n\nthree\n" });
  await source.cycle();
  await publish(source, marked, { label: { seed } });
  await world.settle();
  const deleted = new Set<string>();
  const leftOut = new Set<Machine>();
  /** Tokens in files that were deleted, and of actions that were taken back. */
  const mayGo = new Set<string>();
  /** Resolving copies text by hand, and restoring a file repeats it. Without them, no text may appear twice either. */
  const resolves = seed % 2 === 1;
  const tokens = new Map<string, string[]>(paths.map((p) => [p, []]));
  let count = 0;

  const isAway = (m: Machine) => fs.existsSync(`${m.store.root}-away`);
  /** Unplugs the disk with the context directory or plugs it in again. An empty directory can remain. */
  const swapDisk = (m: Machine) => {
    const { root } = m.store;
    if (isAway(m)) {
      fs.rmSync(root, { recursive: true, force: true });
      fs.renameSync(`${root}-away`, root);
    } else {
      fs.renameSync(root, `${root}-away`);
      if (chance(0.5)) fs.mkdirSync(root);
    }
  };
  /** The name that a file has on this machine now, whatever its case. */
  const spelled = (m: Machine, file: string) => {
    const known = entriesOf(m.store.root).map((f) => relativeTo(m.store.root, f));
    return file.split("/").reduce((above, name) => {
      const path = above ? `${above}/${name}` : name;
      return known.find((f) => f.toLowerCase() === path.toLowerCase()) ?? path;
    }, "");
  };
  /** People cannot edit what they cannot open. */
  const ifPossible = (work: () => void) => {
    try {
      work();
    } catch (error) {
      const { code = "" } = error as NodeJS.ErrnoException;
      if (!["EACCES", "EPERM", "EISDIR", "ENOTDIR", "ENOENT", "ENOTEMPTY"].includes(code))
        throw error;
    }
  };

  const edit = (m: Machine, path = pick(paths)) => {
    const token = `<t${++count}>`;
    const names = ["index.md", "index.md", "index.md", "notes/n.md", "files/x.bin", "draft"];
    const file = spelled(m, `${path}/${pick(names)}`);
    if (!file.endsWith("index.md") && read(m.store, `${path}/index.md`) === null) return;
    const current = read(m.store, file);
    if (file.endsWith(".bin")) {
      write(m.store, file, `${current ?? "\0"}${token}`);
    } else {
      const lines = (current ?? "---\nstatus: open\n---\none\n\ntwo\n\nthree\n\nfour\n").split(
        "\n",
      );
      const start = lines.indexOf("---", 1) + 1;
      const at = pick(lines.map((_, i) => i).filter((i) => i >= start && lines[i] !== ""));
      if (at === undefined) lines.unshift(token);
      else lines[at] += token;
      if (chance(0.3) && start > 0) lines[1] = `status: ${pick(["open", "doing", "done"])}`;
      write(m.store, file, lines.join("\n"));
    }
    tokens.get(path)!.push(token);
  };
  /** Files and directories that can move: not the page, a copy, or what Sowuu is writing now. */
  const movable = (m: Machine, path: string) => {
    const root = m.store.dirOf(path);
    return entriesOf(root).filter((file) => {
      const rel = relativeTo(root, file);
      return rel !== "index.md" && !rel.startsWith("conflicts") && !rel.includes(".sowuu-");
    });
  };
  const append = (m: Machine) => {
    const path = pick(paths);
    const page = `${path}/index.md`;
    const others = movable(m, path).filter((f) => isFile(f) && !f.endsWith(".bin"));
    const file =
      read(m.store, page) === null || chance(0.5)
        ? page
        : others.length > 0 && chance(0.5)
          ? relativeTo(m.store.root, pick(others))
          : spelled(m, `${path}/notes/n.md`);
    const token = `<t${++count}>`;
    write(m.store, file, (read(m.store, file) ?? "") + token + "\n");
    tokens.get(path)!.push(token);
  };
  const remove = (m: Machine) => {
    const path = pick(paths);
    if (!fs.existsSync(m.store.dirOf(path))) return;
    deleted.add(path);
    // All of it or nothing. Without only its index.md, a resource waits for the user, not for sync.
    fs.renameSync(m.store.dirOf(path), join(m.dir, `trash-${++count}`));
  };
  /** Turns a file into a directory with the same name, or back. The text moves along. */
  const reshape = (m: Machine) => {
    const path = pick(paths);
    if (read(m.store, `${path}/index.md`) === null) return;
    const draft = join(m.store.root, spelled(m, `${path}/draft`));
    if (!fs.existsSync(draft)) fs.writeFileSync(draft, "draft\n");
    const wasFile = isFile(draft);
    const text = (wasFile ? [draft] : entriesOf(draft).filter(isFile))
      .map((f) => fs.readFileSync(f, "utf8"))
      .join("");
    fs.rmSync(draft, { recursive: true });
    if (wasFile) fs.mkdirSync(draft);
    fs.writeFileSync(wasFile ? join(draft, "one.md") : draft, text);
  };
  const removeFile = (m: Machine) => {
    const inside = paths.flatMap((path) => entriesOf(m.store.dirOf(path)));
    const files = inside.filter((f) => isFile(f) && !/index\.md$|conflicts/.test(f));
    if (files.length === 0) return;
    const file = pick(files);
    for (const t of tokensIn(fs.readFileSync(file, "utf8"))) mayGo.add(t);
    fs.rmSync(file);
  };
  /** The app or a script replaces index.md on top of what is there now. */
  const apiWrite = (m: Machine, path = pick(paths)) => {
    m.store.refresh(path);
    const head = m.store.head(path);
    if (!head || head.deleted) return null;
    const token = `<t${++count}>`;
    const revision = m.store.put(
      path,
      (now) => {
        const files = Object.fromEntries(now!.files.map((f) => [f.path, f]));
        const text = files["index.md"] ? m.store.blobs.read(files["index.md"])!.toString() : "";
        return { ...files, "index.md": `${text.trimEnd()}${token}\n` };
      },
      { actor: "x" },
    );
    tokens.get(path)!.push(token);
    return { token, revision: revision.id };
  };
  /** An action that counts only when no other device was first. */
  const exclusive = async (m: Machine) => {
    await m.sync.sync();
    if (chance(0.5)) await pick(world.machines).cycle();
    if (chance(0.4) && !isAway(m)) ifPossible(() => edit(m));
    const path = pick(paths);
    const change = apiWrite(m, path);
    if (!change) return;
    for (const other of chance(0.5) ? world.machines.filter((o) => o !== m) : []) {
      if (!isAway(other)) ifPossible(() => edit(other, path));
      await other.cycle();
    }
    world.fault = (when) => {
      if (when === "before" && chance(0.3) && !isAway(m)) ifPossible(() => edit(m, path));
    };
    if (!(await m.sync.sendFirst(path, change.revision))) mayGo.add(change.token);
    world.fault = () => {};
  };
  const move = (m: Machine) => {
    const path = pick(paths);
    const choices = movable(m, path);
    if (!choices.length) return;
    const file = pick(choices);
    const dir = pick([
      dirname(file),
      join(m.store.dirOf(path), pick(["notes", "box", "box/inner"])),
    ]);
    const target = join(dir, pick(["moved", "another place", basename(file)]));
    if (fs.existsSync(target) || target.startsWith(file + sep)) return;
    fs.mkdirSync(dir, { recursive: true });
    fs.renameSync(file, target);
  };
  /** Files with the same text, or none, cannot be told apart when they move. */
  const addEqual = (m: Machine) => {
    const path = pick(paths);
    if (read(m.store, `${path}/index.md`) === null) return;
    const text = pick(["", "equal\n"]);
    for (const name of ["box/one", "box/two"]) {
      const file = spelled(m, `${path}/${name}`);
      if (read(m.store, file) === null) write(m.store, file, text);
    }
  };
  const changeCase = (m: Machine) => {
    const inside = paths.flatMap((path) => entriesOf(m.store.dirOf(path)));
    const files = inside.filter((f) => !/index\.md$|conflicts/.test(f));
    if (files.length === 0) return;
    const file = pick(files);
    const name = basename(file);
    const other = name === name.toLowerCase() ? name.toUpperCase() : name.toLowerCase();
    if (process.platform === "linux" && fs.existsSync(join(dirname(file), other))) return;
    fs.renameSync(file, join(dirname(file), other));
  };
  /** As after the server was restored from a backup: nobody knows any more what both had. */
  const forget = (m: Machine) => {
    if (chance(0.3)) m.store.startOver("personal", m.membership.space);
  };
  const lock = (m: Machine) => {
    const inside = paths.flatMap((path) => entriesOf(m.store.dirOf(path)));
    if (inside.length > 0) fs.chmodSync(pick(inside), 0);
  };
  const unlock = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    fs.chmodSync(dir, 0o755);
    for (const name of fs.readdirSync(dir)) {
      const file = join(dir, name);
      if (isFile(file)) fs.chmodSync(file, 0o644);
      else unlock(file);
    }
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
      const found = tokensIn(lost.join(""));
      const index = read(m.store, `${path}/index.md`) ?? "";
      write(m.store, `${path}/index.md`, `${index}\nmerged ${found.join("")}\n`);
      fs.rmSync(dir, { recursive: true });
    }
  };
  /** Brings back one file from any version. What was written in it since then is meant to go. */
  const restoreFile = async ({ store }: Machine) => {
    const path = pick(paths);
    store.lookAt(path);
    await store.versions.complete(path);
    const head = store.head(path);
    if (!head || head.deleted) return;
    const { path: file, hash } = pick(head.files);
    const steps = store.versions.ofFile(path, file).filter((s) => s.entry !== null);
    const { entry, id } = pick(steps);
    if (store.blobs.missing(entry!).length > 0) return;
    const now = store.blobs.read(head.files.find((f) => f.path === file)!)?.toString() ?? "";
    const before = visible(store);
    let next;
    try {
      next = store.restoreFile(path, file, entry!, id);
    } catch (error) {
      if (!(error instanceof Error && error.message === PROBLEMS.stale)) throw error;
      expect(store.head(path)).toEqual(head);
      expect(visible(store)).toEqual(before);
      expect(
        !fs.existsSync(store.dirOf(path)) ||
          store.unfinished.has(path) ||
          store.problems().some((p) => p.path.startsWith(path)),
      ).toBe(true);
      return;
    }
    if (entry!.hash !== hash) for (const t of tokensIn(now)) mayGo.add(t);
    const others = (files: FileEntry[]) => files.filter((f) => f.path !== file);
    // Somebody can change more while the files are written. This is about the version itself.
    if (next.parent === head.id) expect(others(next.files)).toEqual(others(head.files));
  };
  /** Leaves out notes or large files, or takes them back. Files that someone puts there meanwhile are kept. */
  const changePolicy = (m: Machine) => {
    const isLimited = Object.keys(m.store.policy).length > 0;
    m.store.applyPolicy(isLimited ? {} : pick([{ exclude: ["note"] }, { maxFileSize: 12 }]));
    leftOut.add(m);
  };
  const sync = async (m: Machine) => {
    const unreliable = chance(0.4);
    const typing = chance(0.4);
    world.fault = () => {
      if (typing && chance(0.15) && !isAway(m)) ifPossible(() => edit(m));
      if (typing && chance(0.05) && !isAway(m)) apiWrite(m);
      if (unreliable && chance(0.15)) throw new Unplugged();
    };
    const trouble = pick(["none", "none", "none", "disk", "edits", "crash", "late", "late"]);
    const { blobs, db } = m.store;
    if (trouble === "disk" || trouble === "edits") {
      const original = blobs.exportFile.bind(blobs);
      blobs.exportFile = (entry, temp) => {
        if (trouble === "disk" && chance(0.3)) throw new Unplugged();
        original(entry, temp);
        const path = relativeTo(m.store.root, temp).split("/").slice(0, 3).join("/");
        if (trouble === "edits" && chance(0.7)) ifPossible(() => edit(m, path));
      };
    }
    if (trouble === "late") {
      const run = db.run.bind(db);
      let busy = false;
      db.run = (sql, ...params) => {
        // One entry: the file was just put in its place.
        const isDone = sql.includes("INTO shown") && JSON.parse(String(params[2])).length === 1;
        if (!busy && isDone && chance(0.3)) {
          busy = true;
          ifPossible(() => edit(m, String(params[0])));
          busy = false;
        }
        return run(sql, ...params);
      };
    }
    if (trouble === "crash") {
      const run = db.run.bind(db);
      db.run = (sql, ...params) => (chance(0.02) ? m.kill() : run(sql, ...params));
    }
    try {
      await m.cycle();
    } catch (error) {
      const wasKilled = !db.sql.isOpen;
      const offline =
        error instanceof Unplugged || (error instanceof Error && error.cause instanceof Unplugged);
      if (!wasKilled && !offline) throw error;
      if (wasKilled || chance(0.5)) m.restart();
    } finally {
      world.fault = () => {};
      delete (blobs as Partial<typeof blobs>).exportFile;
      delete (db as Partial<typeof db>).run;
    }
  };

  const readers: (() => void)[] = [];
  for (let step = 0; step < STEPS; step++) {
    const m = pick(world.machines);
    if (step % 4 === 0) readers.push(lookAway(m));
    const before = process.env.SIMULATION_TRACE ? visible(m.store) : {};
    const action = pick([
      "edit",
      "edit",
      "edit",
      "append",
      "scan",
      "sync",
      "sync",
      "restart",
      "resolve",
      "restore",
      "remove",
      "reshape",
      "move",
      "equal",
      "forget",
      "case",
      "lock",
      "unlock",
      "disk",
      "policy",
      "file",
      "file",
      "api",
      "api",
      "exclusive",
    ]);
    if (["resolve", "restore"].includes(action) && !resolves) continue;
    if (action === "disk") swapDisk(m);
    else if (action === "policy") changePolicy(m);
    else if (isAway(m) && !["scan", "sync", "restart"].includes(action)) continue;
    else if (action === "edit") ifPossible(() => edit(m));
    else if (action === "append") ifPossible(() => append(m));
    else if (action === "reshape") ifPossible(() => reshape(m));
    else if (action === "move") ifPossible(() => move(m));
    else if (action === "equal") ifPossible(() => addEqual(m));
    else if (action === "forget") forget(m);
    else if (action === "case") ifPossible(() => changeCase(m));
    else if (action === "lock") lock(m);
    else if (action === "unlock") unlock(m.store.root);
    else if (action === "scan") await m.store.scan();
    else if (action === "sync") await sync(m);
    else if (action === "restart") m.restart();
    else if (action === "file") ifPossible(() => removeFile(m));
    else if (action === "api") apiWrite(m);
    else if (action === "exclusive") await exclusive(m);
    else if (action === "restore") await restoreFile(m);
    else if (action === "resolve") ifPossible(() => resolve(m));
    else if (chance(0.2)) ifPossible(() => remove(m));
    if (step % 10 === 9) {
      m.store.collectGarbage();
      await world.server.collectGarbage(Date.now() + 48 * 3600_000);
      for (const read of readers) read();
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
  for (const m of world.machines) {
    if (isAway(m)) swapDisk(m);
    unlock(m.dir);
    if (Object.keys(m.store.policy).length > 0) changePolicy(m);
  }
  await world.settle();

  const [first, ...others] = world.machines as [Machine, ...Machine[]];
  const expected = visible(first.store);
  for (const m of others) expect(visible(m.store), m.name).toEqual(expected);
  for (const m of world.machines) {
    expect(m.store.head(marked)).toMatchObject({ label: { seed } });
    expect(m.sync.status()).toMatchObject({ unsent: 0, rejected: [] });
    expect(m.store.problems()).toEqual([]);
    m.store.collectGarbage();
    for (const read of readers) read();
    for (const path of paths) {
      const head = m.store.head(path);
      await m.store.versions.complete(path);
      for (const { path: file, hash } of head?.files ?? []) {
        const [last] = m.store.versions.ofFile(path, file);
        expect(last?.entry?.hash, `history of ${path}/${file} on ${m.name}`).toBe(hash);
      }
      // Attachments of what passed by while a type was left out were never downloaded.
      const all = m.store.history(path);
      for (const revision of leftOut.has(m) ? all.filter((r) => r.id === head?.id) : all) {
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
    const aside = world.machines.map((m) => JSON.stringify(savedEdits(m.store))).join("");
    const isKept = (t: string) => mayGo.has(t) || text.includes(t) || aside.includes(t);
    expect(written.filter((t) => !isKept(t))).toEqual([]);
    if (!resolves) {
      for (const [file, content] of Object.entries(expected)) {
        const all = tokensIn(content);
        expect(
          all.filter((t, i) => all.indexOf(t) !== i),
          `twice in ${file}`,
        ).toEqual([]);
      }
    }
  }
  await differentDisks(world, seed);
  for (const m of world.machines) m.store.close();
}

// Make a lookup of the other spelling find the resident directory on one disk and miss on another,
// independent of the system running the simulation. All directory listings and contents are real.
const lookups = vi.hoisted(() => new Map<string, string>());
vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof fs>();
  return {
    ...real,
    lstatSync: (file: fs.PathLike, options: fs.StatSyncOptions) => {
      const lookup = lookups.get(String(file));
      return lookup === "" ? undefined : real.lstatSync(lookup ?? file, options);
    },
  };
});

async function differentDisks(world: World, seed: number) {
  const { pick, chance } = random(seed);
  const [a, b] = world.machines as [Machine, Machine, ...Machine[]];
  const [left, right] = pick([
    ["Mum", "mum"],
    ["Straße", "STRASSE"],
  ] as const);
  const names = [left, right].map((id) => `personal/人物/${id}`);
  const [first, second] = names as [string, string];
  const page = (path: string) => path + "/index.md";
  const raw = "personal/旅行/Cafe\u0301";
  const invalid = "personal/人物/CON.txt";
  // What the steps before this had to move aside stays there.
  const aside = new Map(world.machines.map((m) => [m, savedEdits(m.store)]));
  write(a.store, page(first), "A");
  write(b.store, page(second), "B");
  write(a.store, page(raw), "C");
  if (process.platform !== "win32") write(b.store, page(invalid), "outside");
  // The receiving disk has a short alias that folding alone cannot predict.
  const otherName = "personal/人物/SECOND~1";
  write(a.store, page(otherName), "D");
  lookups.set(b.store.dirOf(otherName), b.store.dirOf(second));
  lookups.set(a.store.dirOf(second), "");
  lookups.set(b.store.dirOf(first), b.store.dirOf(second));
  try {
    await a.store.scan();
    await b.store.scan();
    if (chance(0.5)) await b.cycle();
    await a.cycle();
    if (chance(0.5)) b.restart();
    await world.settle();
    for (const m of world.machines) {
      expect(m.store.read(first)?.body).toBe("A");
      expect(m.store.read(second)?.body).toBe("B");
      expect(m.store.read(otherName)?.body).toBe("D");
      expect(m.store.read(raw.normalize())?.body).toBe("C");
      expect(m.store.row(invalid)).toBeUndefined();
      expect(m.sync.status().rejected).toEqual([]);
    }
    expect(b.store.problems().some((p) => p.path === otherName)).toBe(true);
    expect(fs.readdirSync(b.store.dirOf("personal/人物"))).not.toContain("SECOND~1");
    for (const [m, own, other] of [
      [a, first, second],
      [b, second, first],
    ] as const) {
      expect(read(m.store, page(own))).toBe(own === first ? "A" : "B");
      expect(m.store.problems().find((p) => p.path === other)?.message).toContain("only by case");
    }
    if (process.platform !== "win32") expect(read(b.store, page(invalid))).toBe("outside");

    // Somebody follows the advice while the network fails and programs stop. Both pages end up everywhere.
    lookups.clear();
    const own = b.store.dirOf(second);
    const away = pick(["personal/人物/Mother", "personal/人物/母 2"]);
    const isRenamed = chance(0.7);
    if (isRenamed) fs.renameSync(own, join(b.store.root, away));
    else fs.rmSync(own, { recursive: true });
    for (let round = 0; round < 4; round++) {
      const m = pick([a, b]);
      world.fault = () => {
        if (chance(0.3)) throw new Error("offline");
      };
      const { db } = m.store;
      const run = db.run.bind(db);
      db.run = (sql, ...params) => (chance(0.03) ? m.kill() : run(sql, ...params));
      await m.cycle().catch(() => {});
      world.fault = () => {};
      m.restart();
    }
    await world.settle();
    for (const m of world.machines) {
      expect(m.store.row(second)?.deleted).toBe(1);
      expect(read(m.store, page(first))).toBe("A");
      expect(read(m.store, page(otherName))).toBe("D");
      if (isRenamed) expect(read(m.store, page(away))).toBe("B");
      expect(m.store.problems().filter((p) => p.path !== invalid)).toEqual([]);
      expect(savedEdits(m.store)).toEqual(aside.get(m));
    }
  } finally {
    lookups.clear();
  }
}

/**
 * All machines collect from the same service, which lists only its news. People delete items, clear all of
 * them, and change their minds, while machines lose the network and crash. In the end, an item is there if
 * the service has it, unless somebody deleted it for good.
 */
async function simulateCollecting(seed: number): Promise<void> {
  const { chance, pick } = random(seed);
  const world = new World();
  for (const name of ["laptop", "desktop", "devbox"]) await world.add(name);
  const ids = ["a", "b", "c", "d"];
  const pathOf = (id: string) => `personal/feed/${id}`;
  const service = new Map<string, number>();
  let news = 0;
  const change = (id: string) => void service.set(id, ++news);
  ids.forEach(change);

  /** What `Subscriptions` does with the store. */
  const collect = ({ store }: Machine) => {
    const { db } = store;
    store.returnWanted();
    db.transaction(() => {
      if (store.takeWanted().length > 0) db.setKv("cursor", undefined);
    });
    const cursor = db.kv<number>("cursor") ?? 0;
    let last = cursor;
    for (const [id, version] of service) {
      last = Math.max(last, version);
      const path = pathOf(id);
      const known = db.get<{ version: string }>(
        "SELECT version FROM upstream WHERE path = ?",
        path,
      );
      if (version <= cursor || known?.version === String(version) || store.isHeld(path)) continue;
      const origin = { extension: "feed", source: "items" };
      store.put(path, { "index.md": `# Item ${id}\n\n${version}\n` }, { kind: "synced", origin });
      db.run("INSERT OR REPLACE INTO upstream VALUES (?, ?)", path, String(version));
    }
    db.setKv("cursor", last);
  };
  const undelete = ({ store }: Machine, path: string) => {
    if (!store.head(path)?.deleted) return;
    const last = store.lastContent(path);
    if (last) store.restore(path, last.id);
    else store.letReturn(path);
  };
  /** Runs work that can be cut off at any write, or by the network. */
  const unreliably = async (m: Machine, work: () => unknown) => {
    const { db } = m.store;
    const run = db.run.bind(db);
    // Nobody waits for the flush that runs beside the work, so an error there would end the test and not the work.
    const isBeside = (sql: string) => sql.startsWith("DELETE FROM unflushed");
    if (chance(0.3))
      db.run = (sql, ...params) =>
        !isBeside(sql) && chance(0.03) ? m.kill() : run(sql, ...params);
    const isOffline = chance(0.3);
    world.fault = () => {
      if (isOffline && chance(0.2)) throw new Unplugged();
    };
    try {
      await work();
    } catch (error) {
      const cause = error instanceof Error ? error.cause : null;
      const isExpected = [error, cause].some((e) => e instanceof Unplugged) || !db.sql.isOpen;
      if (!isExpected) throw error;
    } finally {
      world.fault = () => {};
      delete (db as Partial<typeof db>).run;
      // The store takes a failure for a problem of one resource, so it does not always throw.
      if (!db.sql.isOpen) m.restart();
    }
  };

  const readers: (() => void)[] = [];
  for (let step = 0; step < STEPS; step++) {
    const m = pick(world.machines);
    if (step % 4 === 0) readers.push(lookAway(m));
    const path = pathOf(pick(ids));
    const action = pick([
      "news",
      "collect",
      "collect",
      "sync",
      "sync",
      "delete",
      "clear",
      "undelete",
    ]);
    if (action === "news") change(pick(ids));
    else if (action === "collect") await unreliably(m, () => collect(m));
    else if (action === "sync") await unreliably(m, () => m.cycle());
    else if (action === "delete") {
      if (chance(0.5)) m.store.delete(path);
      else fs.rmSync(m.store.dirOf(path), { recursive: true, force: true });
    } else if (action === "clear") {
      await unreliably(m, () => {
        for (const item of m.store.collected({ prefix: "feed" })) {
          m.store.delete(item.path, null, { mayReturn: true });
        }
      });
    } else undelete(m, path);
    if (step % 10 === 9) {
      m.store.collectGarbage();
      await world.server.collectGarbage(Date.now() + 48 * 3600_000);
      for (const read of readers) read();
    }
    if (process.env.SIMULATION_TRACE) {
      const states = ids.map((id) => {
        const head = m.store.head(pathOf(id));
        const state = !head ? "-" : !head.deleted ? "here" : isHeld(head) ? "held" : "may return";
        return `${id} ${head?.id.slice(0, 5)} ${state}`;
      });
      console.log(`${step} ${m.name} ${action} ${path} [${states.join(", ")}]`);
    }
  }

  const settle = async () => {
    for (let round = 0; round < 2; round++) {
      await world.settle();
      world.machines.forEach(collect);
    }
    await world.settle();
  };
  const check = () => {
    const [first, ...others] = world.machines as [Machine, ...Machine[]];
    for (const m of others) expect(visible(m.store), m.name).toEqual(visible(first.store));
    for (const id of ids) {
      const path = pathOf(id);
      const heads = world.machines.map((m) => m.store.head(path)!);
      expect(new Set(heads.map((head) => head.id)).size).toBe(1);
      const text = `# Item ${id}\n\n${service.get(id)}\n`;
      const shown = isHeld(heads[0]!) ? null : text;
      expect(read(first.store, `${path}/index.md`), id).toBe(shown);
    }
    for (const { store, sync } of world.machines) {
      expect(sync.status()).toMatchObject({ unsent: 0, rejected: [] });
      expect(store.conflicted()).toEqual([]);
      expect(store.problems()).toEqual([]);
    }
  };
  await settle();
  check();
  for (const read of readers) read();
  // Whatever happened before, the last word of the user counts.
  for (const id of ids) pick(world.machines).store.delete(pathOf(id));
  ids.forEach(change);
  await settle();
  check();
  expect(world.machines[0]!.store.list("feed")).toEqual([]);
  for (const id of ids) undelete(pick(world.machines), pathOf(id));
  await settle();
  check();
  expect(world.machines[0]!.store.list("feed")).toHaveLength(ids.length);
  for (const m of world.machines) m.store.close();
}

/**
 * People add lines to the same lists, begin the same pages, and move files and folders, mostly offline.
 * The other simulation does all of this too, but its trouble leaves few chances to combine anything.
 * Returns how often additions of two devices were combined.
 */
async function simulateFolder(seed: number): Promise<number> {
  const { chance, pick } = random(seed);
  const world = new World();
  for (const name of ["laptop", "desktop", "devbox"]) await world.add(name);
  const folder = "personal/note/archive";
  const start = ["list.md", "a/one.md", "a/two.md", "a/b/three.md", "c/four.md"];
  let count = 0;
  /** A line of a list, or a paragraph. */
  const line = () => `${chance(0.3) ? "\n" : ""}<t${++count}>\n`;
  for (const file of start) write(world.machines[0]!.store, `${folder}/${file}`, `# ${file}\n`);
  for (const file of ["same/1", "same/2"])
    write(world.machines[0]!.store, `${folder}/${file}`, "equal\n");
  write(world.machines[0]!.store, `${folder}/index.md`, "---\nstatus: open\n---\n# Archive\n");
  await world.settle();
  /** In files and lines that somebody deleted. An edit elsewhere can still bring them back. */
  const mayGo = new Set<string>();

  const filesIn = (m: Machine) =>
    entriesOf(m.store.dirOf(folder))
      .map((file) => relativeTo(m.store.root, file))
      .filter((file) => !/\/(index\.md|conflicts(\/.*)?)$/.test(file));
  const change = (m: Machine) => {
    const path = (file: string) => join(m.store.root, file);
    const files = filesIn(m).filter((file) => isFile(path(file)));
    const action = pick(["add", "add", "add", "add", "begin", "move", "move", "delete", "drop"]);
    if (action === "begin") {
      const page = pick(["personal/note/monday/index.md", "personal/note/tuesday/index.md"]);
      const file = pick([page, `${folder}/new/${pick(["x", "y"])}.md`]);
      write(m.store, file, `${read(m.store, file) ?? "# Page\n"}${line()}`);
    } else if (action === "add") {
      const file = pick([...files, `${folder}/index.md`, `${folder}/list.md`]);
      const lines = (read(m.store, file) ?? "").split(/(?<=\n)/).filter(Boolean);
      // At the end, or right below the last heading.
      const top = lines.findLastIndex((l) => l.startsWith("#")) + 1;
      lines.splice(chance(0.7) ? lines.length : top, 0, line());
      write(m.store, file, lines.join(""));
    } else if (action === "move") {
      const from = pick(filesIn(m));
      if (!from) return;
      const to = `${folder}/${pick(["", "a/", "c/", "d/e/"])}${pick([basename(from), "moved", "other"])}`;
      if (fs.existsSync(path(to)) || to.startsWith(from + "/")) return;
      const above = to.split("/").slice(3, -1);
      if (above.some((_, i) => files.includes([folder, ...above.slice(0, i + 1)].join("/"))))
        return;
      fs.mkdirSync(dirname(path(to)), { recursive: true });
      fs.renameSync(path(from), path(to));
    } else if (files.length > 0) {
      const file = pick(files);
      const text = read(m.store, file)!;
      const lines = text.split(/(?<=\n)/);
      const gone = action === "delete" ? text : pick(lines);
      for (const token of tokensIn(gone)) mayGo.add(token);
      if (action === "delete") fs.rmSync(path(file));
      else write(m.store, file, lines.filter((l) => l !== gone).join(""));
    }
  };
  for (let step = 0; step < STEPS; step++) {
    const m = pick(world.machines);
    const action = pick(["change", "change", "change", "scan", "sync"]);
    if (action === "change") change(m);
    else if (action === "scan") await m.store.scan();
    else {
      const isOffline = chance(0.2);
      world.fault = () => {
        if (isOffline && chance(0.2)) throw new Unplugged();
      };
      await m.cycle().catch((error: Error) => {
        if (!(error instanceof Unplugged || error.cause instanceof Unplugged)) throw error;
        m.restart();
      });
      world.fault = () => {};
    }
  }
  await world.settle();

  const [first, ...others] = world.machines as [Machine, ...Machine[]];
  const expected = visible(first.store);
  for (const m of others) expect(visible(m.store), m.name).toEqual(expected);
  const all = tokensIn(Object.values(expected).join("\n"));
  const written = Array.from({ length: count }, (_, i) => `<t${i + 1}>`);
  expect(written.filter((token) => !mayGo.has(token) && !all.includes(token))).toEqual([]);
  for (const [file, text] of Object.entries(expected)) {
    const here = tokensIn(text);
    expect(new Set(here).size, `twice in ${file}`).toBe(here.length);
  }
  const notices = world.machines.flatMap((m) => m.store.notices());
  for (const m of world.machines) m.store.close();
  return notices.filter((n) => n.kind === "both-added").length;
}

const BATCH = 10;

export function runSimulationShard(shard: number, shards: number): void {
  const size = Math.ceil(RUNS / shards);
  const start = FIRST_SEED + shard * size;
  const end = Math.min(FIRST_SEED + RUNS, start + size);
  if (start >= end) {
    test.skip("no seeds in this shard", () => {});
    return;
  }
  for (let first = start; first < end; first += BATCH) {
    for (const [what, run] of [
      ["machines converge without losing edits", simulate],
      ["collected items stay away or return as the user wants", simulateCollecting],
    ] as const) {
      // Half a minute on Windows in CI, and twice that when the computer there is busy.
      test(`${what}, seeds from ${first}`, { timeout: 180_000 }, async () => {
        for (let seed = first; seed < Math.min(first + BATCH, end); seed++) {
          try {
            await run(seed);
          } catch (error) {
            throw new Error(`Seed ${seed}: ${(error as Error).message}`, { cause: error });
          }
        }
      });
    }
    const last = Math.min(first + BATCH, end);
    test(
      `edits follow moves and additions stay, seeds from ${first}`,
      { timeout: 180_000 },
      async () => {
        let combined = 0;
        for (let seed = first; seed < last; seed++) {
          try {
            combined += await simulateFolder(seed);
          } catch (error) {
            throw new Error(`Seed ${seed}: ${(error as Error).message}`, { cause: error });
          }
        }
        if (last - first === BATCH) expect(combined).toBeGreaterThan(0);
      },
    );
  }
}
