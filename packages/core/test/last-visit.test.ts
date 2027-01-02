import * as fs from "node:fs";
import { join } from "node:path";
import { DiskStorage, listen, SyncServer } from "@sowuu/server";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { Core } from "../src/core.ts";
import { format } from "../src/document.ts";
import { openReader } from "../src/reader.ts";
import { DeviceReports } from "../src/reports.ts";
import type { DeviceReport } from "../src/reports.ts";
import { eventually, openStore, startCore, tempDir } from "./helpers.ts";
import { met, twoDevices } from "./mail.ts";
import { NOTE, publish, twoMachines } from "./sync-helpers.ts";

const HOUR = 3_600_000;
const OVERVIEW = { shown: [], cards: [], lastVisit: true };

const writeNote = (
  core: Awaited<ReturnType<typeof startCore>>,
  id: string,
  body = `# ${id}\n\nFirst line.\n`,
) => core.write({ uri: `sowuu://personal/note/${id}`, files: { "index.md": body } });

const titles = (changes: { title: string }[]) => changes.map(({ title }) => title).sort();

test("changes seen on one device are not new on the other, while later edits stay new", async () => {
  const dir = tempDir();
  const { laptop, server: home, join } = await twoDevices(dir);
  await join();
  await met(laptop, home);

  const homeStart = home.changes({ since: "now" }).mark;
  for (let n = 1; n <= 6; n++) writeNote(laptop, `note-${n}`);
  await eventually(() =>
    expect(home.changes({ since: homeStart, overview: OVERVIEW }).changes).toHaveLength(6),
  );

  // Looking on the laptop shares the server sequence through its device report.
  const laptopView = laptop.changes({ since: "2020-01-01", overview: OVERVIEW });
  expect(laptopView.changes).toHaveLength(6);
  laptop.seen({ mark: laptopView.mark });

  await eventually(() => {
    expect(home.status().looked?.seq).toBeGreaterThan(0);
    expect(home.changes({ since: homeStart, overview: OVERVIEW }).changes).toEqual([]);
  });

  // `sowuu changes` and non-last-visit queries still report everything from their mark.
  expect(home.changes({ since: homeStart }).changes).toHaveLength(6);
  expect(
    home.changes({ since: homeStart, overview: { shown: [], cards: [] } }).changes,
  ).toHaveLength(6);

  // Something written after the visit, or a later edit to an already-seen note, stays new.
  writeNote(laptop, "between", "# between\n\nWritten in between.\n");
  writeNote(laptop, "note-2", "# note-2\n\nFirst line.\nSecond line.\n");
  await eventually(() =>
    expect(titles(home.changes({ since: homeStart, overview: OVERVIEW }).changes)).toEqual([
      "between",
      "note-2",
    ]),
  );
  const later = home.changes({ since: homeStart, overview: OVERVIEW }).changes;
  const edited = later.find(({ title }) => title === "note-2")!;
  expect(edited.change).toBe("changed");
  expect(edited.files?.[0]?.places?.flatMap((p) => p.added)).toEqual(["Second line."]);
});

