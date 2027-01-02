import { expect, test } from "vite-plus/test";
import { sidebarGroups } from "../src/renderer/sidebar.ts";
import { humanizeKind } from "../src/renderer/wording.ts";

test("sidebar replaces program IDs with existing titles and drops unnamed ones", () => {
  const devices = [
    { id: "1z39aaaa", name: "Oona Laptop", slug: "oona-laptop" },
    { id: "9ab2bbbb", name: "Shop Bench", slug: "shop-bench" },
  ];
  const subscriptions = [
    {
      id: "d0m8h1p2",
      source: "routine",
      title: "Routine",
      values: ["Morning check", "07:30"],
    },
    {
      id: "k9m3x2p1",
      source: "routine",
      title: "Routine",
      values: ["Evening wrap"],
    },
    {
      id: "sub00001",
      source: "file",
      title: "File",
      values: ["bench-stock"],
    },
    {
      id: "sub00002",
      source: "claude-code",
      title: "Claude Code",
      values: [],
    },
    {
      id: "sub00003",
      source: "codex",
      title: "Codex",
      values: [],
    },
  ];
  const groups = [
    { path: "personal/report/d0m8h1p2", count: 3, collected: 3, subscription: "d0m8h1p2" },
    { path: "personal/report/k9m3x2p1", count: 2, collected: 2, subscription: "k9m3x2p1" },
    { path: "personal/report/yqv96t3h", count: 4, collected: 4, subscription: "yqv96t3h" },
    { path: "personal/personal-source/bench-stock-1z39", count: 5, collected: 5 },
    { path: "personal/personal-source/wheelhouse-1z39", count: 2, collected: 2 },
    { path: "personal/agent-session/claude-code/oona-laptop", count: 6, collected: 6 },
    { path: "personal/agent-session/codex/oona-laptop", count: 4, collected: 4 },
    { path: "personal/agent-session/opencode", count: 1, collected: 1 },
    { path: "personal/note/projects", count: 2, collected: 0 },
    // Their own folders keep their names, whatever else has the same one.
    { path: "personal/note/codex", count: 1, collected: 0 },
    { path: "personal/note/shop-bench", count: 1, collected: 0 },
    { path: "personal/note/plan-1z39", count: 1, collected: 0 },
    { path: "personal/note/readings", count: 1, collected: 0 },
  ];

  const out = sidebarGroups(groups, devices, subscriptions, [], (text) => text);
  const byType = Object.fromEntries(out.map((g) => [g.type, g]));

  // Active routines show their wish title; removed routine IDs drop out while total count stays accurate.
  expect(byType.report?.count).toBe(9);
  expect(byType.report?.children.map((c) => c.label)).toEqual(["Morning check", "Evening wrap"]);

  // Device suffixes on personal sources are stripped when unique.
  expect(byType["personal-source"]?.children.map((c) => c.label)).toEqual([
    "bench-stock",
    "wheelhouse",
  ]);

  // A name with eight letters is no ID.
  expect(byType["agent-session"]?.children.map((c) => c.label)).toEqual([
    "Claude Code / Oona Laptop",
    "Codex / Oona Laptop",
    "opencode",
  ]);

  expect(byType.note?.children.map((c) => c.label)).toEqual([
    "projects",
    "codex",
    "shop-bench",
    "plan-1z39",
    "readings",
  ]);
});

test("sidebar disambiguates duplicate source names across devices with device names", () => {
  const devices = [
    { id: "1z39aaaa", name: "Oona Laptop", slug: "oona-laptop" },
    { id: "9ab2bbbb", name: "Shop Bench", slug: "shop-bench" },
  ];
  const subscriptions = [{ id: "s1", source: "claude-code", title: "Claude Code", values: [] }];
  const groups = [
    { path: "personal/personal-source/bench-stock-1z39", count: 5, collected: 5 },
    { path: "personal/personal-source/bench-stock-9ab2", count: 3, collected: 3 },
    { path: "personal/agent-session/claude-code/oona-laptop", count: 2, collected: 2 },
    { path: "personal/agent-session/claude-code/shop-bench", count: 1, collected: 1 },
  ];

  const out = sidebarGroups(groups, devices, subscriptions, [], (text) => text);
  const byType = Object.fromEntries(out.map((g) => [g.type, g]));

  expect(byType["personal-source"]?.children.map((c) => c.label)).toEqual([
    "bench-stock · Oona Laptop",
    "bench-stock · Shop Bench",
  ]);
  expect(byType["agent-session"]?.children.map((c) => c.label)).toEqual([
    "Oona Laptop",
    "Shop Bench",
  ]);
});

test("humanizeKind formats lowercase slug types and leaves capitals and other scripts untouched", () => {
  expect(humanizeKind("site-visit")).toBe("Site visit");
  expect(humanizeKind("bike")).toBe("Bike");
  expect(humanizeKind("parts-order")).toBe("Parts order");
  expect(humanizeKind("Site-Visit")).toBe("Site-Visit");
  expect(humanizeKind("PDF")).toBe("PDF");
  expect(humanizeKind("Q1-Budget")).toBe("Q1-Budget");
  expect(humanizeKind("My Notes")).toBe("My Notes");
  expect(humanizeKind("日记")).toBe("日记");
  expect(humanizeKind("заметки-1")).toBe("заметки-1");
  expect(humanizeKind("2026-notes")).toBe("2026-notes");
});

test("sidebar shows routine and page titles for non-8-char IDs, authored folders, and page-owned folders", () => {
  const subscriptions = [
    {
      id: "sub-routine-club-07",
      source: "routine",
      title: "Routine",
      values: ["Weekly rowing club inbox watch", "wed", "19:00"],
    },
    {
      id: "sub-routine-yard-06",
      source: "routine",
      title: "Routine",
      values: ["08:00", "Weekly boatyard haul-out digest"],
    },
  ];
  const groups = [
    {
      path: "personal/report/sub-routine-club-07",
      count: 40,
      collected: 0,
      subscription: "sub-routine-club-07",
    },
    // Matches an active subscription by ID even when origin.subscription is absent.
    { path: "personal/report/sub-routine-yard-06", count: 40, collected: 0 },
    // A folder linked to a page shows that page's title.
    {
      path: "personal/report/wish-price-watch",
      count: 40,
      collected: 0,
      title: "Monthly marine supplier price watch",
    },
  ];
  const out = sidebarGroups(groups, [], subscriptions, [], (text) => text);
  expect(out[0]?.children.map((c) => c.label)).toEqual([
    "Weekly rowing club inbox watch",
    "Weekly boatyard haul-out digest",
    "Monthly marine supplier price watch",
  ]);
});
