import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, expect, test } from "vite-plus/test";
import { removeDir } from "../../core/test/remove-dir.ts";

// Works on extensions the way an agent does that knows only the installed program.
const REPOSITORY = join(import.meta.dirname, "../../..");
const CLI = join(import.meta.dirname, "../dist/main.mjs");
const dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "sowuu-dev-")));
const home = join(dir, "home");
const env = {
  ...process.env,
  SOWUU_HOME: home,
  SOWUU_ACTOR: "tester",
  HOME: dir,
  USERPROFILE: dir,
};
const trials: string[] = [];

interface Result {
  cmd: string;
  code: number;
  out: string;
  log: string;
}
function run(
  cwd: string,
  args: string[],
  input = "",
  data = home,
  extraEnv?: Record<string, string>,
): Promise<Result> {
  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      [CLI, ...args],
      { cwd, env: { ...env, SOWUU_HOME: data, ...extraEnv } },
      (error, out, log) =>
        resolve({
          cmd: `sowuu ${args.join(" ")}`,
          code: error ? Number(error.code) : 0,
          out: out.trim(),
          log: log.trim(),
        }),
    );
    // It can be over before it reads anything, which its exit code says already.
    child.stdin!.on("error", () => {}).end(input);
  });
}
const dev = (cwd: string, ...args: string[]) => run(cwd, ["dev", ...args]);

function expectCode(result: Result, code: number): Result {
  expect(
    result.code,
    `${result.cmd} exited with ${result.code}\nstdout:\n${result.out || "(empty)"}\nstderr:\n${result.log || "(empty)"}`,
  ).toBe(code);
  return result;
}

/** Packages that `npm install` would bring. */
function link(extension: string, from: string, ...names: string[]): void {
  const require = createRequire(join(REPOSITORY, from, "package.json"));
  for (const name of names) {
    const target = join(extension, "node_modules", name);
    fs.mkdirSync(dirname(target), { recursive: true });
    fs.symlinkSync(dirname(require.resolve(`${name}/package.json`)), target, "junction");
  }
}

async function create(name: string): Promise<string> {
  expectCode(await run(dir, ["ext", "new", name]), 0);
  const extension = join(dir, name);
  trials.push(extension);
  link(extension, ".", "typescript", "@types/node");
  return extension;
}
/** As the guide says for an extension that needs none. */
function dropSkill(extension: string): void {
  fs.rmSync(join(extension, "skill"), { recursive: true });
  edit(join(extension, "package.json"), (text) => text.replace(/\s*"skill": "skill",/, ""));
}
const edit = (file: string, change: (text: string) => string) =>
  fs.writeFileSync(file, change(fs.readFileSync(file, "utf8")));

afterAll(async () => {
  await Promise.all(trials.map((extension) => dev(extension, "daemon", "stop")));
  removeDir(dir);
});