test("clocks that are ahead or behind do not hide or repeat changes", async () => {
  const dir = tempDir();
  const { laptop, server: home, join } = await twoDevices(dir);
  await join();
  await met(laptop, home);

  const realNow = Date.now;
  let shift = 0;
  const spy = vi.spyOn(Date, "now").mockImplementation(() => realNow() + shift);
  onTestFinished(() => spy.mockRestore());

  const homeStart = home.changes({ since: "now" }).mark;
  for (let n = 1; n <= 3; n++) writeNote(laptop, `morning-${n}`);
  await eventually(() =>
    expect(home.changes({ since: homeStart, overview: OVERVIEW }).changes).toHaveLength(3),
  );

  // Laptop clock is 1 year ahead of home when its person looks.
  await laptop.sync();
  const firstView = laptop.changes({ since: "2020-01-01", overview: OVERVIEW });
  shift = 365 * 24 * HOUR;
  const { seq: seqAhead } = laptop.seen({ mark: firstView.mark });
  shift = 0;
  expect(seqAhead).toBeGreaterThan(0);
  await eventually(() => expect(home.status().looked).toEqual({ seq: seqAhead, time: null }));
  expect(home.changes({ since: homeStart, overview: OVERVIEW }).changes).toEqual([]);
  // Once the clock is corrected, looking again at the same place heals the saved visit time.
  expect(laptop.seen({ mark: firstView.mark }).seq).toBe(seqAhead);
  expect(laptop.store.db.kv<{ time: number }>("looked")!.time).toBeLessThanOrEqual(Date.now());

  // A change written on home (whose clock is behind laptop's future visit time) stays new.
  writeNote(home, "after-ahead");
  await eventually(() =>
    expect(titles(laptop.changes({ since: firstView.mark, overview: OVERVIEW }).changes)).toEqual([
      "after-ahead",
    ]),
  );
  expect(titles(home.changes({ since: homeStart, overview: OVERVIEW }).changes)).toEqual([
    "after-ahead",
  ]);

  // Laptop clock is now 1 hour behind home when its person looks again (with a newer seq).
  writeNote(home, "afternoon");
  await eventually(() =>
    expect(titles(laptop.changes({ since: firstView.mark, overview: OVERVIEW }).changes)).toEqual([
      "after-ahead",
      "afternoon",
    ]),
  );
  const secondView = laptop.changes({ since: firstView.mark, overview: OVERVIEW });
  shift = -HOUR;
  const { seq: seqBehind } = laptop.seen({ mark: secondView.mark });
  shift = 0;
  expect(seqBehind).toBeGreaterThan(seqAhead!);
  // Within 30 minutes a second `looked` waits, and rides along with the next report that goes out.
  laptop.here({ zone: "UTC" });
  await eventually(() => expect(home.status().looked?.seq).toBe(seqBehind));
  expect(home.changes({ since: homeStart, overview: OVERVIEW }).changes).toEqual([]);
});

test("unsent local edits, receive-only changes, and changes not yet on screen stay new", async () => {
  const dir = tempDir();
  const { laptop, server: home, join } = await twoDevices(dir);
  await join();
  await met(laptop, home);

  const homeStart = home.changes({ since: "now" }).mark;
  home.configure({ receiveOnly: true });
  // Written on a receive-only device: never reaches the server or the laptop.
  writeNote(home, "home-only");
  writeNote(laptop, "shared-one");
  writeNote(laptop, "shared-two");
  await eventually(() =>
    expect(titles(home.changes({ since: homeStart, overview: OVERVIEW }).changes)).toEqual([
      "home-only",
      "shared-one",
      "shared-two",
    ]),
  );

  // Capture a stale Overview mark on laptop before a third synced note arrives.
  await laptop.sync();
  const staleMark = laptop.changes({ since: "2020-01-01", overview: OVERVIEW }).mark;
  writeNote(laptop, "arrived-later");
  await eventually(() =>
    expect(home.read({ uri: "sowuu://personal/note/arrived-later" })).toBeTruthy(),
  );

  // Clicking the stale Overview only marks changes up to `staleMark` as seen.
  const { seq } = laptop.seen({ mark: staleMark });
  await eventually(() => expect(home.status().looked?.seq).toBe(seq));
  expect(titles(home.changes({ since: homeStart, overview: OVERVIEW }).changes)).toEqual([
    "arrived-later",
    "home-only",
  ]);

  // A receive-only device does not send reports when its person looks.
  const homeMark = home.changes({ since: homeStart, overview: OVERVIEW }).mark;
  expect(home.seen({ mark: homeMark }).seq).toBeGreaterThan(0);
  expect(home.store.db.kv("looked")).toBeUndefined();
  expect(laptop.status().looked).toBeNull();
});

