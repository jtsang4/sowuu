import { expect, test } from "vite-plus/test";
import { update } from "../src/document.ts";
import { mergeDocument, mergeText } from "../src/merge.ts";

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
  expect(merged).toMatch(/tags:\n  - b\n  - d\n  - c\n/);
});

test("separate body changes merge and overlapping ones do not", () => {
  expect(mergeText("one\ntwo\nthree\n", "ONE\ntwo\nthree\n", "one\ntwo\nTHREE\n")).toBe(
    "ONE\ntwo\nTHREE\n",
  );
  expect(mergeText("one\ntwo\n", "ONE\ntwo\n", "Uno\ntwo\n")).toBeNull();
});

test("updating fields keeps the rest of the file", () => {
  expect(update(base, { status: "done", tags: null })).toBe(
    "---\ntitle: Fix login # keep me\nstatus: done\n---\none\ntwo\nthree\nfour\n",
  );
});

test("two updates of an extension do not mix", () => {
  const row = (version: string, commit: string, enabled = true) =>
    `---\nenabled: ${enabled}\ninstalled:\n  spec: git:https://example.com/x.git\n  version: ${version}\n  commit: ${commit}\n---\n`;
  const merged = mergeDocument(row("1", "a"), row("2", "b"), row("1", "c", false));
  expect(merged).toBe(row("2", "b", false));
});
