import * as fs from "node:fs";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import zh from "../src/renderer/zh.ts";

const DIR = join(import.meta.dirname, "../src/renderer");

test("every text in the window has a Chinese translation", () => {
  const used = new Set<string>();
  for (const name of fs.readdirSync(DIR).filter((n) => /\.(svelte|ts)$/.test(n))) {
    const source = fs.readFileSync(join(DIR, name), "utf8");
    for (const [, text] of source.matchAll(/\bt\(\s*"((?:[^"\\]|\\.)*)"/g)) used.add(text!);
  }
  expect(used.size).toBeGreaterThan(100);
  expect([...used].filter((text) => !(text in zh))).toEqual([]);
});