test("a refused commit caps the reported sequence below what this device could not show", async () => {
  const { a, b } = await twoMachines();
  a.store.put("personal/note/first", { "index.md": "one\n" });
  await a.cycle();
  await b.cycle();
  const beforeRefused = b.sync.syncedPlace(b.store.lastMove());
  expect(beforeRefused?.seq).toBeGreaterThan(0);

  // A newer format commit on NOTE is refused by b, while a later commit on another note succeeds.
  await publish(a, NOTE, { minFormat: 99 });
  a.store.put("personal/note/after", { "index.md": "after\n" });
  await a.cycle();
  await b.cycle();
  expect(b.sync.status().rejected).toHaveLength(1);
  expect(b.sync.syncedPlace(b.store.lastMove())).toEqual(beforeRefused);
});

test("pushing past an unpulled commit from another device does not skip over it", async () => {
  const { world, a, b } = await twoMachines();
  const base = a.sync.syncedPlace(a.store.lastMove());
  expect(base?.seq).toBeGreaterThan(0);

  // `b` pushes seq N+1 while `a` has not pulled it; `a` then pushes its own note at seq N+2 via sendFirst.
  b.store.put("personal/note/from-b", { "index.md": "from b\n" });
  await b.cycle();
  a.store.put("personal/note/from-a", { "index.md": "from a\n" });
  expect(await a.sync.sendFirst("personal/note/from-a", null)).toBe(true);
  // `a` has not pulled `from-b`, so its contiguous synced sequence stays at `base`.
  expect(a.sync.syncedPlace(a.store.lastMove())).toEqual(base);

  // Once `a` pulls `from-b`, its synced sequence advances past both commits.
  await world.settle();
  expect(a.sync.syncedPlace(a.store.lastMove())?.seq).toBeGreaterThan(base!.seq);
});

test("single device, v0.9.1 reports, and sandboxed readers neither break nor count as visits", async () => {
  const dir = tempDir();
  const solo = await startCore(dir, "solo");
  writeNote(solo, "one");
  const view = solo.changes({ since: "2020-01-01", overview: OVERVIEW });
  expect(solo.status().looked).toBeNull();
  expect(solo.seen({ mark: view.mark })).toEqual({ seq: null });
  expect(solo.store.db.kv("looked")).toBeUndefined();

  // Reports from v0.9.1 (without `looked`) or with invalid `looked` fields are ignored safely.
  const report = (extra: Record<string, unknown>) => {
    const meta = { name: "Older", platform: "linux", version: "0.9.1", ...extra };
    solo.store.put(
      "personal/system/device/older",
      { "index.md": format(meta, "") },
      { kind: "system" },
    );
    solo.store.flush();
  };
  report({});
  report({ looked: { time: "bad", seq: 0 } });
  expect(solo.status().looked).toBeNull();

  // Sandboxed readers (limited runs) can read changes without recording a visit.
  await solo.stop();
  const reader = await openReader(solo.home);
  onTestFinished(() => reader.close());
  expect((await reader.client.changes({ since: "2020-01-01" })).changes).toHaveLength(1);
  await expect(reader.client.seen({ mark: view.mark })).rejects.toThrow(
    /background process|reach/i,
  );
});