test("a new extension works at once and leaves the user's own context alone", async () => {
  const extension = await create("star-list");
  const check = await dev(extension, "check");
  expect(check.out).toContain("The types are correct");
  expect(check.out).toContain("The skill fits its scripts");
  expectCode(check, 0);
  expect(check.out).toMatch(/Source star-list\/list works. star-list has 1 resource$/m);
  expect((await dev(extension, "daemon", "stop")).out).toBe("It was not running");
  expect(fs.existsSync(join(extension, "types.ts"))).toBe(false);
  expect(fs.existsSync(join(extension, "skill/scripts"))).toBe(false);

  const { out } = await dev(extension, "--json", "ls", "star-list");
  const [{ uri }] = JSON.parse(out) as [{ uri: string }];
  const item = (await dev(extension, "read", uri)).out;
  expect(item).toContain("First observation");
  expect(item).toMatch(
    /sowuu dev auto run (\w+).*Pause it in this trial: `sowuu dev auto pause \1/,
  );
  expect((await dev(extension, "sub", "run")).out).toContain("Nothing new, last checked just now");
  expect(fs.existsSync(join(home, "config.json"))).toBe(false);
  expect(fs.existsSync(join(extension, ".sowuu/docs/extensions.md"))).toBe(true);

  const connect = await dev(extension, "connect", "https://example.com", "--token", "x");
  expect(connect.log).toContain("is not possible in the trial space");
  expect((await dev(dir, "check")).log).toContain("There is no extension in this directory");
  expect((await run(dir, ["ext", "new", "star-list"])).log).toContain("is not empty");
});

test("the printed starter installs from its own directory with consent", async () => {
  const extension = await create("my-list");
  const skill = (await run(dir, ["skills", "extensions"])).out;
  expect(skill).toMatch(/full rights.*approval.*sowuu ext add \. --yes/s);
  expect(skill).toMatch(/approved edits.*sowuu ext reload my-list/);
  const local = (args: string[], input = "") => run(extension, args, input, join(dir, "local"));
  await local(["init", "--root", join(dir, "context"), "--name", "Studio"]);
  try {
    const install = await local(["ext", "add", "."], "y\n");
    expect(install).toMatchObject({ code: 0, out: "Installed my-list 0.1.0" });
    expect(install.log).toContain("on this device only");
    expect(install.log).not.toContain("Says it uses:");
    expect(skill).toContain("sowuu auto add my-list/list");
    const { out } = await local(["auto", "add", "my-list/list"]);
    const id = out.match(/Added: (\S+)/)![1]!;
    expect(skill).toContain("sowuu auto run <id>");
    expectCode(await local(["sub", "run", id]), 0);
    expect(skill).toContain("sowuu ls my-list");
    expect((await local(["ls", "my-list"])).out).toContain("First observation");
    expect((await local(["sub", "run", id])).out).toContain("Nothing new");
  } finally {
    await local(["daemon", "stop"]);
  }
});

test("the list keeps the same address across edits and refuses a broken response", async () => {
  const extension = await create("sightings");
  const file = join(extension, "rows.ts");
  const original = fs.readFileSync(file, "utf8");
  const check = () => dev(extension, "check");
  const list = async () => JSON.parse((await dev(extension, "--json", "ls", "sightings")).out);
  expectCode(await check(), 0);
  const [{ uri }] = await list();
  fs.writeFileSync(file, original.replaceAll("First observation", "Second observation"));
  expectCode(await check(), 0);
  expect(await list()).toMatchObject([{ uri, title: "Second observation" }]);

  const row = '{ key: "a", title: "A", body: "Text", date: "2027-01-01" }';
  for (const [data, error] of [
    ["[]", "empty"],
    [`[${row}, ${row}]`, "Duplicate"],
    [`[${row.replace('"Text"', '""')}]`, "body"],
  ] as const) {
    fs.writeFileSync(file, original.replace(/return \[([\s\S]*?)\];/, `return ${data};`));
    expect(await check()).toMatchObject({ code: 1, out: expect.stringContaining(error) });
    expect(await list()).toMatchObject([{ uri, title: "Second observation" }]);
  }
});

test("a trial can be paused independently, even with a stopped daemon or broken extension", async () => {
  const extension = await create("quiet");
  expect((await dev(extension, "auto", "pause")).out).toContain("sowuu dev auto resume");
  expectCode(await dev(extension, "auto", "add", "quiet/list"), 0);
  expectCode(await dev(extension, "auto", "run"), 0);
  await dev(extension, "daemon", "stop");
  fs.writeFileSync(join(extension, "collector.ts"), "export default (");
  expect((await dev(extension, "status")).out).toContain("Automatic runs paused");
  expect((await dev(extension, "auto", "resume")).out).toBe("Automatic runs resumed.");
  expect(fs.existsSync(join(home, "config.json"))).toBe(false);
});

test("dev check skips sources and processors when paused, and reports a paused source as untried", async () => {
  const extension = await create("careful");
  const sourceMark = join(extension, "source-ran");
  const procMark = join(extension, "proc-ran");
  fs.writeFileSync(
    join(extension, "collector.ts"),
    `import { writeFileSync } from "node:fs";
import { defineCollector } from "@sowuu/sdk";
export default defineCollector((ctx) => {
  ctx.source({
    id: "list", title: "List", interval: 3600, relation: "own", writes: "careful",
    async changes() {
      writeFileSync(${JSON.stringify(sourceMark)}, "ran");
      return { items: [{ id: "a", version: "1" }] };
    },
    async fetch() {
      return { title: "One", body: "Text" };
    },
  });
  ctx.processor({
    id: "follow", title: "Follow", watches: ["careful"], interval: 3600,
    async run() {
      writeFileSync(${JSON.stringify(procMark)}, "ran");
      return [];
    },
  });
});`,
  );

  expectCode(await dev(extension, "auto", "pause"), 0);
  const paused = expectCode(await dev(extension, "check"), 2);
  expect((await dev(extension, "daemon", "stop")).out).toBe("It was not running");
  expect(paused.log).toContain("Automatic runs are paused, so sources and processors will not run");
  expect(paused.out).toContain("It compiles and starts");
  expect(paused.out).toContain("The types are correct");
  expect(paused.out).toContain("The skill fits its scripts");
  expect(paused.out).toContain("Automatic runs are paused, so sources and processors did not run");
  expect(paused.out).toContain("untried  sowuu dev auto resume");
  expect(fs.existsSync(sourceMark)).toBe(false);
  expect(fs.existsSync(procMark)).toBe(false);

  expectCode(await dev(extension, "auto", "resume"), 0);
  const live = expectCode(await dev(extension, "check"), 0);
  expect(live.log).toContain("Running sources and processors for real");
  expect(live.log).toContain("sowuu dev auto pause");
  expect(fs.existsSync(sourceMark)).toBe(true);
  expect(fs.existsSync(procMark)).toBe(true);

  const subId = (await dev(extension, "sub", "ls")).out.match(
    /^ +(\w+) {2}".*" {2}careful\/list/m,
  )![1]!;
  expectCode(await dev(extension, "sub", "set", subId, "--pause"), 0);
  fs.rmSync(sourceMark);
  const subPaused = expectCode(await dev(extension, "check"), 2);
  expect(subPaused.out).toContain("Source careful/list is paused, so it did not run");
  expect(subPaused.out).toContain(`untried  sowuu dev auto resume ${subId}`);
  expect(fs.existsSync(sourceMark)).toBe(false);
});

test("changes apply by themselves, and mistakes are reported where they are", async () => {
  const extension = await create("mistakes");
  dropSkill(extension);
  const index = join(extension, "collector.ts");
  fs.writeFileSync(
    index,
    `import { defineCollector } from "@sowuu/sdk";
export default defineCollector(ctx => {
  ctx.source({
    id: "example", title: "Example", interval: 3600, relation: "own", writes: "mistakes",
    async changes() {
      return { items: [{ id: "a", version: "1" }] };
    },
    async fetch({ id }) {
      return { title: id, body: "Some text" };
    },
  });
});`,
  );
  await dev(extension, "check");

  // Several mistakes that otherwise show only after days.
  edit(index, (text) =>
    text
      .replace('version: "1"', "version: String(Math.random())")
      .replace(
        "async fetch({ id }) {",
        'async fetch({ id }) {\n      await ctx.secrets.get("key");',
      )
      .replace('"Some text"', '""'),
  );
  const warned = expectCode(await dev(extension, "check"), 0);
  expect(warned.out).toContain("had another version a moment later");
  expect(warned.out).toContain("have no text");
  expect(warned.out).toContain('the secret "key", which is missing');

  edit(index, (text) =>
    text.replace(
      "async changes() {",
      'async changes() {\n      console.log("looking");\n      explode();',
    ),
  );
  fs.appendFileSync(index, '\nfunction explode() {\n  throw new Error("Out of order");\n}\n');
  const failed = expectCode(await dev(extension, "sub", "run"), 1);
  expect(failed.out).toContain("Out of order");
  expect(failed.log).toContain("[mistakes] looking");
  const line =
    fs
      .readFileSync(index, "utf8")
      .split("\n")
      .findIndex((l) => l.includes("throw")) + 1;
  expect(failed.log).toContain(`collector.ts:${line}:`);
  // Nobody wants to read the same log twice.
  expect((await dev(extension, "ls")).log).not.toContain("looking");

  edit(index, (text) => text.replace("explode();", 'return { items: [{ id: "a", version: 1 }] };'));
  const wrong = expectCode(await dev(extension, "check"), 1);
  expect((await dev(extension, "daemon", "stop")).out).toBe("It was not running");
  expect(wrong.out).toContain("`items.0.version`: Invalid input: expected string");
  expect(wrong.out).toContain("Type 'number' is not assignable to type 'string'");

  edit(index, (text) => text.replace('id: "example"', 'id: "other"'));
  const orphan = await dev(extension, "sub", "run");
  expect(orphan.out).toMatch(/has no source "example" any more.*sowuu dev auto rm \w+/);
  // The next check leaves nothing behind that fails from now on.
  await dev(extension, "check");
  const { out: rest } = await dev(extension, "sub", "ls");
  expect(rest).toContain("mistakes/other");
  expect(rest).not.toContain("mistakes/example");

  fs.appendFileSync(index, "const = 1;\n");
  const broken = expectCode(await dev(extension, "ls"), 1);
  expect(broken.log).toMatch(/does not compile.*collector\.ts:\d+/);
  expect((await dev(extension, "check")).out).toContain("mistakes has errors");
});

test("an overview that no resource can match is reported", async () => {
  const extension = await create("pianos");
  dropSkill(extension);
  edit(join(extension, "package.json"), (text) =>
    JSON.stringify({
      ...JSON.parse(text),
      sowuu: { ...JSON.parse(text).sowuu, types: "types.ts" },
    }),
  );
  const overview = (condition: string) =>
    fs.writeFileSync(
      join(extension, "types.ts"),
      `import { defineTypes } from "@sowuu/sdk";
export default defineTypes((ctx) => ctx.type({ id: "pianos", title: "Piano", overview: ${condition} }));`,
    );
  overview("{ askd: [true] }");
  expect((await dev(extension, "check")).out).toContain("asks for `askd`, which none");
  // Here, it is the missing field that makes them wait.
  overview("{ answer: [null] }");
  expect((await dev(extension, "check")).out).not.toContain("asks for");
});

test("instructions that do not fit the scripts are reported", async () => {
  const extension = await create("skilled");
  const file = join(extension, "skill/scripts/recent.ts");
  fs.mkdirSync(dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    `import { defineScript } from "@sowuu/sdk/script";
export default defineScript({
  description: "Lists what changed last.",
  input: { limit: { type: "number", default: 10 } },
  run({ input }) { console.log(input.limit); },
});`,
  );
  expect((await dev(extension, "check")).out).toContain(
    "untried  sowuu dev run skill/scripts/recent.ts",
  );
  expect(await dev(extension, "run", "skill/scripts/recent.ts", "--limit", "3")).toMatchObject({
    code: 0,
    out: "3",
  });
  expect((await dev(extension, "check")).out).toContain("Script skill/scripts/recent.ts ran");
  const text = join(extension, "skill/SKILL.md");
  fs.appendFileSync(
    text,
    [
      "Run `sowuu run <directory of this skill>/scripts/gone.ts` first.",
      "See [more](references/none.md) and [the site](https://example.com).",
      "",
      "    sowuu run <directory of this skill>/scripts/recent.ts --limit 1 \\",
      "      --most 5",
      "",
      // Fine: what other programs get, and a name that a link has to write differently.
      "    sowuu run <directory of this skill>/scripts/recent.ts --limit 1 | sort --reverse",
      "    sowuu run <directory of this skill>/scripts/recent.ts && sowuu ls --where a=b",
      "See [these](references/two%20words.md) and [all](references/).",
      "<!-- if:missing-ext -->",
      "Optional.",
      "<!-- endif:missing-ext -->",
      "<!-- if:questions -->",
      "Unclosed.",
      "",
    ].join("\n"),
  );
  fs.mkdirSync(join(extension, "skill/references"));
  fs.writeFileSync(join(extension, "skill/references/two words.md"), "Here\n");
  const checked = expectCode(await dev(extension, "check"), 1);
  const { out } = checked;
  expect(out.match(/^error .*$/gm)).toEqual([
    "error    SKILL.md links to references/none.md, which is not in the skill",
    "error    SKILL.md mentions the script scripts/gone.ts, which does not exist",
    "error    SKILL.md uses --most, which scripts/recent.ts does not have",
    "error    SKILL.md has an unclosed <!-- if:questions --> marker",
  ]);
  expect(out).toContain(
    "warning  SKILL.md checks <!-- if:missing-ext -->, which is not installed here",
  );

  edit(file, (source) => source.replace(/description: .*,/, ""));
  expect((await dev(extension, "check")).out).toContain("`description`: Invalid input");
  edit(file, () => "const = 1; // @sowuu/sdk/script\n");
  expect((await dev(extension, "check")).out).toMatch(
    /recent\.ts: .*does not compile.*recent\.ts:1/,
  );

  // What nobody expected has the line in the source. What was meant has only its message.
  edit(
    file,
    () => `import { defineScript } from "@sowuu/sdk/script";
export default defineScript({
  description: "Fails",
  input: { how: { type: "enum", options: ["throw", "crash", "code", "message", "words"], required: true } },
  run({ input }) {
    if (input.how === "message") return { message: "Sent" } as never;
    if (input.how === "words") return "Sent" as never;
    if (input.how === "throw") throw new Error("Out of order");
    if (input.how === "code") process.exitCode = 3;
    else (undefined as unknown as { length: number }).length.toFixed();
  },
});
`,
  );
  const run = (how: string) => dev(extension, "run", "skill/scripts/recent.ts", "--how", how);
  expect(await run("throw")).toMatchObject({ code: 1, log: "Out of order" });
  expect(await run("code")).toMatchObject({ code: 3, log: "" });
  const crash = expectCode(await run("crash"), 1);
  expect(crash.log).toContain("recent.ts:10:");
  expect((await run("fly")).log).toContain('"how" must be one of throw, crash, code');
  // What it did may be impossible to undo, so an unusual answer must not make anyone do it again.
  expect(await run("message")).toMatchObject({ code: 0, out: "Sent", log: "" });
  expect(await run("words")).toMatchObject({ code: 0, out: "Sent", log: "" });
});

test("a script and its collector share local files, separate in a trial and after a reset", async () => {
  const extension = await create("local-files");
  const file = join(extension, "skill/scripts/save.ts");
  fs.mkdirSync(dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    `import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineScript } from "@sowuu/sdk/script";
export default defineScript({
  description: "Save a sample on this device",
  async run({ localDir }) {
    const dir = await localDir();
    writeFileSync(join(dir, "sample"), "here");
    console.log(dir);
  }
});`,
  );
  fs.writeFileSync(
    join(extension, "rows.ts"),
    `import { existsSync } from "node:fs";
import { join } from "node:path";
import type { CollectorContext } from "@sowuu/sdk";
export async function rows(ctx: CollectorContext, signal: AbortSignal) {
  const title = existsSync(join(await ctx.localDir(), "sample")) ? "Present" : "Missing";
  return [{key:"a", title, body:title, date:"2027-01-01"}];
}`,
  );
  const saved = expectCode(await dev(extension, "run", file), 0);
  expect(saved.out.startsWith(join(home, "dev"))).toBe(true);
  expectCode(await dev(extension, "check"), 0);
  expect((await dev(extension, "ls", "local-files")).out).toContain("Present");
  const local = (args: string[]) => run(extension, args, "", join(dir, "other"));
  try {
    await local(["init", "--root", join(dir, "other-content"), "--name", "Desk"]);
    await local(["ext", "add", ".", "--yes"]);
    await local(["sub", "add", "local-files/list"]);
    await local(["sub", "run"]);
    expect((await local(["ls", "local-files"])).out).toContain("Missing");
    const live = await local(["run", file]);
    expect(live.out.startsWith(join(dir, "other"))).toBe(true);
    expect(live.out).not.toBe(saved.out);
    await local(["daemon", "stop"]);
    await local(["sub", "sources"]);
    expect(await local(["sub", "run"])).toMatchObject({ code: 0 });
    expect((await local(["ls", "local-files"])).out).toContain("Present");
    await dev(extension, "reset");
    expect(fs.existsSync(join(saved.out, "sample"))).toBe(false);
    expect(fs.existsSync(join(live.out, "sample"))).toBe(true);
  } finally {
    await local(["daemon", "stop"]);
  }
});

test("a script finds its own files, and finishes its work when nobody reads on", async () => {
  const extension = await create("working");
  fs.mkdirSync(join(extension, "skill/assets"));
  fs.writeFileSync(join(extension, "skill/assets/form.txt"), "a form");
  fs.mkdirSync(join(extension, "skill/scripts"), { recursive: true });
  fs.writeFileSync(
    join(extension, "skill/scripts/recent.ts"),
    `import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { defineScript } from "@sowuu/sdk/script";
export default defineScript({
  description: "Works",
  input: { tags: { type: "list" }, out: { type: "string", required: true } },
  async run({ input, skillDir }) {
    for (let i = 0; i < 20; i++) {
      console.log(JSON.stringify(input.tags));
      await setTimeout(20);
    }
    writeFileSync(input.out, readFileSync(join(skillDir, "assets/form.txt")));
  },
});
`,
  );
  const out = join(extension, "out.txt");
  const args = ["run", "skill/scripts/recent.ts", "--out", out, "--tags", "a,b", "--tags", "c"];
  const child = spawn(process.execPath, [CLI, "dev", ...args], { cwd: extension, env });
  const errors: string[] = [];
  child.stderr.on("data", (text) => errors.push(String(text)));
  const [first] = (await once(child.stdout, "data")) as [Buffer];
  expect(first.toString()).toContain('["a","b","c"]');
  child.stdout.destroy();
  expect(await once(child, "close")).toEqual([0, null]);
  expect(errors.join("")).toBe("");
  expect(fs.readFileSync(out, "utf8")).toBe("a form");
});

test("credentials survive a reset, and the content does not", async () => {
  const extension = await create("reset-me");
  await dev(extension, "check");
  const stored = await run(extension, ["dev", "ext", "secret", "reset-me", "token"], "t0ken\n");
  expect(stored.out).toBe('Stored "token" on this device');
  expect((await dev(extension, "ls", "reset-me")).out).not.toBe("");
  await dev(extension, "reset");
  expect((await dev(extension, "ls", "reset-me")).out).toBe("");
  edit(join(extension, "collector.ts"), (text) =>
    text.replace(
      "async changes({ signal }) {",
      'async changes({ signal }) {\n      ctx.log(await ctx.secrets.get("token") ?? "none");',
    ),
  );
  expect((await dev(extension, "check")).log).toContain("t0ken");

  // What this device cannot do is no mistake of the extension, but it is not proven either.
  edit(join(extension, "collector.ts"), (text) =>
    text
      .replace("defineCollector }", "defineCollector, Unavailable }")
      .replace(
        "async changes({ signal }) {",
        'async changes({ signal }) {\n      throw new Unavailable("Log in first");',
      ),
  );
  const check = await dev(extension, "check");
  expect(check.out).toContain("this device cannot collect it: Log in first");
  // The message says what to do. A stack trace would look like a mistake.
  expect(check.log).not.toContain("Log in first");
  expect(check.out).toContain("auto run ");
  expectCode(check, 2);
});

test("settings can be tried from the command line, and have to be when they are required", async () => {
  const extension = await create("with-settings");
  dropSkill(extension);
  edit(join(extension, "package.json"), (text) => {
    const json = JSON.parse(text) as { sowuu: object };
    const settings = {
      greeting: { type: "string", label: "Greeting", required: true },
      loud: { type: "boolean", default: false, perDevice: true },
    };
    return JSON.stringify({ ...json, sowuu: { ...json.sowuu, settings } });
  });
  edit(join(extension, "collector.ts"), (text) =>
    text.replace(
      "async changes({ signal }) {",
      `async changes({ signal }) {
      const greeting = await ctx.settings.get("greeting");
      ctx.log(\`says \${String(greeting)} \${String(await ctx.settings.get("loud"))}\`);`,
    ),
  );
  const first = await dev(extension, "check");
  expect(first).toMatchObject({ code: 2, log: expect.stringContaining("says undefined false") });
  expect(first.out).toContain("sowuu dev ext set with-settings greeting=…");
  expect(first.out).toContain("The types are correct");

  const id = "with-settings";
  expect((await dev(extension, "ext", "set", id)).out).toBe(
    "greeting=\n    Greeting. required\nloud=false\n    only on this device",
  );
  const wrong = await dev(extension, "ext", "set", id, "greeting=Hi", "loud=maybe");
  expect(wrong).toMatchObject({ code: 1, log: expect.stringContaining("must be true or false") });
  await dev(extension, "ext", "set", id, "greeting=Hi = there", "loud=true");
  const { out } = await dev(extension, "--json", "ext", "set", id);
  expect(JSON.parse(out)).toEqual({ greeting: "Hi = there", loud: true });
  const second = await dev(extension, "check");
  expect(second).toMatchObject({ code: 0, log: expect.stringContaining("says Hi = there true") });
});

