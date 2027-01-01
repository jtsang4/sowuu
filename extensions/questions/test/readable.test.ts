import { expect, test } from "vite-plus/test";
import { foreign, plain, problemsOf } from "../src/readable.ts";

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
