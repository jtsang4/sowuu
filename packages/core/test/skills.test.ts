import * as fs from "node:fs";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { isResourcePath, isSpaceName } from "../src/names.ts";
import type { Core } from "../src/core.ts";
import { eventually, files, read, savedEdits, startCore, tempDir, write } from "./helpers.ts";

const NAME = "bookmarks";
const FILE = `skills/${NAME}/SKILL.md`;
const SCRIPT = `skills/${NAME}/scripts/count.ts`;
const skill = (description: string, name = NAME) =>
  `---\nname: ${name}\ndescription: ${description}\n---\n# Bookmarks\n`;

function bookmarks(dir: string, extra: object = {}): string {
  const place = join(dir, NAME);
  files(place, {
    "package.json": {
      name: NAME,
      version: "1.0.0",
      sowuu: {
        title: "Bookmarks",
        api: 1,
        types: "types.ts",
        skill: "skill",
        owns: ["bookmark"],
        ...extra,
      },
    },
    "types.ts": `import { defineTypes } from "@sowuu/sdk";
      export default defineTypes((ctx) => ctx.type({ id: "bookmark", title: "Bookmark" }));`,
    "skill/SKILL.md": skill("Pages to read"),
    "skill/scripts/count.ts": `import { defineScript } from "@sowuu/sdk/script";
      import { word } from "../../shared.ts";
      export default defineScript({ description: word, run() {} });`,
    "shared.ts": 'export const word = "Counts";',
  });
  return place;
}

async function install(core: Core, source: string) {
  return core.installExtension(await core.inspectExtension({ source }));
}
const pathOf = (core: Core, file: string) => join(core.store.root, file);

test("a skill is there while its extension is on, and lists lead to it", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop", { builtinDir: join(dir, "none") });
  write(core.store, "personal/bookmark/a/index.md", "# A\n");
  write(core.store, "personal/note/b/index.md", "# B\n");
  await core.scan();
  const source = bookmarks(dir);
  const plan = await core.inspectExtension({ source });
  expect(plan.skill).toBe("Pages to read");
  await core.installExtension(plan);

  expect(read(core.store, FILE)).toBe(skill("Pages to read"));
  expect(read(core.store, SCRIPT)).toContain("defineScript");
  // Only the skill is copied, not the package.
  expect(fs.existsSync(pathOf(core, `skills/${NAME}/shared.ts`))).toBe(false);
  expect(await core.skills()).toMatchObject([
    { id: NAME, title: "Bookmarks", files: ["SKILL.md", "scripts/count.ts"] },
  ]);
  expect(core.readSkill({ id: NAME })).toContain("# Bookmarks");
  expect(core.readSkill({ id: NAME, file: "../package.json" })).toBeNull();
  expect(read(core.store, "personal/bookmark/LIST.md")).toContain(
    "How to work with these: [bookmarks](../../skills/bookmarks/SKILL.md)",
  );
  expect(read(core.store, "personal/note/LIST.md")).not.toContain("How to work");

  fs.writeFileSync(join(source, "skill/SKILL.md"), skill("Newer"));
  fs.rmSync(join(source, "skill/scripts"), { recursive: true });
  await core.reloadExtension({ id: NAME });
  expect(read(core.store, FILE)).toBe(skill("Newer"));
  expect(fs.existsSync(pathOf(core, `skills/${NAME}/scripts`))).toBe(false);

  await core.removeExtension({ id: NAME });
  expect(fs.existsSync(pathOf(core, "skills"))).toBe(false);
  expect(read(core.store, "personal/bookmark/LIST.md")).not.toContain("How to work");
  // It was never content, and nothing about it was an edit of the user.
  expect(core.list({}).map((r) => r.type)).toEqual(["note", "bookmark"]);
  expect(savedEdits(core.store)).toEqual({});
  expect(core.status().problems).toEqual([]);
});

test("edits of a skill are kept aside, and what others put there stays but is reported", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop", { builtinDir: join(dir, "none") });
  await install(core, bookmarks(dir));
  // Like an agent that wants to improve it, and one that puts its own next to it.
  write(core.store, FILE, "my own words\n");
  write(core.store, "skills/mine/references/x.md", "mine\n");
  write(core.store, "skills/bookmarks/extra.md", "extra\n");
  await eventually(() => {
    expect(read(core.store, FILE)).toBe(skill("Pages to read"));
    expect(core.status().problems.map((p) => p.path)).toEqual([
      "skills/bookmarks/extra.md",
      "skills/mine",
    ]);
  });
  expect(Object.values(savedEdits(core.store))).toEqual(["my own words\n"]);
  expect(read(core.store, "skills/mine/references/x.md")).toBe("mine\n");
  expect(core.list({})).toEqual([]);

  // A deleted one comes back, without a notice.
  fs.rmSync(pathOf(core, `skills/${NAME}/scripts`), { recursive: true });
  await eventually(() => expect(read(core.store, SCRIPT)).toContain("defineScript"));
  expect(Object.values(savedEdits(core.store))).toHaveLength(1);

  await core.removeExtension({ id: NAME });
  expect(fs.readdirSync(pathOf(core, `skills/${NAME}`))).toEqual(["extra.md"]);
});

