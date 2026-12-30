import { execFile, execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { promisify } from "node:util";
import { call } from "@sowuu/core/ipc";
import { afterAll, expect, test } from "vite-plus/test";

// What reaches people: `SOWUU_COMMAND` is the program inside a packaged app or installed with npm.
const COMMAND = process.env.SOWUU_COMMAND ?? "";
const run = promisify(execFile);
const windows = process.platform === "win32";
const dir = COMMAND && fs.mkdtempSync(join(tmpdir(), "sowuu installed "));
const home = join(dir, "home");

function environment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, SOWUU_HOME: home, SOWUU_ACTOR: "tester" };
  // The app has to work on a computer without Node.js. The npm package is started by it.
  if (!/resources/i.test(dirname(COMMAND))) return env;
  const name = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  const hasNode = (path: string) => fs.existsSync(join(path, windows ? "node.exe" : "node"));
  env[name] = env[name]
    ?.split(delimiter)
    .filter((path) => !hasNode(path))
    .join(delimiter);
  return env;
}

async function sowuu(...args: string[]): Promise<string> {
  const quote = (text: string) => (windows && !text.startsWith('"') ? `"${text}"` : text);
  const options = { env: environment(), shell: windows };
  const { stdout } = await run(quote(COMMAND), args.map(quote), options);
  return stdout.trim();
}

/** An extension in Git that needs a package, so installing it takes npm and the compiler. */
function writeExtension(repo: string): void {
  const files = {
    "package/package.json": { name: "greeting", version: "1.0.0", main: "index.js" },
    "package/index.js": 'module.exports = (name) => "Hello " + name;',
    "package.json": {
      name: "greeter",
      version: "1.0.0",
      dependencies: { greeting: "file:greeting.tgz" },
      sowuu: { title: "Greeter", api: 1, types: "./index.ts", owns: ["greeting"] },
    },
    "package-lock.json": {
      name: "greeter",
      version: "1.0.0",
      lockfileVersion: 3,
      packages: {
        "": { name: "greeter", version: "1.0.0", dependencies: { greeting: "file:greeting.tgz" } },
        "node_modules/greeting": { version: "1.0.0", resolved: "file:greeting.tgz" },
      },
    },
    "index.ts": `
      import { defineTypes } from "@sowuu/sdk";
      import greet from "greeting";
      export default defineTypes((ctx) => {
        ctx.type({ id: "greeting", title: greet("types") });
      });`,
  };
  fs.mkdirSync(join(repo, "package"), { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(
      join(repo, name),
      typeof content === "string" ? content : JSON.stringify(content),
    );
  }
  execFileSync("tar", ["-czf", "greeting.tgz", "package"], { cwd: repo });
  fs.rmSync(join(repo, "package"), { recursive: true });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "first");
}

afterAll(async () => {
  if (!COMMAND) return;
  await sowuu("daemon", "stop");
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

test.runIf(COMMAND)("runs, compiles pages and installs extensions", async () => {
  await sowuu("init", "--root", join(dir, "Context"), "--name", "Box");
  const scripts = join(dir, "Context", "skills", "todo", "scripts");
  const script = (name: string, ...args: string[]) =>
    sowuu("run", join(scripts, `${name}.ts`), ...args);
  // The directory has a space, so the path has quotes. A shell passes them on with `$(…)`.
  const task = await script("add", "--title", "Ship it");
  expect(await script("claim", "--task", task)).toContain("Claimed by");
  expect(JSON.parse(await sowuu("--json", "ls", "todo"))).toMatchObject([{ title: "Ship it" }]);

  expect(await call(home, "extensionUi", { id: "todo" })).toContain("Add a task");

  await script("add", "--title", "Send it", "--due", "2020-01-31");
  expect(await script("due", "--within", "3")).toContain("2020-01-31  Send it");

  const repo = join(dir, "greeter");
  writeExtension(repo);
  await sowuu("ext", "add", "--yes", `git:${repo.replaceAll("\\", "/")}`);
  const types = (await call(home, "types")) as { id: string; title: string }[];
  expect(types).toContainEqual(expect.objectContaining({ title: "Hello types" }));
});
