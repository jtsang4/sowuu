import * as fs from "node:fs";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { NOTICES, notSaved, PROBLEMS, REASONS, TROUBLES } from "@sowuu/core/messages";
import zh from "../src/renderer/zh.ts";

const DIR = join(import.meta.dirname, "../src");

test("every text in the window has a Chinese translation", () => {
  const used = new Set<string>();
  const files = ["renderer", "main"].flatMap((part) =>
    fs.globSync(join(DIR, part, "*.{svelte,ts}")),
  );
  for (const file of files) {
    const source = fs.readFileSync(file, "utf8");
    for (const [, text] of source.matchAll(/\bt\(\s*"((?:[^"\\]|\\.)*)"/g)) used.add(text!);
  }
  expect(used.size).toBeGreaterThan(100);
  expect([...used].filter((text) => !(text in zh))).toEqual([]);
});

test("every problem and notice of the core has a Chinese translation", () => {
  const texts = [
    ...Object.values(PROBLEMS),
    ...Object.values(NOTICES),
    ...Object.values(TROUBLES),
    ...Object.values(REASONS).map(notSaved),
  ];
  expect(texts.filter((text) => !(text in zh))).toEqual([]);
});

test("the extensions that come with Sowuu bring their own", () => {
  const extensions = join(import.meta.dirname, "../../../extensions");
  for (const name of fs.readdirSync(extensions)) {
    const dir = join(extensions, name);
    const texts = JSON.parse(fs.readFileSync(join(dir, "zh.json"), "utf8")) as object;
    const { sowuu } = JSON.parse(fs.readFileSync(join(dir, "package.json"), "utf8"));
    const used = new Set<string>([sowuu.title, sowuu.description]);
    for (const file of fs.readdirSync(join(dir, "src"))) {
      const source = fs.readFileSync(join(dir, "src", file), "utf8");
      const patterns = [
        /\bt\(\s*"((?:[^"\\]|\\.)*)"/g,
        /\b(?:title|plural|label|description|message): "((?:[^"\\]|\\.)*)"/g,
      ];
      for (const pattern of patterns) {
        for (const [, text] of source.matchAll(pattern)) used.add(text!);
      }
    }
    const names = ["Claude Code", "Codex"];
    const missing = [...used].filter((x) => !(x in texts) && !(x in zh) && !names.includes(x));
    expect(missing, name).toEqual([]);
  }
});