test("the types for pages fit the examples of the guide, and actions have to be tried", async () => {
  const guide = [
    join(REPOSITORY, "docs/extensions.md"),
    ...fs
      .readdirSync(join(REPOSITORY, "docs/extensions"))
      .filter((name) => name.endsWith(".md"))
      .map((name) => join(REPOSITORY, "docs/extensions", name)),
  ]
    .map((file) => fs.readFileSync(file, "utf8"))
    .join("\n\n");
  for (const [, file, text] of guide.matchAll(/^```\w+ (bookmarks\/\S+)\r?\n([\s\S]*?)^```/gm)) {
    fs.mkdirSync(dirname(join(dir, file!)), { recursive: true });
    fs.writeFileSync(join(dir, file!), text!);
  }
  const extension = join(dir, "bookmarks");
  trials.push(extension);
  expect((await dev(extension, "check")).out).toContain("Create tsconfig.json");
  fs.copyFileSync(
    join(REPOSITORY, "packages/cli/author/template/tsconfig.json"),
    join(extension, "tsconfig.json"),
  );
  link(extension, ".", "typescript", "@types/node", "@sveltejs/ts-content-mapper");
  link(extension, "packages/ui", "svelte", "svelte-check");
  const first = await dev(extension, "check");
  expect(first.out).toContain("The types are correct");
  expect(first.out).toContain("sowuu dev press bookmark create --url …");
  expectCode(first, 2);
  expect(first.out).toContain("Processor reading-list was not tried");

  const press = (...args: string[]) => dev(extension, "press", ...args);
  expect((await press("bookmark", "create", "--help")).out).toMatch(/--url +string +.*required/);
  expect(await press("bookmark", "create")).toMatchObject({
    code: 1,
    log: expect.stringContaining('"url" is required'),
  });
  expect((await press("bookmark", "destroy")).log).toContain("There can be no content at bookmark");
  const { out: created } = await press("bookmark", "create", "--url", "https://example.com");
  expect((await press(created, "destroy")).log).toContain("There are: create, finish, comment");
  await press(created, "comment", "--text", "Good");
  expect((await press(created, "finish")).out).toBe(`${created}\nMarked as read`);
  // Whoever asks for help wants nothing done, also with the types that come with Sowuu.
  const { out: task } = await press("todo", "create", "--title", "Look");
  expect((await press(task, "done", "--help")).out).toContain("Usage: sowuu dev press");
  expect((await dev(extension, "read", task)).out).toContain("status: open");
  const script = (name: string, ...args: string[]) =>
    dev(extension, "run", `skill/scripts/${name}.ts`, ...args);
  const { out: added } = await script("add", "--url", "https://example.com/2");
  expect((await script("finish", "--bookmark", added)).out).toContain("Marked as read");
  const { out } = await dev(extension, "check");
  // Only the app can show the page; without it, dev check warns beforehand instead of asking for dev shot.
  expect(out).toMatch(/sowuu dev shot <page or path> page\.png.*desktop app/i);

  edit(join(extension, "ReadingList.svelte"), (text) => text.replace("host.act(", "host.akt("));
  const check = expectCode(await dev(extension, "check"), 1);
  expect(check.out).toContain("Property 'akt' does not exist");
}, 180_000);

