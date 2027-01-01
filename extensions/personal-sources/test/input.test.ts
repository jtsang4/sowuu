import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
    );
  expect(await get("ok")).toBe("hello");
  await expect(get("away")).rejects.toThrow();
  await expect(get("echo")).rejects.toThrow(/key/);
  expect(seen).toEqual(["/ok", "/away", "/echo"]);
});

test("only a bounded file or the direct output of the chosen program is read", async () => {
  const file = join(temporary(), "export.csv");
  writeFileSync(file, "x".repeat(256 * 1024 + 1));
  await expect(readInput(select({ file }), "tank", secrets)).rejects.toThrow(/256/);
  const arg = "a & echo b";
  const command = JSON.stringify([
    process.execPath,
    "-e",
    "process.stdout.write(process.argv[1])",
    arg,
  ]);
  expect(await readInput(select({ command }), "desk", secrets)).toBe(arg);
});

test("a concurrent preview cannot overwrite another source's approved input", () => {
  const dir = temporary();
  const old = open(dir, "club");
  const source = {
    name: "club",
    input: { kind: "file" as const, path: "a" },
    sample: "a",
    empty: false,
  };
  open(dir, "club").save(source);
  expect(() => old.save({ ...source, sample: "b" })).toThrow(/changed/);
  expect(open(dir, "club").source).toEqual(source);
  expect(() => open(dir, "../other")).toThrow();
});
