import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vite-plus/test";
import { readInput, select } from "../src/input.ts";
import { open } from "../src/state.ts";

const secrets = { get: async () => "fake-key" };
function temporary() {
  const dir = mkdtempSync(join(tmpdir(), "source-"));
  onTestFinished(() => rmSync(dir, { force: true, recursive: true }));
  return dir;
}

test("a credential goes only to the selected address and cannot reappear in a sample", async () => {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    seen.push(req.url!);
    if (req.url === "/away") res.writeHead(302, { Location: "/other" }).end();
    else if (req.url === "/echo") res.end(req.headers["x-key"]);
    else
      res
        .setHeader("X-Private", "never")
        .end(req.headers["x-key"] === "fake-key" ? "hello" : "denied");
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  onTestFinished(() => {
    server.close();
  });
  const get = (route: string) =>
    readInput(
      select({
        url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/${route}`,
        header: "X-Key",
      }),
      "club",
      secrets,
      tmpdir(),
    );
  expect(await get("ok")).toBe("hello");
  await expect(get("away")).rejects.toThrow(/Ask.*\/other/);
  await expect(get("echo")).rejects.toThrow(/key/);
  expect(seen).toEqual(["/ok", "/away", "/echo"]);
});

test("only adding a trailing slash to a public address needs no new decision", async () => {
  let location = "/oar/";
  const server = createServer((_, res) => res.writeHead(301, { Location: location }).end());
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  onTestFinished(() => {
    server.close();
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/oar`;
  const get = (header?: string) => readInput(select({ url, header }), "club", secrets, tmpdir());
  await expect(get()).rejects.toThrow(`Try ${url}/`);
  await expect(get("X-Key")).rejects.toThrow(/Ask/);
  for (location of ["/0ar", "/oar/?all", "https://club.example/oar/"]) {
    await expect(get()).rejects.toThrow(/Ask/);
  }
});

test("only a bounded file or the direct output of the chosen program is read", async () => {
  const file = join(temporary(), "export.csv");
  writeFileSync(file, "x".repeat(256 * 1024 + 1));
  await expect(readInput(select({ file }), "tank", secrets, tmpdir())).rejects.toThrow(/256/);
  const arg = "a & echo b";
  const command = JSON.stringify([
    process.execPath,
    "-e",
    "process.stdout.write(process.argv[1])",
    arg,
  ]);
  expect(await readInput(select({ command }), "desk", secrets, temporary())).toBe(arg);
});

test("a concurrent preview cannot overwrite another source's approved input", () => {
  const dir = temporary();
  const old = open(dir, "club");
  const source = {
    name: "club",
    context: "c",
    input: { kind: "file" as const, path: "a" },
    sample: "a",
    empty: false,
  };
  open(dir, "club").save(source);
  expect(() => old.save({ ...source, sample: "b" })).toThrow(/changed/);
  expect(open(dir, "club").source).toEqual(source);
  expect(() => open(dir, "../other")).toThrow();
});

// Windows needs special rights for links, and its scripts are no programs.
test.skipIf(process.platform === "win32")(
  "synced content never decides what runs, and an update of a program does not end the approval",
  async () => {
    const dir = temporary();
    const context = join(dir, "sowuu");
    mkdirSync(context);
    const program = (path: string, says: string) => {
      writeFileSync(path, `#!/bin/sh\necho ${says}\n`);
      chmodSync(path, 0o755);
      return path;
    };
    const synced = program(join(context, "read.sh"), "synced");
    const link = join(dir, "calendar");
    const ask = (...command: string[]) =>
      readInput(select({ command: JSON.stringify(command) }), "desk", secrets, context);
    for (const command of [[synced], ["/bin/sh", synced], ["/bin/sh", "-c", `. ${synced}`]])
      await expect(ask(...command)).rejects.toThrow(/outside the context directory/);

    symlinkSync(program(join(dir, "calendar-1"), "one"), link);
    const approved = select({ command: JSON.stringify([link]) });
    const read = () => readInput(approved, "desk", secrets, context);
    expect(await read()).toBe("one\n");
    rmSync(join(dir, "calendar-1"));
    rmSync(link);
    symlinkSync(program(join(dir, "calendar-2"), "two"), link);
    expect(await read()).toBe("two\n");
    rmSync(link);
    symlinkSync(synced, link);
    await expect(read()).rejects.toThrow(/outside the context directory/);
  },
);
