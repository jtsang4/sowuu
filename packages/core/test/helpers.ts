import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DiskStorage, listen, SyncServer } from "@sowuu/server";
import { onTestFinished, vi } from "vite-plus/test";
import { createConfig } from "../src/config.ts";
import { Core } from "../src/core.ts";
import type { CoreOptions } from "../src/core.ts";
import { Store } from "../src/store.ts";
import type { StoreOptions } from "../src/store.ts";

export function tempDir(): string {
  const dir = fs.mkdtempSync(join(tmpdir(), "sowuu-test-"));
  onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export function openStore(
  dir: string,
  name = "laptop",
  options: Partial<StoreOptions> = {},
): Store {
  const store = new Store({
    root: join(dir, "context"),
    home: join(dir, "home"),
    device: { id: name, name, slug: name },
    ...options,
  });
  // Windows does not delete a directory while a file in it is open.
  onTestFinished(() => {
    if (store.db.sql.isOpen) store.db.close();
  });
  return store;
}

export function write(store: Store, file: string, content: string | Uint8Array): void {
  const target = join(store.root, file);
  fs.mkdirSync(dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
}

export function read(store: Store, file: string): string | null {
  const target = join(store.root, file);
  return fs.existsSync(target) ? fs.readFileSync(target, "utf8") : null;
}

export const eventually = <T>(check: () => T | Promise<T>) =>
  vi.waitFor(check, { timeout: 30_000, interval: 50 });
export async function startCore(
  dir: string,
  name: string,
  options: CoreOptions = {},
  deviceName = name,
): Promise<Core> {
  const home = join(dir, name);
  createConfig(home, { root: join(dir, `${name}-context`), name: deviceName });
  const core = new Core(home, options);
  onTestFinished(() => core.stop());
  await core.start();
  await core.extensions.reconcile();
  return core;
}

export function files(dir: string, content: Record<string, string | object>): void {
  for (const [name, text] of Object.entries(content)) {
    fs.mkdirSync(join(dir, name, ".."), { recursive: true });
    fs.writeFileSync(join(dir, name), typeof text === "string" ? text : JSON.stringify(text));
  }
}

export function commitAll(repo: string, message: string): void {
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" });
  if (!fs.existsSync(join(repo, ".git"))) git("init", "-q", "-b", "main");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", message);
}

/** A real sync server. The result is what `connect` takes. */
export async function startServer(dir: string, name = "server") {
  const dataDir = join(dir, name);
  const server = new SyncServer({ dataDir, storage: new DiskStorage(join(dataDir, "blobs")) });
  const { port, close } = await listen(server, { port: 0, hostname: "127.0.0.1" });
  onTestFinished(() => close());
  return { server: `http://127.0.0.1:${port}`, token: server.accessToken };
}
