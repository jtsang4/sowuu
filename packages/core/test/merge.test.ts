import { expect, test } from "vite-plus/test";
import { parse, update } from "../src/document.ts";
import { fileMoves, mergeDocument, mergeText } from "../src/merge.ts";

test("a move pairs unique vanished and new files, even when only the changed paths are known", () => {
  const file = (path: string, hash: string) => ({ path, hash, size: hash.length });
  const gone = [
    file("Draft/17 Gate.md", "gate"),
    file("Mill", "mill"),
    file("old/index.md", "page"),
  ];
  const added = [
    file("Final/17 Gate.md", "gate"),
    file("mill", "mill"),
    file("new/index.md", "page"),
  ];
  const stayed = file("copy", "gate");
  const expected = new Map(gone.map((f, i) => [f.path, added[i]!.path]));
  expect(fileMoves(gone, added)).toEqual(expected);
  expect(fileMoves([...gone, stayed], [...added, stayed])).toEqual(expected);
});

test("a copy, a replacement, empty files and ambiguous pairs do not establish a move", () => {
  const entries = (files: Record<string, string>) =>
    Object.entries(files).map(([path, hash]) => ({ path, hash, size: hash.length }));
  const before = entries({
    a: "same",
    b: "same",
    c: "two",
    blank: "",
    "index.md": "home",
    original: "copy",
    edited: "old",
    replace: "taken",
    gone: "new",
  });
  const after = entries({
    d: "same",
    e: "two",
    f: "two",
    empty: "",
    page: "home",
    original: "copy",
    duplicate: "copy",
    edited: "changed",
    elsewhere: "old",
    replace: "new",
  });
  expect(fileMoves(before, after)).toEqual(new Map());
  expect(fileMoves(after, before)).toEqual(new Map());
});

const base =
  "---\ntitle: Fix login # keep me\nstatus: open\ntags: [a, b]\n---\none\ntwo\nthree\nfour\n";

test("fields merge separately and the last writer wins only on the same field", () => {
  const ours = base
    .replace("status: open", "status: done\nassignee: me")
    .replace("[a, b]", "[b, c]");
  const theirs = base.replace("status: open", "status: doing").replace("[a, b]", "[a, b, d]");
  const merged = mergeDocument(base, ours, theirs)!;
  expect(merged).toContain("# keep me");
  expect(merged).toMatch(/status: done/);
  expect(merged).toMatch(/assignee: me/);
  expect(merged).toContain("tags: [ b, d, c ]");
});

test("separate body changes merge and overlapping ones do not", () => {
  expect(mergeText("one\ntwo\nthree\n", "ONE\ntwo\nthree\n", "one\ntwo\nTHREE\n")).toBe(
    "ONE\ntwo\nTHREE\n",
  );
  expect(mergeText("one\ntwo\n", "ONE\ntwo\n", "Uno\ntwo\n")).toBeNull();
});

test("updating fields keeps the rest of the file", () => {
  // The code of an extension can leave a field undefined, and does not mean to remove it.
  const absent = { title: undefined } as object;
  expect(update(base, { status: "done", tags: null, ...absent })).toBe(
    "---\ntitle: Fix login # keep me\nstatus: done\n---\none\ntwo\nthree\nfour\n",
  );
});

test("two updates of an extension do not mix", () => {
  const row = (version: string, commit: string, enabled = true) =>
    `---\nenabled: ${enabled}\ninstalled:\n  spec: git:https://example.com/x.git\n  version: ${version}\n  commit: ${commit}\n---\n`;
  const merged = mergeDocument(row("1", "a"), row("2", "b"), row("1", "c", false));
  expect(merged).toBe(row("2", "b", false));
});

test("a merge keeps comments, and values as they are written", () => {
  const before = "---\nstatus: open\n---\ntext\n";
  const theirs = before.replace("open", "doing");
  const extra = "version: 1.10\nphone: 0123456789\norder: 12345678901234567890";
  const ours = before.replace("open", `open\n# Ask before closing this\n${extra}`);
  const merged = mergeDocument(before, ours, theirs)!;
  expect(merged).toContain("status: doing");
  expect(merged).toContain("# Ask before closing this");
  for (const line of extra.split("\n")) expect(merged).toContain(line);
  expect(update(ours, { phone: "0123" })).toContain('phone: "0123"');
});

test("frontmatter with references cannot break a merge or a scan", () => {
  const before = "---\na: 1\nb: 2\n---\none\n\ntwo\n";
  const ours = before.replace("a: 1", "z: &x [1]\na: *x");
  const theirs = before.replace("b: 2", "b: 3").replace("two", "2");
  const merged = mergeDocument(before, ours, theirs);
  expect(merged === null || merged.includes("*x")).toBe(true);
  const levels = Array.from(
    { length: 12 },
    (_, i) => `l${i + 1}: &l${i + 1} [*l${i}, *l${i}, *l${i}]`,
  );
  const endless = `---\nl0: &l0 [x, x, x]\n${levels.join("\n")}\n---\ntext\n`;
  expect(parse(endless).body).toContain("text");
});

test("only a line of its own ends the frontmatter", () => {
  const text = "---\ntitle: Plan ---\nnote: |\n  one\n  ---\n  two\nstatus: open\n---\nbody\n---\n";
  expect(update(text, { status: "done" })).toBe(text.replace("open", "done"));
  expect(parse("---\n---\nbody\n---\n")).toEqual({ meta: {}, body: "body\n---\n" });
});

test("a list in another order stays so when another field changes elsewhere", () => {
  const text = (steps: string, status: string) =>
    `---\nsteps: [${steps}]\nstatus: ${status}\n---\nx\n`;
  const merged = mergeDocument(text("a, b", "open"), text("b, a", "open"), text("a, b", "done"));
  expect(merged).toBe(text("b, a", "done").replace("[b, a]", "[ b, a ]"));
});
