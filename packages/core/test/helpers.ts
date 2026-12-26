import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { onTestFinished } from "vite-plus/test";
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
