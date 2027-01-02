import * as fs from "node:fs";
import { join } from "node:path";
import { localIso } from "@sowuu/sdk";
import { afterAll, beforeAll, expect, test } from "vite-plus/test";
import { Place } from "./devices.ts";
import type { Device } from "./devices.ts";
import { addPigeon } from "./helpers.ts";

const place = new Place();
let laptop: Device;
beforeAll(async () => {
  addPigeon(place);
  laptop = await place.device("laptop");
  laptop.write("personal/note/days/index.md", "# Days\n\n## 3 May\n\nHall, 4 May. Tell Jo.\n");
  laptop.write("personal/note/kin/index.md", "# 家谱\n");
  laptop.write("personal/note/kin/陈家/陈冬.md", "阿岚借了我的琴。\n");
  await laptop.cli("ls", "note");
});
afterAll(() => place.remove());

const draft = {
  title: "Should I tell Jo that the doors open at 18:00?",
  otherwise: "Jo is told nothing.",
};

test("a question has what somebody needs to answer it, and what the next agent needs", async () => {
  // prettier-ignore
  const said = await laptop.script(
    "ask", "--title", draft.title, "--otherwise", draft.otherwise,
    "--text", "Your diary has “doors 18:00, music 19:00”.",
    "--about", laptop.at("personal/note/days"), "--about", laptop.at("personal/note/kin/陈家/陈冬.md"),
    "--choices", "18:00", "--choices", "19:00", "--until", "2999-05-04T12:00", "--next", "Write to Jo.",
  );
  const [path = "", ...rest] = said.split("\n");
  expect(rest.join("\n")).toContain("Answers to click: [18:00] [19:00]");
  const question = await laptop.json<{ title: string; body: string; meta: object }>("read", path);
  expect(question).toMatchObject({
    title: draft.title,
    body: "Your diary has “doors 18:00, music 19:00”.\n",
    meta: {
      status: "open",
      consent: "",
      about: ["sowuu://personal/note/days", "sowuu://personal/note/kin#陈家/陈冬.md"],
      until: localIso(new Date("2999-05-04T12:00")),
      device: "laptop",
      asked: { by: "tester", choices: ["18:00", "19:00"], otherwise: draft.otherwise },
    },
  });
  expect(laptop.read(`${path.slice(laptop.root.length + 1)}/next.md`)).toBe("Write to Jo.\n");
  expect(await laptop.cli("ls", "question", "--where", "status=open")).toBe(
    `${path}  ${draft.title}  (until: 2999-05-04 12:00)`,
  );
  // Who reads the diary sees that something is open about it.
  expect(await laptop.cli("read", laptop.at("personal/note/days"))).toContain(path);

  await expect(
    laptop.script(
      "ask",
      "--title",
      "should I tell Jo that the doors open at 18:00",
      "--otherwise",
      "x",
    ),
  ).rejects.toThrow(
    `This is asked already, and nobody has answered yet, so nothing new was stored: ${path}`,
  );
});

test("what a question is about can have any name", async () => {
  const dir = "personal/家人/妈妈 #2";
  laptop.write(`${dir}/index.md`, "# 妈妈\n");
  laptop.write(`${dir}/Été #1.md`, "x\n");
  await laptop.cli("ls", "家人");
  const link = "sowuu://" + dir.split("/").map(encodeURIComponent).join("/");
  const about = [
    laptop.at(dir),
    link,
    laptop.at(`${dir}/Été #1.md`).normalize("NFD"),
    `${link}/${encodeURIComponent("Été #1.md")}`,
    `${link}#Été #1.md`,
  ];
  const said = await laptop.script(
    "ask",
    "--title",
    "Is this what she takes?",
    "--otherwise",
    "Nothing changes.",
    ...about.flatMap((a) => ["--about", a]),
  );
  const { meta } = await laptop.json<{ meta: object }>("read", said.split("\n")[0]!);
  const file = `${link}#Été #1.md`;
  expect(meta).toMatchObject({ about: [link, link, file, file, file] });
});