test("the skill leads to topics that exist, and those only to commands that exist", async () => {
  const topics = JSON.parse((await run(dir, ["--json", "skills"])).out) as {
    name: string;
    description: string;
  }[];
  expect(topics.every((topic) => topic.description)).toBe(true);
  const skill = fs.readFileSync(join(REPOSITORY, "skills/sowuu/SKILL.md"), "utf8");
  const named = Array.from(skill.matchAll(/^sowuu skills ([a-z]+)/gm), (m) => m[1]!);
  expect(named).toHaveLength(3);

  const texts = await Promise.all(topics.map((topic) => run(dir, ["skills", topic.name])));
  for (const [i, { out }] of texts.entries()) {
    expect(out).toMatch(/^\[sowuu:skills\] /);
    expect(out.endsWith(`[sowuu:skills] end of ${topics[i]!.name}`)).toBe(true);
  }
  expect(topics.map((topic) => topic.name)).toEqual(expect.arrayContaining(named));

  const commands = new Set<string>();
  for (const text of [skill, ...texts.map((t) => t.out)]) {
    // In a block at the start of a line, and in a sentence between backquotes.
    for (const [, words] of text.matchAll(/(?:^|`|\| )sowuu ((?:[a-z][a-z-]*(?=[ `\n]) ?)+)/gm)) {
      commands.add(words!.trim().replace(/^dev /, ""));
    }
  }
  const usage = async (...words: string[]) => (await run(dir, [...words, "--help"])).out;
  const groups = ["ext", "auto", "sub", "daemon", "service"];
  expect([...commands]).toContain("skills context");
  const unknown = await Promise.all(
    [...commands].map(async (command) => {
      const [name = "", second = ""] = command.split(" ");
      // These exist only in a trial space.
      if (["check", "press", "shot", "open", "reset", "dev"].includes(name)) return [];
      const words = groups.includes(name) && second ? [name, second] : [name];
      const isKnown = (await usage(...words)).startsWith(`Usage: sowuu ${words.join(" ")}`);
      return isKnown ? [] : [command];
    }),
  );
  expect(commands.size).toBeGreaterThan(20);
  expect(unknown.flat()).toEqual([]);
});

