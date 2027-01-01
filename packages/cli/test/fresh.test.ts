import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OverviewItem } from "@sowuu/core/core";
import { expect, test } from "vite-plus/test";
import { removeDir } from "../../core/test/remove-dir.ts";
import {
  IDLE_STALE,
  isNewUrgent,
  OFFLINE_STALE,
  sandboxNotice,
  staleNotice,
  urgentNotice,
  urgentWaiting,
} from "../src/fresh.ts";

const NOW = Date.UTC(2027, 0, 2, 12, 0);
const ago = (time: number, now = NOW) => {
  const mins = Math.round((now - time) / 60_000);
  if (mins < 60) return `${mins} min ago`;
  return mins < 2880 ? `${Math.round(mins / 60)} h ago` : `${Math.round(mins / 1440)} days ago`;
};
const dateAndTime = (time: number) => new Date(time).toISOString().slice(0, 16).replace("T", " ");

const space = (
  over: Partial<{
    name: string;
    state: "syncing" | "idle" | "offline";
    lastSync: number | null;
    hasOthers: boolean;
  }> = {},
) => ({
  name: "personal",
  server: "https://sync.example",
  state: "idle" as const,
  error: null,
  lastSync: NOW - 10_000,
  cursor: 1,
  unsent: 0,
  rejected: [],
  hasOthers: true,
  ...over,
});

const devices = [
  { id: "a", name: "Laptop", slug: "laptop", here: true },
  { id: "b", name: "Studio", slug: "studio", here: false },
];

test("stays silent when in step, syncing, solo, or briefly offline during a server restart", () => {
  const check = (spaces: ReturnType<typeof space>[], scope: string | null = null) =>
    staleNotice({ spaces, devices }, scope, ago, dateAndTime, NOW);

  expect(check([space()])).toBeNull();
  expect(check([space({ state: "syncing", lastSync: NOW - 7 * 86_400_000 })])).toBeNull();
  expect(check([space({ state: "offline", lastSync: NOW - OFFLINE_STALE })])).toBeNull();
  expect(check([space({ state: "idle", lastSync: NOW - IDLE_STALE })])).toBeNull();
  expect(check([space({ state: "idle", lastSync: null })])).toBeNull();
  expect(
    check([space({ state: "offline", lastSync: NOW - 7 * 86_400_000, hasOthers: false })]),
  ).toBeNull();
});

test("warns once offline over a minute or idle over six minutes, and names the age after a week", () => {
  const check = (spaces: ReturnType<typeof space>[], scope: string | null = null) =>
    staleNotice({ spaces, devices }, scope, ago, dateAndTime, NOW);

  expect(check([space({ state: "offline", lastSync: NOW - OFFLINE_STALE - 1000 })])).toBe(
    "This content may be out of date: other devices may have changes since 2027-01-02 11:58 (1 min ago). Sync does not work now. Tell the user before acting on it.",
  );
  expect(check([space({ state: "offline", lastSync: NOW - OFFLINE_STALE - 1000 })], "note")).toBe(
    "This content may be out of date: other devices may have changes since 2027-01-02 11:58 (1 min ago). Sync does not work now. Tell the user before acting on it.",
  );
  expect(check([space({ state: "idle", lastSync: NOW - IDLE_STALE - 60_000 })])).toBe(
    "This content may be out of date: other devices may have changes since 2027-01-02 11:53 (7 min ago). Tell the user before acting on it.",
  );
  expect(check([space({ state: "offline", lastSync: NOW - 7 * 86_400_000 })])).toBe(
    "This content may be out of date: other devices may have changes since 2026-12-26 12:00 (7 days ago). Sync does not work now. Tell the user before acting on it.",
  );
  expect(check([space({ state: "offline", lastSync: null })])).toBe(
    "This content may be out of date: other devices may have changes that never arrived here. Sync does not work now. Tell the user before acting on it.",
  );
});

test("scopes warnings to the requested space when several servers are connected", () => {
  const spaces = [
    space({ name: "personal", state: "idle", lastSync: NOW - 5000 }),
    space({ name: "work", state: "offline", lastSync: NOW - 2 * 3600_000 }),
  ];
  expect(staleNotice({ spaces, devices }, "personal/note", ago, dateAndTime, NOW)).toBeNull();
  expect(staleNotice({ spaces, devices }, "work/note", ago, dateAndTime, NOW)).toBe(
    "This content may be out of date: other devices may have changes in work since 2027-01-02 10:00 (2 h ago). Sync does not work now. Tell the user before acting on it.",
  );
  expect(staleNotice({ spaces, devices }, "note", ago, dateAndTime, NOW)).toContain(
    "in work since",
  );
  expect(staleNotice({ spaces, devices }, null, ago, dateAndTime, NOW)).toContain("in work since");
});

