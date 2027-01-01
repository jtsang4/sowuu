import { expect, test } from "vite-plus/test";
import { IDLE_STALE, OFFLINE_STALE, sandboxNotice, staleNotice } from "../src/fresh.ts";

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