test("an extension that throws while loading, crashes, or exits reports file and line in dev check and logs", async () => {
  const extension = await create("crasher");
  dropSkill(extension);
  const file = join(extension, "collector.ts");
  const readLog = async () => {
    const logPath = (await dev(extension, "daemon", "logs")).out;
    return fs.existsSync(logPath) ? fs.readFileSync(logPath, "utf8") : "";
  };

  // 1. Throws while loading (top-level throw)
  fs.writeFileSync(
    file,
    `import { defineCollector } from "@sowuu/sdk";
function initFail() {
  throw new Error("Load boom");
}
initFail();
export default defineCollector(() => {});
`,
  );
  const loaded = expectCode(await dev(extension, "check"), 1);
  expect(loaded.out).toContain("Load boom");
  expect(loaded.out).toContain("collector.ts:3");
  expect(await readLog()).toMatch(/Load boom[\s\S]*collector\.ts:3/);

  // 2. Uncaught crash in an async timer during check
  fs.writeFileSync(
    file,
    `import { defineCollector } from "@sowuu/sdk";
export default defineCollector((ctx) => {
  ctx.source({
    id: "list", title: "List", interval: 3600, relation: "own", writes: "crasher",
    changes() {
      return new Promise(() => {
        setTimeout(() => {
          throw new Error("Timer crash");
        }, 20);
      });
    },
    async fetch() { return null; },
  });
});
`,
  );
  const crashed = expectCode(await dev(extension, "check"), 1);
  expect(crashed.out).toContain("Timer crash");
  expect(crashed.out).toContain("collector.ts:8");
  expect(await readLog()).toMatch(/Timer crash[\s\S]*collector\.ts:8/);

  // 3. Ends by itself via process.exit(0)
  fs.writeFileSync(
    file,
    `import { defineCollector } from "@sowuu/sdk";
export default defineCollector((ctx) => {
  ctx.source({
    id: "list", title: "List", interval: 3600, relation: "own", writes: "crasher",
    async changes() {
      process.exit(0);
    },
    async fetch() { return null; },
  });
});
`,
  );
  const exited = expectCode(await dev(extension, "check"), 1);
  expect(exited.out).toMatch(/process\.exit\(0\)/);
  expect(exited.out).toContain("collector.ts:6");
  expect(await readLog()).toMatch(/process\.exit\(0\)[\s\S]*collector\.ts:6/);

  // 4. An automatic run that exits while dev check finishes still leaves the check report intact.
  fs.writeFileSync(
    file,
    `import { defineCollector } from "@sowuu/sdk";
export default defineCollector((ctx) => {
  ctx.source({
    id: "list", title: "List", interval: 3600, relation: "own", writes: "crasher",
    async changes() {
      if (process.argv.some((arg) => arg.startsWith("--automatic"))) {
        const end = Date.now() + 800;
        while (Date.now() < end) {}
      }
      process.exit(0);
    },
    async fetch() { return null; },
  });
});
`,
  );
  const raced = expectCode(await dev(extension, "check"), 1);
  expect(raced.out).toMatch(/process\.exit\(0\)/);
  expect(raced.out).toContain("collector.ts:10");
});