test("sandboxNotice always stays a single line, whether healthy or stale", () => {
  const stale =
    "This content may be out of date: other devices may have changes since 2027-01-02 10:00 (2 h ago). Sync does not work now.";
  for (const endedAt of [null, NOW - 60_000]) {
    for (const line of [sandboxNotice(endedAt, null), sandboxNotice(endedAt, stale)]) {
      expect(line).not.toContain("\n");
    }
    expect(sandboxNotice(endedAt, stale)).toContain("this content may be out of date");
    expect(sandboxNotice(endedAt, stale)).toContain("Local snapshot");
  }
  expect(sandboxNotice(NOW - 60_000, null)).toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
  expect(sandboxNotice(NOW - 60_000, null)).not.toMatch(/[AP]M/);
});

test("urgentNotice names items of any type waiting for the person by the end of tomorrow on one line", () => {
  const localNow = new Date(2027, 2, 2, 13, 51).getTime();
  const item = (id: string, end: number, over: Partial<OverviewItem> = {}): OverviewItem =>
    ({
      uri: `sowuu://personal/custom/${id}`,
      dir: `/home/sowuu/personal/custom/${id}`,
      type: "custom",
      title: `Item ${id}`,
      revision: `rev-${id}`,
      date: { end, isOverdue: false },
      ...over,
    }) as unknown as OverviewItem;
  const items = [
    item("tomorrow", new Date(2027, 2, 3, 16, 30).getTime()),
    item("later", new Date(2027, 2, 4, 9, 0).getTime()),
    item("past", localNow - 1000),
    item("busy", localNow + 2 * 3600_000, { inProgress: true }),
    item("agent", localNow + 2 * 3600_000, {
      left: { by: null, isLate: false },
    } as Partial<OverviewItem>),
    item("late", localNow + 2 * 3600_000, {
      left: { by: null, isLate: true },
    } as Partial<OverviewItem>),
  ];
  expect(urgentWaiting(items, localNow).map((x) => x.title)).toEqual([
    "Item tomorrow",
    "Item late",
  ]);
  const single = urgentNotice([items[0]!], (p) => p.replace("/home/", "~/"), localNow);
  expect(single).toBe(
    'Waiting for the user until tomorrow 16:30: "Item tomorrow" (~/sowuu/personal/custom/tomorrow)',
  );
  const line = urgentNotice(items, (p) => p.replace("/home/", "~/"), localNow);
  expect(line).not.toBeNull();
  expect(line).not.toContain("\n");
  expect(line).toContain(
    'Waiting for the user: "Item tomorrow" until tomorrow 16:30 (~/sowuu/personal/custom/tomorrow); "Item late" until today 15:51',
  );
  expect(line).not.toContain("Item later");
  expect(line).not.toContain("Item busy");
  expect(urgentNotice([items[1]!, items[2]!], (p) => p, localNow)).toBeNull();
});

