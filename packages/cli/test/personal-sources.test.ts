import { execFile } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, test } from "vite-plus/test";

const dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "sources ")));
const home = join(dir, "home");
const root = join(dir, "files");
const cli = join(import.meta.dirname, "../dist/main.mjs");
const env = { ...process.env, HOME: dir, USERPROFILE: dir, SOWUU_HOME: home };
const run = async (...args: string[]) =>
  (await promisify(execFile)(process.execPath, [cli, ...args], { cwd: dir, env })).stdout.trim();
const script = (name: string, ...args: string[]) =>
  run(
    "run",
    join(root, "skills/personal-sources/scripts", name + ".ts"),
    "--name",
    "pond",
    ...args,
  );

beforeAll(async () => {
  await run("init", "--root", root, "--name", "Studio");
});
afterAll(async () => {
  await run("daemon", "stop");
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

test("approval pins the preview and a normal subscription keeps the last good entries", async () => {
  const file = join(dir, "pond.csv");
  const reader = join(dir, "pond.js");
  const first = "name,cm\nReed,25\nOak,35\n";
  const code = `function items() {return csv().map(r=>({id:r.name,title:r.name,body:r.cm+" cm"}))}`;
  fs.writeFileSync(file, first);
  fs.writeFileSync(reader, code);
  await expect(script("try", "--file", file)).rejects.toThrow("--samples");
  const trial = await script("try", "--file", file, "--samples", "--reader", reader);
  expect(trial).toContain("25 cm");
  expect(await run("ls", "personal-source")).toBe("");
  const token = trial.match(/Preview: (\S+)/)![1]!;
  await expect(script("keep", "--preview", "wrong")).rejects.toThrow(/preview/);
  fs.writeFileSync(reader, "throw Error('unapproved');");
  const command = await script("keep", "--preview", token);
  expect(command).toContain("sowuu sub add personal-sources/file name=pond");
  const sub = await run("sub", "add", "personal-sources/file", "name=pond", "--every", "1800");
  const id = sub.match(/Subscribed: (\w+)/)![1]!;
  await run("sub", "run", id);
  expect(await run("sub", "run", id)).toContain("Nothing new");
  const [state] = JSON.parse(await run("--json", "sub", "ls"));
  expect(state).toMatchObject({ here: true, interval: 1800, params: { name: "pond" } });
  const list = async () =>
    JSON.parse(await run("--json", "ls", "personal-source")) as {
      uri: string;
      title: string;
      gone?: boolean;
    }[];
  const saved = (await list()).find((r) => r.title === "Reed")!;
  expect(await run("read", saved.uri)).toContain("25 cm");
  fs.writeFileSync(file, "name,cm\nReed,26\nPine,20\n");
  await run("sub", "run", id);
  const after = await run("read", saved.uri);
  expect(after).toContain("26 cm");
  expect(after).toContain("original/");
  expect((await list()).find((r) => r.title === "Oak")?.gone).toBe(true);
  fs.writeFileSync(file, "name,mm\nReed,500\nPine,250\n");
  await expect(run("sub", "run", id)).rejects.toThrow();
  expect(await run("read", saved.uri)).toContain("26 cm");
  fs.writeFileSync(file, first);
  await run("sub", "run", id);
  expect(await run("read", saved.uri)).toContain("25 cm");
  await run("sub", "set", id, "--pause");
  expect(await run("sub", "ls")).toContain("paused");
});
