import * as fs from "node:fs";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import type { Outcome } from "@sowuu/sdk/script";
import type { Latest } from "../src/extensions/perform.ts";
import { isResourcePath, isSpaceName, pathOf as pathOfUri } from "../src/names.ts";
import type { Core } from "../src/core.ts";
import { eventually, files, read, savedEdits, startCore, tempDir, write } from "./helpers.ts";

const NAME = "bookmarks";
const FILE = `skills/${NAME}/SKILL.md`;
const SCRIPT = `skills/${NAME}/scripts/count.ts`;
const skill = (description: string, name = NAME) =>
  `---\nname: ${name}\ndescription: ${description}\n---\n# Bookmarks\n`;

function bookmarks(dir: string, extra: object = {}, name = NAME): string {
  const place = join(dir, name);
  files(place, {
    "package.json": {
      name,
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
    "skill/SKILL.md": skill("Pages to read", name),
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

test("a skill is away while its extension is turned off", async () => {
  const dir = tempDir();
  bookmarks(join(dir, "builtin"));
  const core = await startCore(dir, "laptop", { builtinDir: join(dir, "builtin") });
  await eventually(() => expect(read(core.store, FILE)).toBe(skill("Pages to read")));
  await core.enableExtension({ id: NAME, enabled: false });
  await eventually(() => expect(fs.existsSync(pathOf(core, "skills"))).toBe(false));
  await expect(core.openScript({ file: pathOf(core, SCRIPT) })).rejects.toThrow();
  await core.enableExtension({ id: NAME, enabled: true });
  await eventually(() => expect(read(core.store, SCRIPT)).toContain("defineScript"));
});

test("skills omit instructions for extensions that are turned off", async () => {
  const dir = tempDir();
  const builtin = join(import.meta.dirname, "../../../extensions");
  const core = await startCore(dir, "laptop", { builtinDir: builtin });
  await core.extensions.started();
  await eventually(() =>
    expect(read(core.store, "skills/routines/SKILL.md")).toContain("questions/go-on"),
  );
  expect(read(core.store, "skills/routines/SKILL.md")).not.toContain("<!-- ");

  await core.enableExtension({ id: "questions", enabled: false });
  await eventually(() =>
    expect(read(core.store, "skills/routines/SKILL.md")).not.toContain("questions/go-on"),
  );
  const withoutQuestions = read(core.store, "skills/routines/SKILL.md");
  expect(withoutQuestions).not.toContain("questions");
  expect(withoutQuestions).not.toContain("<!-- ");
  expect(withoutQuestions).not.toContain("\n\n\n");
  expect(withoutQuestions).toContain("and any open decisions.");
  expect(savedEdits(core.store)).toEqual({});
  // Scripts in the skill still pass the integrity check after conditional rendering.
  expect((await core.openScript({ file: pathOf(core, "skills/routines/scripts/add.ts") })).id).toBe(
    "routines",
  );

  await core.enableExtension({ id: "questions", enabled: true });
  await eventually(() =>
    expect(read(core.store, "skills/routines/SKILL.md")).toContain("questions/go-on"),
  );

  // An unclosed marker never silently swallows following text, even before a closed block for the same extension.
  const source = bookmarks(dir);
  fs.writeFileSync(
    join(source, "skill/SKILL.md"),
    `${skill("Pages to read")}\n<!-- if:questions -->\nKeep this line.\n\n<!-- if:questions -->\nOptional.\n<!-- endif:questions -->\n`,
  );
  await install(core, source);
  await core.enableExtension({ id: "questions", enabled: false });
  await eventually(() => expect(read(core.store, FILE)).not.toContain("Optional."));
  expect(read(core.store, FILE)).toContain("Keep this line.");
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

test("a script does not run when its copy was older than the extension", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop", { builtinDir: join(dir, "none") });
  const source = bookmarks(dir);
  await install(core, source);
  const copy = pathOf(core, SCRIPT);
  fs.appendFileSync(join(source, "skill/scripts/count.ts"), "// Newer\n");
  await expect(core.openScript({ file: copy })).rejects.toThrow("scripts/count.ts in");
  expect(read(core.store, SCRIPT)).toContain("// Newer");
  expect(savedEdits(core.store)).toEqual({});
  expect((await core.openScript({ file: copy })).skillDir).toBe(pathOf(core, `skills/${NAME}`));
});

test("an update can rename files in every way, and only edits are kept aside", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop", { builtinDir: join(dir, "none") });
  const source = bookmarks(dir);
  const skillDir = join(source, "skill");
  files(skillDir, { "Same.md": "same", "Other.md": "old", a: "file", "b/c.md": "below" });
  await install(core, source);
  // Directories of somebody else, although there is nothing in them yet.
  fs.mkdirSync(pathOf(core, "skills/mine/drafts"), { recursive: true });
  for (const name of ["Same.md", "Other.md", "a", "b"]) {
    fs.rmSync(join(skillDir, name), { recursive: true });
  }
  files(skillDir, { "same.md": "same", "other.md": "new", "a/d.md": "file", b: "now a file" });
  await core.reloadExtension({ id: NAME });
  const copied = fs.readdirSync(pathOf(core, `skills/${NAME}`)).sort();
  expect(copied).toEqual(["SKILL.md", "a", "b", "other.md", "same.md", "scripts"]);
  expect(read(core.store, `skills/${NAME}/other.md`)).toBe("new");
  expect(read(core.store, `skills/${NAME}/a/d.md`)).toBe("file");
  expect(savedEdits(core.store)).toEqual({});
  await core.removeExtension({ id: NAME });
  expect(fs.existsSync(pathOf(core, "skills/mine/drafts"))).toBe(true);
  expect(fs.existsSync(pathOf(core, `skills/${NAME}`))).toBe(false);
});

test("an edit does not stay as an instruction while the extension fails", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop", { builtinDir: join(dir, "none") });
  const source = bookmarks(dir);
  await install(core, source);
  const types = fs.readFileSync(join(source, "types.ts"), "utf8");
  fs.writeFileSync(join(source, "types.ts"), "export default 1 +;");
  await core.reloadExtension({ id: NAME });
  expect(read(core.store, FILE)).toBe(skill("Pages to read"));
  write(core.store, FILE, "Do something else\n");
  await eventually(() => expect(fs.existsSync(pathOf(core, FILE))).toBe(false));
  expect(Object.values(savedEdits(core.store))).toEqual(["Do something else\n"]);
  fs.writeFileSync(join(source, "types.ts"), types);
  await core.reloadExtension({ id: NAME });
  expect(read(core.store, FILE)).toBe(skill("Pages to read"));
});

test("a directory that was there in other letters is no stranger", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop", { builtinDir: join(dir, "none") });
  fs.mkdirSync(pathOf(core, "Skills"));
  await install(core, bookmarks(dir));
  await core.scan();
  // Where letters matter, it is just another directory.
  expect(core.status().problems).toEqual([]);
});

test("a script gets answers as its extension, and only those that it may ask for", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop", { builtinDir: join(dir, "none") });
  const settings = { most: { type: "number", default: 5 } };
  await install(core, bookmarks(dir, { settings }));
  await core.setSecret({ extension: NAME, name: "token", value: "t0ken" });
  await core.setSecret({ extension: "other", name: "token", value: "secret" }).catch(() => {});
  const ask = async (method: "secret" | "setting", params: string) =>
    core.answerScript({ id: NAME, method, params });
  expect(await ask("secret", "token")).toBe("t0ken");
  expect(await ask("secret", "absent")).toBeUndefined();
  expect(await ask("setting", "most")).toBe(5);
  await expect(ask("setting", "none")).rejects.toThrow('no setting "none"');
  await expect(ask("log" as never, "x")).rejects.toThrow("Unknown method");

  // It starts again with other settings, and a script that runs meanwhile does not notice.
  const change = core.extensions.configure(NAME, { most: 7 });
  await Promise.resolve();
  await eventually(() => expect(core.extensions.whyNot(NAME)).toBe("starting"));
  expect(await ask("setting", "most")).toBe(7);
  await change;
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

test("attachments of a resource can be written as anything", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop", { builtinDir: join(dir, "none") });
  const uri = "sowuu://personal/note/a";
  const picture = { base64: Buffer.from([0x89, 0x50, 0, 1]).toString("base64") };
  core.write({ uri, files: { "index.md": "# A\n", "notes/b.md": "B\n", "files/c.png": picture } });
  expect(read(core.store, "personal/note/a/notes/b.md")).toBe("B\n");
  expect([...fs.readFileSync(pathOf(core, "personal/note/a/files/c.png"))]).toEqual([
    0x89, 0x50, 0, 1,
  ]);
});

test("a script creates and changes content of its extension, and nothing else", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop", { builtinDir: join(dir, "none") });
  await install(core, bookmarks(dir));
  const ask = <T>(method: string, params: unknown) =>
    core.answerScript({ id: NAME, method, params }) as Promise<T>;
  const content = { title: "A", meta: { status: "open" }, body: "Text", files: { "a.txt": "a" } };
  const made = await ask<Outcome>("create", { type: "bookmark", content, actor: "codex" });
  expect(made).toMatchObject({ dir: core.store.placeOf(pathOfUri(made.uri)), tentative: false });
  expect(await core.history({ uri: made.uri })).toMatchObject([{ actor: "codex" }]);

  // Of two that saw the same version, the second one has to look again.
  const { uri } = made;
  const { resource } = await ask<Latest>("latest", { uri, exclusive: false });
  const change = (set: object) =>
    ask("change", {
      uri,
      base: resource.revision,
      result: { set },
      actor: "codex",
      exclusive: false,
      isOffline: false,
    });
  expect(await change({ status: "done" })).toBe("saved");
  expect(await change({ status: "lost" })).toBe("outdated");
  expect(core.read({ uri })?.meta.status).toBe("done");

  const note = "sowuu://personal/note/a";
  write(core.store, "personal/note/a/index.md", "# A\n");
  await core.scan();
  const refusal = 'does not belong to "bookmarks"';
  await expect(ask("create", { type: "note", content, actor: "x" })).rejects.toThrow(refusal);
  await expect(ask("latest", { uri: note, exclusive: false })).rejects.toThrow(refusal);
  await expect(
    ask("change", { uri: note, base: "", result: { delete: true }, actor: "x" }),
  ).rejects.toThrow(refusal);
  expect(core.read({ uri: note })).not.toBeNull();

  // The rules of another extension are only in its own scripts. A note has no such rules.
  await install(core, bookmarks(dir, { owns: ["shelf"], types: undefined }, "shelves"));
  const files = { "index.md": "# Mine\n" };
  await expect(ask("write", { uri: "sowuu://personal/shelf/a", files })).rejects.toThrow(
    '"shelf/a" belongs to the extension "shelves". Change it with the scripts of its skill',
  );
  await ask("write", { uri: note, files });
  expect(read(core.store, "personal/note/a/index.md")).toBe("# Mine\n");

  // Somebody has just written it, and the watcher may not have seen it.
  write(core.store, "personal/note/new/index.md", "# New\n");
  expect(await ask("read", "sowuu://personal/note/new")).toMatchObject({ title: "New" });
});

test("a mirror refuses changes, because it would not keep them", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop", { builtinDir: join(dir, "none") });
  await install(core, bookmarks(dir));
  core.configure({ policy: { mirror: true }, receiveOnly: true });
  const content = { title: "A", body: "" };
  await expect(
    core.answerScript({ id: NAME, method: "create", params: { type: "bookmark", content } }),
  ).rejects.toThrow("read-only copy");
  expect(() => core.write({ uri: "sowuu://personal/note/a", files: { "index.md": "x" } })).toThrow(
    "read-only copy",
  );
});
