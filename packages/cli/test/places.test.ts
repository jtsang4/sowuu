import * as fs from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { shortPath } from "@sowuu/sdk";
import { afterAll, expect, onTestFinished, test } from "vite-plus/test";
import { nearby, pathIn, placeOf, prefixAt, shown, uriAt, urisIn, valueAt } from "../src/places.ts";
import { addressFor } from "../src/script.ts";

const dir = fs.mkdtempSync(join(tmpdir(), "sowuu-places-"));
const root = join(dir, "My context");
const task = "sowuu://personal/todo/k3f9x2";
fs.mkdirSync(join(root, "personal/todo/k3f9x2"), { recursive: true });
afterAll(() => fs.rmSync(dir, { recursive: true }));

test("content is meant by its directory, its index.md, or a link", () => {
  for (const text of [
    join(root, "personal/todo/k3f9x2"),
    `${join(root, "personal/todo/k3f9x2")}/`,
    join(root, "personal/todo/k3f9x2/index.md"),
    "todo/k3f9x2",
    "personal/todo/k3f9x2",
    "todo/k3f9x2/index.md",
    "personal/todo/k3f9x2/index.md",
    task,
    `${task}/index.md#part`,
    `${task}/#part`,
  ]) {
    expect(uriAt(root, text)).toBe(task);
  }
  // What was deleted has no directory any more.
  expect(uriAt(root, join(root, "personal/todo/gone"))).toBe("sowuu://personal/todo/gone");
  for (const text of ["k3f9x2", root, join(root, "personal/todo"), "", "/"])
    expect(uriAt(root, text)).toBeNull();
  expect(uriAt(root, join(root, "skills/todo/scripts"))).toBeNull();
  expect(uriAt(root, join(root, "personal/妈妈 1/Roof #2"))).toBe(
    "sowuu://personal/%E5%A6%88%E5%A6%88%201/Roof%20%232",
  );
});

test("a short address means the same whatever exists, so that a command given twice stays with it", () => {
  const here = process.cwd();
  onTestFinished(() => process.chdir(here));
  const draft = "sowuu://personal/draft/todo/k3f9x2";
  const at = (path: string) => fs.mkdirSync(join(dir, path), { recursive: true });
  at("My context/personal/draft/todo/k3f9x2");
  process.chdir(join(root, "personal/draft"));
  expect(uriAt(root, "todo/k3f9x2")).toBe(draft);
  fs.rmSync("todo", { recursive: true });
  expect(uriAt(root, "todo/k3f9x2")).toBe(draft);
  expect(pathIn(root, "todo/k3f9x2/a b.md")).toBe("personal/draft/todo/k3f9x2/a b.md");
  expect(uriAt(root, "personal/todo/k3f9x2")).toBe(task);
  process.chdir(root);
  expect(uriAt(root, "log/sea/boat")).toBe("sowuu://personal/log/sea/boat");
  expect(pathIn(root, "log/sea/boat/A #1.md")).toBe("personal/log/sea/boat/A #1.md");

  // A real directory elsewhere is what somebody means, and it is no content. A type is never a directory there.
  at("project/todo/k3f9x2");
  process.chdir(join(dir, "project"));
  expect(uriAt(root, "todo/k3f9x2")).toBeNull();
  expect(prefixAt(root, "todo")).toBe("todo");
  expect(() => prefixAt(root, "./todo")).toThrow("is not in the context directory");
  // In a path, # belongs to the name, and not to one that is similar.
  at("My context/personal/todo/k3f9x2#old");
  for (const text of [join(root, "personal/todo/k3f9x2#old"), "todo/k3f9x2#old"])
    expect(uriAt(root, text)).toBe("sowuu://personal/todo/k3f9x2%23old");
  expect(uriAt(root, "家人/妈妈 100%")).toBe(
    "sowuu://personal/%E5%AE%B6%E4%BA%BA/%E5%A6%88%E5%A6%88%20100%25",
  );
  expect(prefixAt(root, "家人")).toBe("家人");
  expect(prefixAt(root, "家人/妈妈 #2/")).toBe("personal/家人/妈妈 #2");
});

test("what is not there is answered with what has the same ID or nearly so", () => {
  const plan = "sowuu://personal/note/plan";
  fs.mkdirSync(join(root, "personal/note/plan"), { recursive: true });
  fs.writeFileSync(join(root, "personal/note/plan/index.md"), "# Plan");
  for (const text of ["plan", "todo/plan", "personal/note/plna", "personal/todo/k3f9x2/note/plan"])
    expect(nearby(root, text)).toBe(`Did you mean ${plan}?`);
  expect(nearby(root, "personal/note/boat")).toBe("See `sowuu ls personal/note`");
});