test("isNewUrgent suppresses repeats in the same chat session and falls back to starter commands when read-only", () => {
  const dir = mkdtempSync(join(tmpdir(), "urgent-seen-"));
  try {
    expect(isNewUrgent(dir, ["r1"], false, { CLAUDE_CODE_SESSION_ID: "chat-1" }, 100)).toBe(true);
    expect(isNewUrgent(dir, ["r1"], false, { CLAUDE_CODE_SESSION_ID: "chat-1" }, 200)).toBe(false);
    expect(isNewUrgent(dir, ["r1", "r2"], false, { CLAUDE_CODE_SESSION_ID: "chat-1" }, 200)).toBe(
      true,
    );
    expect(isNewUrgent(dir, ["r1", "r2"], false, { CODEX_THREAD_ID: "thread-1" }, 200)).toBe(true);
    expect(isNewUrgent(dir, ["r1", "r2"], false, { CODEX_THREAD_ID: "thread-1" }, 201)).toBe(false);
    expect(isNewUrgent(dir, ["r1", "r2"], false, { CODEX_SESSION_ID: "sess-1" }, 200)).toBe(true);
    expect(isNewUrgent(dir, ["r1", "r2"], false, { CODEX_SESSION_ID: "sess-1" }, 201)).toBe(false);
    // Without session env vars, same shell ppid suppresses repeats; different ppid shows again.
    expect(isNewUrgent(dir, ["r1"], false, {}, 555)).toBe(true);
    expect(isNewUrgent(dir, ["r1"], false, {}, 555)).toBe(false);
    expect(isNewUrgent(dir, ["r1"], false, {}, 556)).toBe(true);
    // When `home` is not writable (read-only sandbox), only starter commands (`changes`, `skills`) show it.
    const locked = join(dir, "locked");
    expect(isNewUrgent(locked, ["r1"], false, { CLAUDE_CODE_SESSION_ID: "ro" }, 700)).toBe(false);
    expect(isNewUrgent(locked, ["r1"], true, { CLAUDE_CODE_SESSION_ID: "ro" }, 700)).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sowuu search prints one-line urgent notice once per chat and never in background", () => {
  const cli = join(import.meta.dirname, "../dist/main.mjs");
  const dir = mkdtempSync(join(tmpdir(), "sowuu-urgent-cli-"));
  const home = join(dir, ".sowuu");
  const root = join(dir, "sowuu");
  const baseEnv: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: dir,
    USERPROFILE: dir,
    SOWUU_HOME: home,
    SOWUU_ACTOR: "cli",
  };
  for (const key of [
    "CLAUDE_CODE_SESSION_ID",
    "CODEX_THREAD_ID",
    "CODEX_SESSION_ID",
    "TERM_SESSION_ID",
    "TMUX_PANE",
    "WT_SESSION",
    "SOWUU_BACKGROUND",
  ]) {
    delete baseEnv[key];
  }
  const run = (args: string[], extra: Record<string, string> = {}) => {
    try {
      const out = execFileSync(process.execPath, [cli, ...args], {
        env: { ...baseEnv, ...extra },
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      return { out, err: "" };
    } catch (error) {
      throw new Error(String((error as { stderr?: string }).stderr ?? error));
    }
  };
  const runBoth = (args: string[], extra: Record<string, string> = {}) => {
    const res = execFileSync(
      process.execPath,
      [
        "-e",
        `const { spawnSync } = require("node:child_process");
         const r = spawnSync(process.execPath, process.argv.slice(1), { encoding: "utf8" });
         process.stdout.write(JSON.stringify({ code: r.status, out: r.stdout, err: r.stderr }));`,
        cli,
        ...args,
      ],
      { env: { ...baseEnv, ...extra }, encoding: "utf8" },
    );
    return JSON.parse(res) as { code: number; out: string; err: string };
  };
  try {
    run(["init", "--root", root, "--name", "Urgent"]);
    const now = new Date();
    const tomorrow = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() + 1,
      16,
      30,
    ).toISOString();
    const ask = join(root, "skills/questions/scripts/ask.ts");
    run([
      "run",
      ask,
      "--title",
      "Allergy test cutoff tomorrow?",
      "--text",
      "Client needs patch test before 16:30.",
      "--otherwise",
      "Cannot tint on Friday.",
      "--until",
      tomorrow,
    ]);
    const want = 'Waiting for the user until tomorrow 16:30: "Allergy test cutoff tomorrow?"';
    // Background agent sees no urgent notice.
    const bg = runBoth(["search", "Allergy"], {
      SOWUU_BACKGROUND: "1",
      CLAUDE_CODE_SESSION_ID: "bg",
    });
    expect(bg.code).toBe(0);
    expect(bg.out + bg.err).not.toContain("Waiting for the user");
    // First search in an interactive chat shows the factual one-line notice on stderr; second does not.
    const first = runBoth(["search", "Allergy"], { CLAUDE_CODE_SESSION_ID: "chat-a" });
    expect(first.code).toBe(0);
    expect(first.err).toContain(want);
    expect(first.err.trim().split("\n")).toHaveLength(1);
    const second = runBoth(["search", "Allergy"], { CLAUDE_CODE_SESSION_ID: "chat-a" });
    expect(second.out + second.err).not.toContain("Waiting for the user");
    // A new chat sees it again; after `sowuu status` in another chat, search does not repeat it.
    const nextChat = runBoth(["search", "Allergy"], { CODEX_THREAD_ID: "chat-b" });
    expect(nextChat.err).toContain(want);
    // With --json, stdout stays valid JSON and the notice goes to stderr.
    const asJson = runBoth(["--json", "search", "Allergy"], { CODEX_SESSION_ID: "chat-json" });
    expect(() => JSON.parse(asJson.out)).not.toThrow();
    expect(asJson.err).toContain(want);
    runBoth(["status"], { CLAUDE_CODE_SESSION_ID: "chat-c" });
    const afterStatus = runBoth(["search", "Allergy"], { CLAUDE_CODE_SESSION_ID: "chat-c" });
    expect(afterStatus.out + afterStatus.err).not.toContain("Waiting for the user");
    // Unwritable urgent-shown.json (as in a read-only SOWUU_HOME): silent on search/read, shown on changes/skills.
    const shownFile = join(home, "urgent-shown.json");
    rmSync(shownFile, { force: true });
    mkdirSync(shownFile);
    try {
      const roSearch = runBoth(["search", "Allergy"], { CLAUDE_CODE_SESSION_ID: "chat-ro" });
      expect(roSearch.out + roSearch.err).not.toContain("Waiting for the user");
      const roChanges = runBoth(["changes"], { CLAUDE_CODE_SESSION_ID: "chat-ro" });
      expect(roChanges.err).toContain(want);
      const roSkills = runBoth(["skills", "context"], { CLAUDE_CODE_SESSION_ID: "chat-ro" });
      expect(roSkills.err).toContain(want);
    } finally {
      rmSync(shownFile, { recursive: true, force: true });
    }
  } finally {
    try {
      execFileSync(process.execPath, [cli, "daemon", "stop"], { env: baseEnv, stdio: "ignore" });
    } catch {}
    removeDir(dir);
  }
});
