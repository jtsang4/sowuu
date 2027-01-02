import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as http from "node:http";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { call } from "../src/ipc.ts";
import { Watcher } from "../src/watcher.ts";
import { openStore, tempDir, write } from "./helpers.ts";

class StubWatcher extends EventEmitter {
  closed = false;
  close(): void {
    this.closed = true;
  }
  ref(): this {
    return this;
  }
  unref(): this {
    return this;
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("recovers within a few seconds after the file watcher reports an error", async () => {
  const dir = tempDir();
  const store = openStore(dir);
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => errors.mockRestore());

  const broken = new StubWatcher();
  let opens = 0;
  const watch = ((...args: Parameters<typeof fs.watch>) => {
    opens++;
    if (opens === 1) {
      setTimeout(
        () => broken.emit("error", Object.assign(new Error("EMFILE"), { code: "EMFILE" })),
        50,
      );
      return broken as unknown as fs.FSWatcher;
    }
    return fs.watch(...args);
  }) as typeof fs.watch;

  const watcher = new Watcher(store, () => {}, { watch, probeWait: 500, retryDelay: 200 });
  onTestFinished(() => watcher.stop());
  await watcher.start();

  // Wait past the 3 s startup settling scan so only a restarted watcher can find the next edit.
  await sleep(3300);
  expect(opens).toBeGreaterThanOrEqual(2);
  write(store, "personal/note/after-error/index.md", "# After error\n\nRecovered.\n");
  await vi.waitFor(
    () => expect(store.read("personal/note/after-error")?.body).toContain("Recovered."),
    { timeout: 4000, interval: 50 },
  );
  expect(errors).toHaveBeenCalled();
});

test("notices a watcher that delivers no events and still finds edits within a few seconds", async () => {
  const dir = tempDir();
  const store = openStore(dir);
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => errors.mockRestore());

  const deaf = new StubWatcher();
  let opens = 0;
  const watch = ((...args: Parameters<typeof fs.watch>) => {
    opens++;
    if (opens === 1) return deaf as unknown as fs.FSWatcher;
    return fs.watch(...args);
  }) as typeof fs.watch;

  const watcher = new Watcher(store, () => {}, { watch, probeWait: 300, retryDelay: 100 });
  onTestFinished(() => watcher.stop());
  await watcher.start();

  await vi.waitFor(() => expect(opens).toBe(2), { timeout: 4000, interval: 50 });
  expect(deaf.closed).toBe(true);
  write(store, "personal/note/after-silence/index.md", "# After silence\n\nHeard.\n");
  await vi.waitFor(
    () => expect(store.read("personal/note/after-silence")?.body).toContain("Heard."),
    { timeout: 4000, interval: 50 },
  );
});

test("restarts a watcher that goes silently deaf after working at first", async () => {
  const dir = tempDir();
  const store = openStore(dir);
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => errors.mockRestore());

  let muted = false;
  let opens = 0;
  const watch = ((
    path: fs.PathLike,
    options: fs.WatchOptions,
    listener?: fs.WatchListener<string>,
  ) => {
    opens++;
    if (opens === 1) {
      return fs.watch(path, { ...options, encoding: "utf8" }, (event, file) => {
        if (!muted) listener?.(event, file);
      });
    }
    return fs.watch(path, { ...options, encoding: "utf8" }, listener);
  }) as typeof fs.watch;

  const watcher = new Watcher(store, () => {}, {
    watch,
    fullScan: 400,
    probeWait: 300,
    retryDelay: 100,
  });
  onTestFinished(() => watcher.stop());
  await watcher.start();

  write(store, "personal/note/initial/index.md", "# Initial\n");
  await vi.waitFor(() => expect(store.read("personal/note/initial")).not.toBeNull(), {
    timeout: 4000,
    interval: 50,
  });

  // Silence the watcher after it has proven alive; the next full scan catches the missed edit and probes it.
  muted = true;
  write(store, "personal/note/missed/index.md", "# Missed\n");
  await vi.waitFor(() => expect(opens).toBe(2), { timeout: 4000, interval: 50 });

  write(store, "personal/note/heard-again/index.md", "# Heard again\n");
  await vi.waitFor(() => expect(store.read("personal/note/heard-again")).not.toBeNull(), {
    timeout: 4000,
    interval: 50,
  });
});

