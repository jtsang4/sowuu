import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { findMeans } from "../src/means.ts";

const temps: string[] = [];
const makeTemp = () => {
  const dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "means-lookup-")));
  temps.push(dir);
  return dir;
};

afterEach(() => {
  vi.unstubAllEnvs();
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true });
});

const makeExe = (dir: string, name: string) => {
  const file = join(dir, process.platform === "win32" ? `${name}.cmd` : name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, process.platform === "win32" ? "@echo ok\r\n" : "#!/bin/sh\necho ok\n", {
    mode: 0o755,
  });
  return file;
};

test("paths with spaces, quotes, and subcommands are found", async () => {
  const dir = makeTemp();
  const spaced = join(dir, "My Tools");
  const file = makeExe(spaced, "post mailer");
  expect(await findMeans(file, "/context")).toMatchObject({
    name: process.platform === "win32" ? "post mailer.cmd" : "post mailer",
    path: file,
  });
  expect(await findMeans(`"${file}" send --to jo@example.org`, "/context")).toMatchObject({
    path: file,
  });
  for (const given of [`${file} send --to jo@example.org`, `'${file}' send`])
    expect(await findMeans(given, "/context")).toMatchObject({ path: file });
});

test("what comes with the system is no means by its name alone, and what the person installed is", async () => {
  const dir = makeTemp();
  const system = { darwin: ["mail", "mail Pekka", "write to Jo"], win32: ["write", "notepad"] };
  const ofSystem = system[process.platform as keyof typeof system] ?? [];
  for (const name of ofSystem) expect(await findMeans(name, "/context"), name).toBeNull();
  if (process.platform === "darwin") {
    vi.stubEnv("PATH", ["/usr/bin/.", "/bin/"].join(delimiter));
    expect(await findMeans("mail", "/context")).toBeNull();
    vi.unstubAllEnvs();
  }
  // Somebody who writes the full path means it. On Linux, /usr/bin also has what the person installed.
  if (process.platform !== "win32")
    expect(await findMeans("/usr/bin/env", "/context")).toMatchObject({ path: "/usr/bin/env" });
  if (process.platform === "linux")
    expect(await findMeans("env", "/context")).toMatchObject({ name: "env" });
  const mine = makeExe(join(dir, "bin"), "mail");
  vi.stubEnv("PATH", [join(dir, "bin"), process.env.PATH ?? ""].join(delimiter));
  expect(await findMeans("mail", "/context")).toEqual({ name: "mail", path: mine });
});

test.skipIf(process.platform === "win32")(
  "symlinks to real programs work, while broken links, dirs, and links into context are rejected",
  async () => {
    const dir = makeTemp();
    const root = join(dir, "context");
    fs.mkdirSync(join(root, "personal/note"), { recursive: true });
    const target = makeExe(join(dir, "cellar"), "post-real");
    const link = join(dir, "bin/post");
    fs.mkdirSync(join(dir, "bin"), { recursive: true });
    fs.symlinkSync(target, link);
    const broken = join(dir, "bin/broken");
    fs.symlinkSync(join(dir, "does-not-exist"), broken);
    const dirLink = join(dir, "bin/adir");
    fs.symlinkSync(join(dir, "cellar"), dirLink);
    const insideTarget = makeExe(join(root, "personal/note"), "evil");
    const insideLink = join(dir, "bin/evil");
    fs.symlinkSync(insideTarget, insideLink);

    vi.stubEnv("PATH", join(dir, "bin"));
    expect(await findMeans("post", root)).toEqual({ name: "post", path: link });
    expect(await findMeans("broken", root)).toBeNull();
    expect(await findMeans("adir", root)).toBeNull();
    expect(await findMeans("evil", root)).toBeNull();
  },
);
