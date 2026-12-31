import * as fs from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vite-plus/test";
import { placeOf, prefixAt, shown, uriAt, urisIn, valueAt } from "../src/places.ts";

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
    task,
    `${task}/#part`,
  ]) {
    expect(uriAt(root, text)).toBe(task);
  }
  // What was deleted has no directory any more.
  expect(uriAt(root, join(root, "personal/todo/gone"))).toBe("sowuu://personal/todo/gone");
  for (const text of ["k3f9x2", "personal/todo/k3f9x2", root, join(root, "personal/todo"), "", "/"])
    expect(uriAt(root, text)).toBeNull();
  expect(uriAt(root, join(root, "skills/todo/scripts"))).toBeNull();
  expect(uriAt(root, join(root, "personal/todo/k3f9x2/notes/a.md"))).toBeNull();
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
  expect(prefixAt(root, "agent-session/codex/")).toBe("agent-session/codex");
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