test("a home directory is found also where no shell has replaced it", () => {
  const context = join(homedir(), "some context");
  expect(uriAt(context, "~/some context/personal/note/plan")).toBe("sowuu://personal/note/plan");
});

test.skipIf(process.platform === "win32")("a link to the context leads to the same content", () => {
  const link = join(dir, "link");
  fs.symlinkSync(root, link);
  for (const [from, to] of [
    [root, link],
    [link, root],
  ] as const) {
    expect(uriAt(from, join(to, "personal/todo/k3f9x2"))).toBe(task);
    expect(uriAt(from, join(to, "personal/todo/gone"))).toBe("sowuu://personal/todo/gone");
  }
});

test("a part of the context is a type or a directory", () => {
  expect(prefixAt(root, "todo")).toBe("todo");
  expect(prefixAt(root, "agent-session/codex/")).toBe("personal/agent-session/codex");
});

test("shortPath turns short context paths into personal/... and leaves explicit or unsafe paths alone", () => {
  expect(shortPath("note/plan")).toBe("personal/note/plan");
  expect(shortPath("personal/note/plan/")).toBe("personal/note/plan");
  expect(shortPath("note/kin/陈家/陈冬.md")).toBe("personal/note/kin/陈家/陈冬.md");
  for (const bad of [
    "plan",
    "/abs/note/plan",
    "./note/plan",
    "../note/plan",
    "~/sowuu/personal/note/plan",
    "C:\\context\\note\\plan",
    "sowuu://personal/note/plan",
    "note/../secret",
    "note//plan",
  ]) {
    expect(shortPath(bad), bad).toBeNull();
  }
  expect(prefixAt(root, "note/plan/index.md")).toBe("personal/note/plan");
  expect(prefixAt(root, "sowuu://personal/todo")).toBe("personal/todo");
  expect(prefixAt(root, join(root, "personal/todo"))).toBe("personal/todo");
  expect(prefixAt(root, root)).toBe("");
  expect(() => prefixAt(root, dir)).toThrow("is not in the context directory");
});

test("only a value that is a path of content becomes an address", () => {
  expect(valueAt(root, join(root, "personal/todo/k3f9x2"))).toBe(task);
  for (const text of ["open", "acme/shop", "~/notes", dir]) expect(valueAt(root, text)).toBe(text);
});

test("what is printed can go into the next command, and only the path at the start of a line", () => {
  const place = placeOf(root, task);
  expect(place).toMatch(/^".*\/My context\/personal\/todo\/k3f9x2"$/);
  // As with `task=$(sowuu run …)`.
  expect([uriAt(root, place), valueAt(root, place)]).toEqual([task, task]);
  expect(prefixAt(root, `"${root}/personal/todo"`)).toBe("personal/todo");
  expect(shown(join(dir, "plain"))).not.toContain('"');
  // Whoever typed it with quotes gets it back with one pair of them.
  expect(shown('"a b"')).toBe('"a b"');
  const lines = [`${place}  A task`, `    ${place}`, "Nothing", `${task}  Older`, "/etc/hosts  x"];
  expect(urisIn(root, lines.join("\n"))).toEqual([task, task]);
});

test("links, file paths and pipelines carry punctuation literally", () => {
  const raw = "personal/人%/It's $5 #3";
  const uri = "sowuu://personal/%E4%BA%BA%25/It%27s%20%245%20%233";
  const place = placeOf(root, uri);
  expect(urisIn(root, place + "  Checking")).toEqual([uri]);
  expect(uriAt(root, uri + "#fragment")).toBe(uri);
  expect(uriAt(root, join(root, raw))).toBe(uri);
  expect(prefixAt(root, uri)).toBe(raw);
  expect(addressFor("--person", { type: "resource", of: "人%" }, join(root, raw), root)).toBe(uri);
  expect(urisIn(root, "sowuu://personal/人%2Fbad/id")).toEqual([]);
  // A file in it, also from a system that writes an accent as a letter of its own.
  const file = `${raw}/Été #1.md`;
  for (const form of ["NFC", "NFD"]) {
    const name = encodeURIComponent("Été #1.md".normalize(form));
    expect(pathIn(root, `${uri}/${name}`)).toBe(file);
    expect(pathIn(root, join(root, file.normalize(form)))).toBe(file);
  }
});