test.skipIf(process.platform === "win32")("nothing is written through a link", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop", { builtinDir: join(dir, "none") });
  fs.mkdirSync(join(dir, "outside"));
  fs.symlinkSync(join(dir, "outside"), pathOf(core, "skills"));
  await install(core, bookmarks(dir));
  expect(fs.readdirSync(join(dir, "outside"))).toEqual([]);

  fs.rmSync(pathOf(core, "skills"));
  files(core.store.root, { [`skills/${NAME}/keep.md`]: "keep" });
  fs.symlinkSync(join(dir, "outside"), pathOf(core, `skills/${NAME}/scripts`));
  await core.reloadExtension({ id: NAME });
  await eventually(() => expect(read(core.store, SCRIPT)).toContain("defineScript"));
  expect(fs.readdirSync(join(dir, "outside"))).toEqual([]);
});

test("skills is no space, so nothing there can sync or be written as content", async () => {
  expect(isSpaceName("skills")).toBe(false);
  expect(isResourcePath("skills/todo/references")).toBe(false);
  expect(isResourcePath("personal/skills/a")).toBe(true);
  const dir = tempDir();
  const core = await startCore(dir, "laptop", { builtinDir: join(dir, "none") });
  const uri = "sowuu://skills/todo/references";
  expect(() => core.write({ uri, files: { "index.md": "x" } })).toThrow(
    "Not a valid resource path",
  );
  write(core.store, "skills/todo/references/index.md", "x");
  await core.scan();
  expect(core.list({})).toEqual([]);
});

test("a script is compiled only when the file that one sees is the one of the extension", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop", { builtinDir: join(dir, "none") });
  const source = bookmarks(dir);
  await install(core, source);
  const copy = pathOf(core, SCRIPT);

  // A file beside the skill can be imported. The package has it, and the copy does not.
  const { id, bundle } = await core.openScript({ file: copy });
  expect(id).toBe(NAME);
  expect(fs.readFileSync(bundle, "utf8")).toContain("Counts");
  expect((await core.openScript({ file: join(source, "skill/scripts/count.ts") })).id).toBe(NAME);

  // Another file that changed is enough, since the script may use it.
  fs.writeFileSync(pathOf(core, FILE), "changed");
  await expect(core.openScript({ file: copy })).rejects.toThrow("Somebody had changed SKILL.md");
  expect(read(core.store, FILE)).toBe(skill("Pages to read"));
  await core.openScript({ file: copy });

  const foreign = pathOf(core, `skills/${NAME}/scripts/other.ts`);
  fs.writeFileSync(foreign, "export default 1;");
  await expect(core.openScript({ file: foreign })).rejects.toThrow("is not a part of the skill");
  await expect(core.openScript({ file: join(source, "shared.ts") })).rejects.toThrow(
    "does not belong to the skill of an extension",
  );
});

test("a script gets answers as its extension, and only those that it may ask for", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop", { builtinDir: join(dir, "none") });
  const settings = { most: { type: "number", default: 5 } };
  await install(core, bookmarks(dir, { settings }));
  await core.setSecret({ extension: NAME, name: "token", value: "t0ken" });
  await core.setSecret({ extension: "other", name: "token", value: "secret" }).catch(() => {});
  const ask = (method: "secret" | "setting", params: string) =>
    core.answerScript({ id: NAME, method, params });
  expect(await ask("secret", "token")).toBe("t0ken");
  expect(await ask("secret", "absent")).toBeUndefined();
  expect(await ask("setting", "most")).toBe(5);
  expect(() => ask("setting", "none")).toThrow('no setting "none"');
  expect(() => ask("log" as never, "x")).toThrow("Unknown method");
});

test("a skill that agents could not use is refused before the installation", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop", { builtinDir: join(dir, "none") });
  const source = bookmarks(dir);
  const inspect = () => core.inspectExtension({ source });
  const file = join(source, "skill/SKILL.md");
  fs.writeFileSync(file, skill("Pages", "other"));
  await expect(inspect()).rejects.toThrow("needs `name: bookmarks`");
  fs.writeFileSync(file, "# Without frontmatter\n");
  await expect(inspect()).rejects.toThrow("needs `name: bookmarks`");
  fs.writeFileSync(file, `---\nname: ${NAME}\n---\n`);
  await expect(inspect()).rejects.toThrow("needs a `description`");
  fs.rmSync(file);
  await expect(inspect()).rejects.toThrow("has no SKILL.md in skill");
});

test("attachments of a resource can be read as text, and written as anything", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop", { builtinDir: join(dir, "none") });
  const uri = "sowuu://personal/note/a";
  const picture = { base64: Buffer.from([0x89, 0x50, 0, 1]).toString("base64") };
  core.write({ uri, files: { "index.md": "# A\n", "notes/b.md": "B\n", "files/c.png": picture } });
  expect(core.readFile({ uri, file: "notes/b.md" })).toBe("B\n");
  expect(core.readFile({ uri, file: "files/c.png" })).toBeNull();
  expect(core.readFile({ uri, file: "none" })).toBeNull();
  expect([...fs.readFileSync(pathOf(core, "personal/note/a/files/c.png"))]).toEqual([
    0x89, 0x50, 0, 1,
  ]);
});
