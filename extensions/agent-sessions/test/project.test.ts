import * as fs from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, onTestFinished, test } from "vite-plus/test";
import { projectOf } from "../src/project.ts";

test("a project is the same on every device and in every worktree", () => {
  const dir = fs.mkdtempSync(join(tmpdir(), "sowuu-project-"));
  onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (path: string, text: string) => {
    fs.mkdirSync(dirname(join(dir, path)), { recursive: true });
    fs.writeFileSync(join(dir, path), text);
  };
  const remote = (url: string) =>
    `[core]\n\tbare = false\n[remote "other"]\n\turl = x/y\n[remote "origin"]\n\tfetch = +refs\n\turl = ${url}\n[branch "main"]\n`;
  write("shop/.git/config", remote("https://me:secret@example.org/team/shop.git"));
  write("tree/.git", `gitdir: ${dir}/shop/.git/worktrees/tree\n`);
  write("shop/packages/web/x", "");
  for (const place of ["shop", "shop/packages/web", "tree", "shop/gone/for/long"])
    expect(projectOf(join(dir, place))).toBe("team/shop");
  write("other/.git/config", remote("git@example.org:group/team/other.git"));
  expect(projectOf(join(dir, "other"))).toBe("team/other");
  // A worktree can say where it belongs from its own place, or belong to a repository without files.
  write("near/.git", "gitdir: ../shop/.git/worktrees/near\n");
  expect(projectOf(join(dir, "near"))).toBe("team/shop");
  write("bare.git/config", remote("https://example.org/team/bare"));
  write("tree2/.git", `gitdir: ${dir}/bare.git/worktrees/tree2\n`);
  expect(projectOf(join(dir, "tree2"))).toBe("team/bare");
  write("shop/worktrees/part/.git", "gitdir: ../../.git/modules/worktrees/part\n");
  write("shop/.git/modules/worktrees/part/config", remote("https://example.org/team/part"));
  expect(projectOf(join(dir, "shop/worktrees/part"))).toBe("team/part");
});

test("without a repository, a project is where its directory is", () => {
  expect(projectOf(join(homedir(), "work-x/shop"))).toBe("~/work-x/shop");
  expect(projectOf(homedir())).toBe("~");
  expect(projectOf("/srv/shop-x")).toBe("/srv/shop-x");
  expect(projectOf("/tmp/abc/def")).toBe("/tmp");
  expect(projectOf(join(tmpdir(), "x-y-z"))).toBe("/tmp");
  expect(projectOf(join(homedir(), "Chats/2026-12-01/some-title"))).toBe("~/Chats");
  expect(projectOf("/gone", "ssh://git@example.org:22/team/shop.git")).toBe("team/shop");
  expect(projectOf(null)).toBeNull();
});

test("a project never has a password", () => {
  for (const address of [
    "https://me:se@cret@example.org/team/shop.git",
    "https://me:p#ss@example.org/team/shop.git",
    "https://example.org/team/shop?token=secret",
  ])
    expect(projectOf("/gone", address)).toBe("team/shop");
  for (const address of [
    "s3://key:secret@bucket/shop",
    "s3://key:sec/ret@bucket/team/shop",
    "https://me:a/bb/cc#x@example.org/team/shop",
    "https://example.org",
  ])
    expect(projectOf("/gone", address)).toBe("/gone");
});