test("looked reports go out at most once in 30 minutes and ride with any report sent sooner", async () => {
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
  const store = openStore(tempDir());
  let now: Partial<DeviceReport> = {};
  const about = { name: "laptop", platform: "linux", version: "1", left: false };
  const reports = new DeviceReports(
    store,
    () => ({ ...about, extensions: {}, subscriptions: {}, quiet: {}, ...now }),
    () => true,
  );
  const stored = () => store.history("personal/system/device/laptop").length;
  const latest = () =>
    store.list("personal/system/device/laptop", { system: true })[0]?.meta.looked;
  const after = async (ms: number, report: Partial<DeviceReport>) => {
    now = report;
    reports.touch();
    await vi.advanceTimersByTimeAsync(ms);
    return stored();
  };

  // Initial startup report, then the first visit goes out without waiting 30 minutes.
  expect(await after(3000, {})).toBe(1);
  expect(await after(3000, { looked: { time: 1000, seq: 6, mark: "m6" } })).toBe(2);
  expect(latest()).toEqual({ time: 1000, seq: 6, mark: "m6" });

  // Further visits within 30 minutes do not write extra reports.
  expect(await after(5 * 60_000, { looked: { time: 2000, seq: 7, mark: "m7" } })).toBe(2);
  expect(await after(5 * 60_000, { looked: { time: 3000, seq: 8, mark: "m8" } })).toBe(2);

  // When another report goes out anyway, the latest `looked` rides along.
  expect(
    await after(3000, {
      looked: { time: 3000, seq: 8, mark: "m8" },
      subscriptions: { mail: { kind: "error", since: 1 } },
    }),
  ).toBe(3);
  expect(latest()).toEqual({ time: 3000, seq: 8, mark: "m8" });

  // Another visit right after waits the full 30 minutes before writing on its own.
  expect(
    await after(10 * 60_000, {
      looked: { time: 4000, seq: 9, mark: "m9" },
      subscriptions: { mail: { kind: "error", since: 1 } },
    }),
  ).toBe(3);
  await vi.advanceTimersByTimeAsync(21 * 60_000);
  expect(stored()).toBe(4);
  expect(latest()).toEqual({ time: 4000, seq: 9, mark: "m9" });
});