test("what nobody could answer is not asked", async () => {
  const ask = (...args: string[]) => laptop.script("ask", ...args);
  const before = await laptop.cli("ls", "question");
  await expect(ask("--otherwise", "x")).rejects.toThrow("--title is missing");
  await expect(ask("--title", "Yes?")).rejects.toThrow("--otherwise is missing");
  await expect(ask("--title", "Merge `a`?", "--otherwise", "x")).rejects.toThrow(
    "--title has code: `a`",
  );
  await expect(ask("--title", "Yes?", "--otherwise", "x", "--about", "/nowhere/a")).rejects.toThrow(
    "There is no content at /nowhere/a",
  );
  for (const until of ["2001-01-01", "soon"]) {
    await expect(ask("--title", "Yes?", "--otherwise", "x", "--until", until)).rejects.toThrow(
      "--until has to be a later moment",
    );
  }
  expect(await laptop.cli("ls", "question")).toBe(before);
});

test("a program passes everything on as JSON, and a comma stays where it is", async () => {
  const path = await laptop.ask({
    title: "Both?",
    otherwise: "Nothing.",
    choices: ["Yes, both", "No"],
    until: null,
  });
  expect((await laptop.question(path)).meta.asked).toMatchObject({ choices: ["Yes, both", "No"] });
  await expect(laptop.ask({ titel: "Both?" })).rejects.toThrow('There is no "titel"');
  await expect(laptop.ask({ ...draft, choices: "a" })).rejects.toThrow(
    '"choices" has to be a list',
  );
});

test("a step is either words or a script that exists, and never half of both", async () => {
  const step = (extra: object) =>
    laptop.ask({ title: `Step ${Math.random()}?`, otherwise: "x", ...extra });
  const words = await laptop.question(
    await step({ "step-words": "Send it.", "step-text": "Hello", "step-with": "pigeon" }),
  );
  expect(words.meta).toMatchObject({
    consent: "asked",
    asked: {
      step: {
        words: "Send it.",
        text: "Hello",
        with: { name: "pigeon", path: expect.stringContaining(place.bin) },
      },
    },
  });
  const script = join(laptop.root, "skills/questions/scripts/ask.ts");
  const program = await laptop.question(
    await step({
      "step-script": script,
      "step-input": { to: "a", note: laptop.at("personal/note/days") },
    }),
  );
  const days = await laptop.question("personal/note/days");
  expect(program.meta.asked).toMatchObject({
    step: {
      script: "questions/scripts/ask.ts",
      input: { to: "a" },
      version: expect.stringMatching(/^[0-9a-f]{64}$/),
      uses: { [days.uri]: days.revision },
    },
  });
  await expect(step({ "step-with": "pigeon" })).rejects.toThrow("needs --step-words");
  await expect(step({ "step-text": "Hello" })).rejects.toThrow("--step-text needs --step-words");
  await expect(step({ "step-input": { to: "a" } })).rejects.toThrow("needs --step-script");
  // As the card names it, and with the text a second time, as agents like to do.
  const again = await laptop.question(
    await step({
      "step-script": "questions/scripts/ask.ts",
      "step-input": { to: "Hello" },
      "step-text": "Hello",
    }),
  );
  expect(again.meta.asked).toMatchObject({ step: { script: "questions/scripts/ask.ts" } });
  await expect(
    step({ "step-script": script, "step-input": { to: "Hello" }, "step-text": "Hi" }),
  ).rejects.toThrow("the text belongs in --step-input");
  await expect(step({ "step-script": "../README.md" })).rejects.toThrow(
    "has to be a script of a skill",
  );
  await expect(step({ "step-script": "/bin/sh" })).rejects.toThrow("has to be a script of a skill");
  await expect(step({ "step-script": `${script}x` })).rejects.toThrow("There is no script");
  await expect(step({ "step-script": script, "step-input": "[1]" })).rejects.toThrow(
    "has to be an object",
  );
});

test("a question is asked even if nobody can say whether somebody goes on by itself", async () => {
  laptop.beforeCommand = `
    if (process.argv.includes("auto") || process.argv.includes("--show-version")) {
      console.error("Out of order");
      process.exit(127);
    }`;
  const path = await laptop.ask({
    ...draft,
    title: "Does Jo bring the chairs?",
    next: "Write to Jo.",
  });
  // A step needs it, and the message names the cause.
  await expect(
    laptop.ask({ ...draft, title: "With a step?", "step-script": "questions/scripts/ask.ts" }),
  ).rejects.toThrow("Out of order");
  laptop.beforeCommand = "";
  expect((await laptop.question(path)).meta).toMatchObject({ status: "open" });
});

