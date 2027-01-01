import { expect, test } from "vite-plus/test";
import { sidebarGroups } from "../src/renderer/sidebar.ts";

const id = (x: string) => x;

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
      params: { at: "07:30", wish: "sowuu://personal/note/morning-check" },
      values: ["Morning check", "07:30"],
    },
    {
      id: "k9m3x2p1",
      source: "routine",
      title: "Routine",
      params: { wish: "sowuu://personal/note/evening-wrap" },
      values: ["Evening wrap"],
    },
    {
      id: "sub00001",
      source: "file",
      title: "File",
      params: { name: "bench-stock" },
      values: ["bench-stock"],
    },
    {
      id: "sub00002",
      source: "claude-code",
      title: "Claude Code",
      params: {},
      values: [],
    },
    {
      id: "sub00003",
      source: "codex",
      title: "Codex",
      params: {},
      values: [],
    },
  ];
  const groups = [
    { path: "personal/report/d0m8h1p2", count: 3, collected: 3 },
    { path: "personal/report/k9m3x2p1", count: 2, collected: 2 },
    { path: "personal/report/yqv96t3h", count: 4, collected: 4 },
    { path: "personal/personal-source/bench-stock-1z39", count: 5, collected: 5 },
    { path: "personal/personal-source/wheelhouse-1z39", count: 2, collected: 2 },
    { path: "personal/agent-session/claude-code/oona-laptop", count: 6, collected: 6 },
    { path: "personal/agent-session/codex/oona-laptop", count: 4, collected: 4 },
    { path: "personal/note/projects", count: 2, collected: 0 },
    { path: "personal/note/readings", count: 1, collected: 0 },
  ];

  const out = sidebarGroups(groups, devices, subscriptions, [], id);
  const byType = Object.fromEntries(out.map((g) => [g.type, g]));

  // Active routines show their wish title; removed routine IDs drop out while total count stays accurate.
  expect(byType.report?.count).toBe(9);
  expect(byType.report?.children.map((c) => c.label)).toEqual(["Morning check", "Evening wrap"]);

  // Device suffixes on personal sources are stripped when unique.
  expect(byType["personal-source"]?.children.map((c) => c.label)).toEqual([
    "bench-stock",
    "wheelhouse",
  ]);

  // Agent sessions resolve source + device titles and strip the shared device name.
  expect(byType["agent-session"]?.children.map((c) => c.label)).toEqual(["Claude Code", "Codex"]);

  // Ordinary 8-letter user folders are kept as-is.
  expect(byType.note?.children.map((c) => c.label)).toEqual(["projects", "readings"]);
});

test("sidebar disambiguates duplicate source names across devices with device names", () => {
  const devices = [
    { id: "1z39aaaa", name: "Oona Laptop", slug: "oona-laptop" },
    { id: "9ab2bbbb", name: "Shop Bench", slug: "shop-bench" },
  ];
  const subscriptions = [
    { id: "s1", source: "claude-code", title: "Claude Code", params: {}, values: [] },
  ];
  const groups = [
    { path: "personal/personal-source/bench-stock-1z39", count: 5, collected: 5 },
    { path: "personal/personal-source/bench-stock-9ab2", count: 3, collected: 3 },
    { path: "personal/agent-session/claude-code/oona-laptop", count: 2, collected: 2 },
    { path: "personal/agent-session/claude-code/shop-bench", count: 1, collected: 1 },
  ];

  const out = sidebarGroups(groups, devices, subscriptions, [], id);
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