test("a server restored from a backup cannot hide new changes that reuse old numbers", async () => {
  const dir = tempDir();
  const dataDir = join(dir, "server");
  const startAt = async (source: string, port = 0) => {
    const server = new SyncServer({
      dataDir: source,
      storage: new DiskStorage(join(source, "blobs")),
    });
    const listening = await listen(server, { port, hostname: "127.0.0.1" });
    return {
      port: listening.port,
      server: `http://127.0.0.1:${listening.port}`,
      token: server.accessToken,
      close: listening.close,
    };
  };
  let running = await startAt(dataDir);
  onTestFinished(() => running.close());

  const [laptop, home, phone] = await Promise.all([
    startCore(dir, "laptop"),
    startCore(dir, "home"),
    startCore(dir, "phone"),
  ]);
  await laptop.connect({ server: running.server, token: running.token });
  await home.join({ invite: await laptop.invite() });
  await phone.join({ invite: await laptop.invite() });
  await met(laptop, home, phone);

  writeNote(laptop, "before-backup");
  await eventually(() =>
    expect(phone.read({ uri: "sowuu://personal/note/before-backup" })).toBeTruthy(),
  );
  await Promise.all([laptop.sync(), home.sync(), phone.sync()]);
  // Stop phone at the backup point; it will write new notes after the restore.
  await phone.stop();

  // Take a backup of the server here, before the next batch of changes and the laptop's visit.
  const backup = join(dir, "backup");
  await running.close();
  fs.cpSync(dataDir, backup, { recursive: true });
  running = await startAt(dataDir, running.port);

  for (let n = 1; n <= 5; n++) writeNote(laptop, `old-${n}`);
  await eventually(() => expect(home.read({ uri: "sowuu://personal/note/old-5" })).toBeTruthy());
  await eventually(() => laptop.sync());
  const beforeRestore = laptop.changes({ since: "2020-01-01", overview: OVERVIEW });
  const { seq: oldSeq } = laptop.seen({ mark: beforeRestore.mark });
  expect(oldSeq).toBeGreaterThan(0);
  await eventually(() => expect(home.status().looked?.seq).toBe(oldSeq));
  const homeBefore = home.changes({ since: "now" }).mark;

  // Stop both laptop and home; restore the server to the backup.
  await laptop.stop();
  await home.stop();
  await running.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.cpSync(backup, dataDir, { recursive: true });
  running = await startAt(dataDir, running.port);

  const sync = (core: Core) => eventually(() => core.sync());
  // Phone writes 5 brand-new notes on the restored server; they reuse the exact seq numbers laptop saw.
  const phoneBack = new Core(phone.home, { userHome: join(dir, "phone-user") });
  onTestFinished(async () => {
    if (phoneBack.store.db.sql.isOpen) await phoneBack.stop();
  });
  await phoneBack.start();
  const phoneBefore = phoneBack.changes({ since: "now" }).mark;
  for (let n = 1; n <= 5; n++) writeNote(phoneBack, `after-restore-${n}`);
  await sync(phoneBack);
  await sync(phoneBack);

  // Home comes back (sees isRestored, pulls after-restore-1..5 at the reused seq numbers) and syncs with phone.
  const homeBack = new Core(home.home, { userHome: join(dir, "home-user") });
  onTestFinished(async () => {
    if (homeBack.store.db.sql.isOpen) await homeBack.stop();
  });
  await homeBack.start();
  await sync(homeBack);
  await sync(phoneBack);

  // None of the new notes written after the restore may be hidden on home or phone by laptop's old report.
  const homeNew = titles(homeBack.changes({ since: homeBefore, overview: OVERVIEW }).changes);
  const phoneNew = titles(phoneBack.changes({ since: phoneBefore, overview: OVERVIEW }).changes);
  for (let n = 1; n <= 5; n++) {
    expect(homeNew).toContain(`after-restore-${n}`);
    expect(phoneNew).toContain(`after-restore-${n}`);
  }
  expect(homeBack.status().looked).toBeNull();
  expect(phoneBack.status().looked).toBeNull();

  // When laptop comes back to the restored server, its own looked sequence comes down to the new server.
  const laptopBack = new Core(laptop.home, { userHome: join(dir, "laptop-user") });
  onTestFinished(async () => {
    if (laptopBack.store.db.sql.isOpen) await laptopBack.stop();
  });
  await laptopBack.start();
  await sync(laptopBack);
  await sync(laptopBack);
  expect(laptopBack.store.db.kv("looked")).toBeUndefined();
  // Even if an old higher sequence were still stored locally, a new visit brings it down.
  laptopBack.store.db.setKv("looked", { time: Date.now(), seq: oldSeq! + 50, mark: "stale-mark" });
  const laptopAfter = laptopBack.changes({ since: "2020-01-01", overview: OVERVIEW });
  const { seq: nextSeq } = laptopBack.seen({ mark: laptopAfter.mark });
  expect(nextSeq).toBeLessThan(oldSeq! + 50);
  expect(laptopBack.store.db.kv<{ seq: number }>("looked")?.seq).toBe(nextSeq);
});

test("a revoked device that joins again does not hide changes made while it was gone", async () => {
  const dir = tempDir();
  const { laptop, server: home, join } = await twoDevices(dir);
  await join();
  await met(laptop, home);

  writeNote(laptop, "before-revoke");
  await eventually(() =>
    expect(home.read({ uri: "sowuu://personal/note/before-revoke" })).toBeTruthy(),
  );
  await laptop.sync();
  const { mark } = laptop.changes({ since: "2020-01-01", overview: OVERVIEW });
  const { seq } = laptop.seen({ mark });
  await eventually(() => expect(home.status().looked?.seq).toBe(seq));

  // Revoke laptop on home; its old report is forgotten and new changes happen while it is gone.
  await laptop.disconnect();
  await home.revoke({ device: laptop.store.device.id });
  const homeBefore = home.changes({ since: "now" }).mark;
  writeNote(home, "while-revoked");
  await home.sync();
  expect(home.status().looked).toBeNull();

  // Laptop joins the space again; `while-revoked` stays new on home and laptop's old visit only covers `before-revoke`.
  await laptop.join({ invite: await home.invite() });
  await laptop.sync();
  await home.sync();
  expect(titles(home.changes({ since: homeBefore, overview: OVERVIEW }).changes)).toEqual([
    "while-revoked",
  ]);
});