test("the same deadline reaches devices in different time zones, without inventing 23:59 for a day", async () => {
  const dayPath = await laptop.ask({
    title: "Time 2999-01-03?",
    otherwise: "Nothing.",
    until: "2999-01-03",
  });
  expect((await laptop.question(dayPath)).meta.until).toBe("2999-01-03");
  expect(await laptop.cli("ls", "question", "--where", "status=open")).toContain(
    "(until: 2999-01-03)",
  );
  expect(await laptop.cli("read", dayPath)).not.toContain("23:59");

  const timedPath = await laptop.ask({
    title: "Time 2999-01-03T09:10?",
    otherwise: "Nothing.",
    until: "2999-01-03T09:10",
  });
  const stored = (await laptop.question(timedPath)).meta.until as string;
  expect(stored).toBe(localIso(new Date("2999-01-03T09:10")));
  expect(Date.parse(stored)).toBe(new Date("2999-01-03T09:10").getTime());
});

test("what was answered about one file of a folder says nothing about the next file", async () => {
  laptop.write("personal/note/kin/陈家/陈夏.md", "阿岚还了书。\n");
  await laptop.cli("scan");
  const about = (file: string) => laptop.at(`personal/note/kin/陈家/${file}.md`);
  const ask = (title: string, file: string) =>
    laptop.script("ask", "--title", title, "--otherwise", "x", "--about", about(file));
  const [winter = ""] = (await ask("陈冬的琴什么时候还？", "陈冬")).split("\n");
  await laptop.script("answer", "--question", winter, "--text", "下周");
  expect(await ask("陈夏的书放哪里？", "陈夏")).not.toContain("下周");
  expect(await ask("陈冬的琴放哪里？", "陈冬")).toContain("“下周”");
});

test("ask accepts the same short paths as history for --about, --from, and --replaces", async () => {
  const first = await laptop.script(
    "ask",
    "--title",
    "Keep the short path test open?",
    "--otherwise",
    "Nothing changes.",
    "--about",
    "note/days",
    "--about",
    "personal/note/kin/陈家/陈冬.md",
    "--from",
    "personal/note/days",
  );
  const firstPath = first.split("\n")[0]!;
  const firstRel = firstPath.slice(laptop.root.length + 1);
  const firstShort = firstRel.replace(/^personal\//, "");
  expect((await laptop.question(firstRel)).meta).toMatchObject({
    about: ["sowuu://personal/note/days", "sowuu://personal/note/kin#陈家/陈冬.md"],
    from: "sowuu://personal/note/days",
  });
  const second = await laptop.script(
    "ask",
    "--title",
    "Replace the short path test?",
    "--otherwise",
    "Nothing changes.",
    "--replaces",
    firstShort,
    "--because",
    "Updated.",
  );
  expect(second.split("\n")[0]).not.toBe(firstPath);
  expect((await laptop.question(firstRel)).meta.status).toBe("withdrawn");
});

test("ask documents user-sent copyable drafts and stays within skill word limits", async () => {
  const help = await laptop.script("ask", "--help");
  expect(help).toContain("--step-words");
  expect(help).toContain("--step-text");
  expect(help).toContain("Copy");
  expect(help).toMatch(/omit --step-with|Without --step-with/);

  const said = await laptop.script(
    "ask",
    "--title",
    "Send Zhou this reminder now?",
    "--otherwise",
    "Nothing goes out.",
    "--step-words",
    "Message Zhou",
    "--step-text",
    "Hi Zhou, please send the stamped drawings.",
  );
  expect(said).toContain("draft shown visibly to copy");

  const skillDir = join(import.meta.dirname, "../skill");
  const words = (name: string) =>
    fs.readFileSync(join(skillDir, name), "utf8").split(/\s+/).filter(Boolean).length;
  expect(words("SKILL.md")).toBeLessThanOrEqual(264);
  expect(words("asking.md")).toBeLessThanOrEqual(621);
  const asking = fs.readFileSync(join(skillDir, "asking.md"), "utf8");
  expect(asking).toMatch(/copy and send themselves[\s\S]*step-text[\s\S]*step-words/);
  expect(asking).toMatch(/same person in the same message is \*\*one card\*\*/);
  for (const file of [
    join(skillDir, "asking.md"),
    join(skillDir, "scripts/ask.ts"),
    join(import.meta.dirname, "../src/agent.ts"),
    join(import.meta.dirname, "../../routines/src/agent.ts"),
  ]) {
    const text = fs.readFileSync(file, "utf8");
    expect(text, file).not.toMatch(/page about this computer|Computer page|its page wins/i);
    expect(text, file).toContain("sowuu agents tools");
  }
});
