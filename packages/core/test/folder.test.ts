import * as fs from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, onTestFinished, test } from "vite-plus/test";
import { sharedNameOf, namesOfFolder } from "../src/folder.ts";

test("a folder has the same name on every device and in every worktree", () => {
  const dir = fs.mkdtempSync(join(tmpdir(), "sowuu-folder-"));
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
    expect(sharedNameOf(join(dir, place))).toBe("team/shop");
  const shop = join(dir, "shop");
  expect(namesOfFolder(shop)).toEqual([...new Set(["team/shop", shop, fs.realpathSync(shop)])]);
  write("other/.git/config", remote("git@example.org:group/team/other.git"));
  expect(sharedNameOf(join(dir, "other"))).toBe("team/other");
  // A worktree can say where it belongs from its own place, or belong to a repository without files.
  write("near/.git", "gitdir: ../shop/.git/worktrees/near\n");
  expect(sharedNameOf(join(dir, "near"))).toBe("team/shop");
  write("bare.git/config", remote("https://example.org/team/bare"));
  write("tree2/.git", `gitdir: ${dir}/bare.git/worktrees/tree2\n`);
  expect(sharedNameOf(join(dir, "tree2"))).toBe("team/bare");
  write("shop/worktrees/part/.git", "gitdir: ../../.git/modules/worktrees/part\n");
  write("shop/.git/modules/worktrees/part/config", remote("https://example.org/team/part"));
  expect(sharedNameOf(join(dir, "shop/worktrees/part"))).toBe("team/part");
});

test("without a repository, the name of a folder is its path", () => {
  expect(sharedNameOf(join(homedir(), "work-x/shop"))).toBe("~/work-x/shop");
  expect(sharedNameOf(homedir())).toBe("~");
  expect(sharedNameOf("/srv/shop-x")).toBe("/srv/shop-x");
  expect(sharedNameOf("/tmp/abc/def")).toBe("/tmp");
  expect(sharedNameOf(join(tmpdir(), "x-y-z"))).toBe("/tmp");
  expect(sharedNameOf(join(homedir(), "Chats/2026-12-01/some-title"))).toBe("~/Chats");
  // Asked for one of them, nobody means all the others.
  const day = "Chats/2026-12-01/some-title";
  expect(namesOfFolder(join(homedir(), day))).toEqual([join(homedir(), day), `~/${day}`]);
  expect(namesOfFolder("/tmp")).not.toContain("/tmp");
  expect(sharedNameOf("/gone", "ssh://git@example.org:22/team/shop.git")).toBe("team/shop");
});

test("the name of a folder never has a password", () => {
  for (const address of [
    "https://me:se@cret@example.org/team/shop.git",
    "https://me:p#ss@example.org/team/shop.git",
    "https://example.org/team/shop?token=secret",
  ])
    expect(sharedNameOf("/gone", address)).toBe("team/shop");
  for (const address of [
    "s3://key:secret@bucket/shop",
    "s3://key:sec/ret@bucket/team/shop",
    "https://me:a/bb/cc#x@example.org/team/shop",
    "https://example.org",
  ])
    expect(sharedNameOf("/gone", address)).toBe("/gone");
});
