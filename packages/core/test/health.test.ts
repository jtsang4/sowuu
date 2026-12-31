import * as fs from "node:fs";
import { join } from "node:path";
import { DiskStorage, SyncServer } from "@sowuu/server";
import type { BlobStorage } from "@sowuu/server";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { tempDir } from "./helpers.ts";

function start(change: (storage: DiskStorage) => Partial<BlobStorage> = () => ({})) {
  const dataDir = join(tempDir(), "server");
  const disk = new DiskStorage(join(dataDir, "blobs"));
  const storage: BlobStorage = {
    put: (key, content) => disk.put(key, content),
    get: (key) => disk.get(key),
    delete: (key) => disk.delete(key),
    ...change(disk),
  };
  const server = new SyncServer({ dataDir, storage });
  let isOpen = true;
  const close = () => {
    if (isOpen) server.close();
    isOpen = false;
  };
  onTestFinished(close);
  const health = async () => {
    const response = await server.app.request("/health");
    return { code: response.status, text: await response.text() };
  };
  return { dataDir, health, close };
}

test("anybody can ask whether the server works, and nothing stays behind", async () => {
  const { dataDir, health } = start();
  const { code, text } = await health();
  expect(code).toBe(200);
  const { started, ...rest } = JSON.parse(text) as { started: string };
  expect(rest).toEqual({ status: "ok", version: "0.0.0", database: "ok", storage: "ok" });
  expect(Date.now() - Date.parse(started)).toBeLessThan(60_000);
  const files = fs.readdirSync(join(dataDir, "blobs"), { recursive: true, withFileTypes: true });
  expect(files.filter((file) => file.isFile())).toEqual([]);
});

test("a part that does not work is named, and its reason is only in the log", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => log.mockRestore());
  const full = start(() => ({ put: () => Promise.reject(new Error("no space at /secret")) }));
  const { code, text } = await full.health();
  expect(code).toBe(503);
  expect(JSON.parse(text)).toMatchObject({ status: "failing", database: "ok", storage: "failing" });
  expect(text).not.toContain("secret");
  expect(String(log.mock.calls[0]?.[1])).toContain("no space at /secret");

  const lost = start(() => ({ get: async () => null }));
  expect((await lost.health()).code).toBe(503);

  const broken = start();
  broken.close();
  expect(JSON.parse((await broken.health()).text)).toMatchObject({
    status: "failing",
    database: "failing",
    storage: "ok",
  });
});

test("many questions are one attempt, and a recovery shows", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => void vi.useRealTimers());
  let attempts = 0;
  let isDown = false;
  const { health } = start((disk) => ({
    put: async (key, content) => {
      attempts++;
      if (isDown) throw new Error("down");
      await disk.put(key, content);
    },
  }));
  await Promise.all([health(), health(), health()]);
  expect(attempts).toBe(1);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => log.mockRestore());
  isDown = true;
  expect((await health()).code).toBe(200);
  vi.setSystemTime(Date.now() + 10_000);
  expect((await health()).code).toBe(503);
  isDown = false;
  vi.setSystemTime(Date.now() + 10_000);
  expect((await health()).code).toBe(200);
});