test("a visit recorded before local edits finish syncing is sent once sync assigns their server numbers", async () => {
  const dir = tempDir();
  const { laptop, server: home, join } = await twoDevices(dir);
  await join();
  await met(laptop, home);

  const homeStart = home.changes({ since: "now" }).mark;
  for (let n = 1; n <= 3; n++) writeNote(laptop, `before-sync-${n}`);
  // The person interacts with the Overview right after writing, before the background sync uploads them.
  const viewed = laptop.changes({ since: "2020-01-01", overview: OVERVIEW }).mark;
  laptop.seen({ mark: viewed });

  await eventually(() =>
    expect(home.read({ uri: "sowuu://personal/note/before-sync-3" })).toBeTruthy(),
  );
  // Without calling `seen` again, the pending visit reaches `home` once `laptop` finishes syncing.
  await eventually(() =>
    expect(home.changes({ since: homeStart, overview: OVERVIEW }).changes).toEqual([]),
  );

  // A note written after the look still shows up as new on the other device.
  writeNote(laptop, "after-look");
  await eventually(() =>
    expect(titles(home.changes({ since: homeStart, overview: OVERVIEW }).changes)).toEqual([
      "after-look",
    ]),
  );
});

test("on a newly joined device, what arrived after another device's last visit stays new even if written earlier", async () => {
  const dir = tempDir();
  const { laptop, server: home, join } = await twoDevices(dir);
  await join();
  await met(laptop, home);

  const oldTime = Date.now() - 90 * 24 * HOUR;
  const recentDay = new Date(Date.now() - 6 * 24 * HOUR).toLocaleDateString("sv");
  // Old notes from months ago, already seen on laptop.
  for (let n = 1; n <= 3; n++) {
    writeNote(laptop, `old-seen-${n}`);
    laptop.store.db.run(
      "UPDATE revisions SET data = json_set(data, '$.time', ?) WHERE id = ?",
      oldTime,
      laptop.store.head(`personal/note/old-seen-${n}`)!.id,
    );
  }
  await laptop.sync();
  await home.sync();
  await eventually(() =>
    expect(home.read({ uri: "sowuu://personal/note/old-seen-3" })).toBeTruthy(),
  );
  await laptop.sync();
  const seenView = laptop.changes({ since: "2020-01-01", overview: OVERVIEW });
  const { seq: seenSeq } = laptop.seen({ mark: seenView.mark });
  expect(seenSeq).toBeGreaterThan(0);
  await laptop.sync();

  // Two genuinely new notes arrive on the server AFTER laptop looked: one written now, one backdated 20 days ago.
  writeNote(laptop, "new-fresh");
  writeNote(laptop, "new-offline-old");
  laptop.store.db.run(
    "UPDATE revisions SET data = json_set(data, '$.time', ?) WHERE id = ?",
    Date.now() - 20 * 24 * HOUR,
    laptop.store.head("personal/note/new-offline-old")!.id,
  );
  await laptop.sync();

  // A third device joins fresh from scratch.
  const tablet = await startCore(dir, "tablet");
  await tablet.join({ invite: await laptop.invite() });
  await tablet.sync();
  await eventually(() => expect(tablet.status().looked?.seq).toBe(seenSeq));

  // Overview since last visit shows both genuinely new notes (even the 20-day-old offline one) and none of the old seen ones.
  expect(titles(tablet.changes({ since: recentDay, overview: OVERVIEW }).changes)).toEqual([
    "new-fresh",
    "new-offline-old",
  ]);
  // Switching to Past 7 days (not lastVisit) shows only what was written in the last 7 days.
  expect(
    titles(tablet.changes({ since: recentDay, overview: { shown: [], cards: [] } }).changes),
  ).toEqual(["new-fresh"]);
});
