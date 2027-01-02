import * as fs from "node:fs";
import type { TypesContext } from "@sowuu/sdk";
import { expect, test, vi } from "vite-plus/test";
import { inOrder, readAnswer, writeAnswer } from "../src/answer.ts";
import { foreign, plain, problemsOf } from "../src/readable.ts";
import types from "../src/types.ts";

test.each([
  ["Should I delete ~/Downloads/old?", "a path"],
  ["Is /tmp/a.txt still needed?", "a path"],
  ["把/tmp/report删掉吗？", "a path"],
  ["Which of src/main/app is right?", "a path"],
  ["Should notes/plan.md stay?", "a path"],
  ["Is C:\\Users\\a right?", "a path"],
  ["Did you mean sowuu://personal/note/days?", "an address"],
  ["Is www.example.com yours?", "an address"],
  ["Merge `main` first?", "code"],
  ["Shall I use --force?", "code"],
  ["Should run() wait?", "code"],
  ["Is user_id unique?", "a name from code"],
  ["Is getUser still used?", "a name from code"],
  ["Change main.ts?", "a file of a program"],
  ["Take back 3a0de47?", "a number that only a program knows"],
])("%s has something that only the one who asks understands", (text, what) => {
  expect(foreign(text)?.what).toBe(what);
});

test.each([
  "Should I tell Jo 18:00 and/or 19:00 on 5/1/2027?",
  "Is it he/she, 24/7, 1/2?",
  "王琳的生日，以哪一张卡片为准？",
  "他/她下午三点能到吗？",
  "Send contract.pdf from the iPhone or from macOS?",
  "May I write to praxis@example.org about Tuesday the 5th?",
  "Pay £12.50 for 10 stamps – yes or no?",
])("%s can be asked", (text) => {
  expect(foreign(text)).toBeNull();
});

test("what does not fit is named with its place and what to do about it", () => {
  const problems = problemsOf({
    title: "x".repeat(161),
    choices: ["a", "a", "see `b`", "c", "d"],
    otherwise: "I go on with /tmp/x",
  });
  expect(problems).toEqual([
    expect.stringContaining("--title has 161 characters"),
    expect.stringContaining("--choices has code: `b`"),
    expect.stringContaining("--otherwise has a path: /tmp/x"),
    expect.stringContaining("at most four"),
    expect.stringContaining("are the same"),
  ]);
});

test("the same question is recognised whatever its punctuation", () => {
  expect(plain("Should I  tell Jo? ")).toBe(plain("should I tell Jo"));
  expect(plain("告诉她吗？")).toBe(plain("告诉她吗"));
  expect(plain("18:00?")).not.toBe(plain("19:00?"));
});

test("no text for agents names a button, because its label depends on the language of the person", () => {
  const titles: string[] = [];
  const type: TypesContext["type"] = ({ actions = {} }) =>
    void titles.push(...Object.values(actions).map(({ title }) => title));
  void types({ type } as TypesContext);
  expect(titles).toContain("Do it");
  const named = new RegExp(`(\\*\\*|["“「])(${titles.join("|")})(\\*\\*|["”」])`);
  const root = new URL("../..", import.meta.url);
  const files = ["questions/skill"].flatMap((dir) =>
    fs
      .readdirSync(new URL(dir, root), { recursive: true, encoding: "utf8" })
      .filter((file) => /\.(md|ts)$/.test(file))
      .map((file) => `${dir}/${file.replaceAll("\\", "/")}`),
  );
  expect(files).toContain("questions/skill/scripts/ask.ts");
  for (const file of [...files, "questions/src/agent.ts"]) {
    expect(fs.readFileSync(new URL(file, root), "utf8"), file).not.toMatch(named);
  }
});

test("questions skill and code do not use words belonging to another extension", () => {
  const root = new URL("../", import.meta.url);
  const files = ["skill", "src"].flatMap((dir) =>
    fs
      .readdirSync(new URL(dir, root), { recursive: true, encoding: "utf8" })
      .filter((file) => /\.(md|ts|svelte)$/.test(file))
      .map((file) => `${dir}/${file.replaceAll("\\", "/")}`),
  );
  expect(files).toContain("skill/asking.md");
  for (const file of files) {
    expect(fs.readFileSync(new URL(file, root), "utf8"), file).not.toMatch(
      /\b(wish|wishes|routines?)\b/i,
    );
  }
});

test("two answers in the same second keep their exact millisecond order, beside old UTC answers", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(Date.UTC(2027, 0, 1, 19, 48, 12, 120));
    const first = writeAnswer("First", "desktop");
    vi.setSystemTime(Date.UTC(2027, 0, 1, 19, 48, 12, 850));
    const second = writeAnswer("Second", "desktop");
    const legacy = readAnswer(
      "answers/legacy.md",
      '---\nauthor: "desktop"\ntime: 2027-01-01T19:48:12.500Z\n---\nMiddle\n',
    );
    const ordered = inOrder([
      readAnswer(second.file, second.content),
      legacy,
      readAnswer(first.file, first.content),
    ]);
    expect(ordered.map((a) => a.text)).toEqual(["First", "Middle", "Second"]);
  } finally {
    vi.useRealTimers();
  }
});

test("go-on description stands on its own in English and Chinese without a dangling device reference", () => {
  const collector = fs.readFileSync(new URL("../src/collector.ts", import.meta.url), "utf8");
  const zh = JSON.parse(fs.readFileSync(new URL("../zh.json", import.meta.url), "utf8")) as Record<
    string,
    string
  >;
  const match = /id:\s*"go-on"[\s\S]*?description:\s*"([^"]+)"/.exec(collector);
  expect(match).not.toBeNull();
  const description = match![1]!;
  expect(description).not.toMatch(/\bthere\b/i);
  expect(description).toContain("same device");
  expect(zh[description]).toBeDefined();
  expect(zh[description]).not.toContain("那台电脑");
  expect(zh[description]).toContain("同一台设备");
});