test("does not restart a slow but healthy watcher when an event arrives before the probe expires", async () => {
  const dir = tempDir();
  const store = openStore(dir);
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => errors.mockRestore());

  let opens = 0;
  const watch = ((
    _path: fs.PathLike,
    _options: fs.WatchOptions,
    listener?: fs.WatchListener<string>,
  ) => {
    opens++;
    const slow = new StubWatcher();
    // Deliver the probe event late (well after 200 ms startup delay, still before probeWait).
    setTimeout(() => listener?.("change", ".sowuu"), 700);
    return slow as unknown as fs.FSWatcher;
  }) as typeof fs.watch;

  const watcher = new Watcher(store, () => {}, { watch, probeWait: 1000, retryDelay: 100 });
  onTestFinished(() => watcher.stop());
  await watcher.start();

  await sleep(1500);
  expect(opens).toBe(1);
  expect(errors).not.toHaveBeenCalled();
});

test("keeps the real fs.watch open and logs nothing when left alone past the probe window", async () => {
  const dir = tempDir();
  const store = openStore(dir);
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => errors.mockRestore());

  let opens = 0;
  const watch = ((...args: Parameters<typeof fs.watch>) => {
    opens++;
    return fs.watch(...args);
  }) as typeof fs.watch;

  const watcher = new Watcher(store, () => {}, { watch, probeWait: 1500, retryDelay: 100 });
  onTestFinished(() => watcher.stop());
  await watcher.start();

  await sleep(2500);
  expect(opens).toBe(1);
  expect(errors).not.toHaveBeenCalled();

  write(store, "personal/note/real-watch/index.md", "# Real watch\n\nHeard.\n");
  await vi.waitFor(() => expect(store.read("personal/note/real-watch")?.body).toContain("Heard."), {
    timeout: 4000,
    interval: 50,
  });
  expect(opens).toBe(1);
  expect(errors).not.toHaveBeenCalled();
});

test("stops probing after two vain restarts and relies on regular scans", async () => {
  const dir = tempDir();
  const store = openStore(dir);
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => errors.mockRestore());

  let opens = 0;
  const watch = (() => {
    opens++;
    return new StubWatcher() as unknown as fs.FSWatcher;
  }) as unknown as typeof fs.watch;

  const watcher = new Watcher(store, () => {}, {
    watch,
    fullScan: 300,
    probeWait: 150,
    retryDelay: 50,
  });
  onTestFinished(() => watcher.stop());
  await watcher.start();

  await vi.waitFor(
    () =>
      expect(
        errors.mock.calls.some(([msg]) => String(msg).includes("relying on regular scans")),
      ).toBe(true),
    { timeout: 4000, interval: 50 },
  );
  expect(opens).toBe(3);
  expect(errors).toHaveBeenCalledTimes(3);

  // Set `.sowuu` mtime to an older sentinel so any future touch would be caught immediately.
  const marker = join(store.root, ".sowuu");
  const sentinel = new Date(Date.now() - 60_000);
  fs.utimesSync(marker, sentinel, sentinel);
  const marked = fs.statSync(marker).mtimeMs;

  write(store, "personal/note/via-scan/index.md", "# Via scan\n\nFound.\n");
  await vi.waitFor(() => expect(store.read("personal/note/via-scan")?.body).toContain("Found."), {
    timeout: 4000,
    interval: 50,
  });

  await sleep(600);
  expect(opens).toBe(3);
  expect(errors).toHaveBeenCalledTimes(3);
  expect(fs.statSync(marker).mtimeMs).toBe(marked);
});

test.skipIf(process.platform === "win32")(
  "IPC calls do not fail on a stale keep-alive socket when the server closes idle connections",
  async () => {
    const home = join(tempDir(), "home");
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    const sock = join(home, "daemon.sock");
    let srvSocket: import("node:net").Socket | undefined;
    const server = http.createServer((_, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ ok: true }));
    });
    server.on("connection", (socket) => (srvSocket = socket));
    await new Promise<void>((resolve) => server.listen(sock, resolve));
    onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));

    expect(await call(home, "status")).toEqual({ ok: true });
    await sleep(10);
    srvSocket?.end();
    expect(await call(home, "status")).toEqual({ ok: true });
  },
);