test("ext rm removes the extension's automatic runs and says its content stays", async () => {
  const extension = await create("removable");
  const local = (args: string[], input = "") => run(extension, args, input, join(dir, "rm-home"));
  await local(["init", "--root", join(dir, "rm-context"), "--name", "Bench"]);
  try {
    expectCode(await local(["ext", "add", ".", "--yes"]), 0);
    const added = expectCode(await local(["auto", "add", "removable/list"]), 0);
    const subId = added.out.match(/Added: (\S+)/)![1]!;
    expectCode(await local(["auto", "run", subId]), 0);
    expect((await local(["ls", "removable"])).out).toContain("First observation");

    const removed = expectCode(await local(["ext", "rm", "removable"]), 0);
    expect(removed.out).toBe("Removed removable and its 1 automatic run. Its content stays.");

    const autoList = JSON.parse((await local(["--json", "auto", "ls"])).out) as unknown[];
    expect(autoList).toEqual([]);
    expect((await local(["status"])).out).not.toContain("not installed");
    expect((await local(["ls", "removable"])).out).toContain("First observation");
  } finally {
    await local(["daemon", "stop"]);
  }
});

test("ext new does not require npm install, dev shot notes the desktop app beforehand, and ext update names ext reload", async () => {
  // 1. ext new does not send users without Node.js to npm install
  const created = expectCode(await run(dir, ["ext", "new", "no-node"]), 0);
  expect(created.out).not.toMatch(/^\s+npm install/m);
  expect(created.out).toMatch(/No Node\.js|without Node/i);
  const extDir = join(dir, "no-node");
  trials.push(extDir);

  // 2. dev --help and dev check say beforehand that dev shot needs the desktop app
  const devHelp = await run(dir, ["dev", "--help"]);
  expect(devHelp.log + devHelp.out).toMatch(/dev shot.*desktop app/i);
  fs.writeFileSync(
    join(extDir, "ui.ts"),
    `import { defineUi } from "@sowuu/sdk/ui";
export default defineUi((ctx) => ctx.page({ id: "p", title: "P", mount(t) { t.textContent = "hi"; return { destroy() {} }; } }));
`,
  );
  edit(join(extDir, "package.json"), (text) =>
    JSON.stringify({ ...JSON.parse(text), sowuu: { ...JSON.parse(text).sowuu, ui: "ui.ts" } }),
  );
  const noApp = await run(extDir, ["dev", "check"], "", home, { SOWUU_APP: "" });
  expect(noApp.out).toMatch(/desktop app/i);
  // With a fake app binary present, dev check still notes that dev shot needs the desktop app.
  const fakeApp = join(dir, "fake-sowuu-app");
  fs.writeFileSync(fakeApp, "");
  const withApp = await run(extDir, ["dev", "check"], "", home, { SOWUU_APP: fakeApp });
  expect(withApp.out).toContain("untried  sowuu dev shot <page or path> page.png");
  expect(withApp.out).toMatch(/shot.*desktop app/i);

  // 3. ext update on a local folder names `sowuu ext reload <id>`
  const local = (args: string[]) => run(extDir, args, "", join(dir, "upd-home"));
  await local(["init", "--root", join(dir, "upd-context"), "--name", "Bench"]);
  try {
    expectCode(await local(["ext", "add", ".", "--yes"]), 0);
    const upd = expectCode(await local(["ext", "update", "no-node"]), 1);
    expect(upd.log).toContain("sowuu ext reload no-node");
  } finally {
    await local(["daemon", "stop"]);
  }
});
