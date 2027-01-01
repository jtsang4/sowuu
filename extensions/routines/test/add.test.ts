import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test as anywhere, afterEach, expect, vi } from "vite-plus/test";
import type { Context, Resource } from "@sowuu/sdk";
import add from "../skill/scripts/add.ts";
import { ACCESS } from "../src/agent.ts";
import { routine } from "../src/collector.ts";
import { wordsOf } from "../src/schedule.ts";
import * as cli from "../src/sowuu.ts";

/** Routines do not run on Windows yet, and say so. There is nothing else to test there. */
const test = anywhere.skipIf(process.platform === "win32");

afterEach(() => {
  vi.restoreAllMocks();
});

function example(skillDir = "/context/skills/routines") {
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  const aside = vi.spyOn(console, "error").mockImplementation(() => {});
  const sowuu = vi.spyOn(cli, "sowuu").mockImplementation(async (args) => {
    if (args.includes("--check")) return "Codex can start with limited rights";
    if (args.includes("read")) return '{"kind":"authored"}';
    if (args.includes("ls")) return "[]";
    if (args.includes("status") && !args.includes("service")) return '{"automaticPause":null}';
    if (args.includes("service")) return '{"installed":false}';
    if (args.includes("add")) return '{"id":"t1"}';
    return "";
  });
  const note = {
    title: "Diary",
    uri: "sowuu://personal/note/diary",
    dir: "/context/personal/note/diary",
    body: "Look after the diary.\n",
  } as Resource;
  const write = vi.fn(async (uri: string) => ({ uri }));
  type Call = Parameters<typeof add.run>[0];
  const run = (input: Partial<Call["input"]>) =>
    add.run({
      input: { limit: 6, ...input },
      skillDir,
      settings: { get: async () => 24 },
      device: { name: "Pine" },
      resources: {
        list: async () => [],
        write,
        read: async (uri: string) => ({ ...note, uri }),
      },
    } as unknown as Call);
  const result = () => output.mock.calls.flat().join("\n");
  const said = () => [...aside.mock.calls.flat(), result()].join("\n");
  return { run, note, write, sowuu, said, result };
}

test("a new wish is an ordinary note, the subscription and stop command belong to it", async () => {
  const { run, write, sowuu, said, note } = example();
  await run({ title: "Diary", text: note.body, at: "19:00", days: ["mon", "fri"] });
  expect(write).toHaveBeenCalledWith(expect.stringMatching(/^sowuu:\/\/personal\/note\//), {
    title: "Diary",
    body: note.body,
  });
  const uri = write.mock.calls[0]![0];
  expect(sowuu.mock.calls.find(([args]) => args.includes("add"))?.[0]).toEqual([
    "--json",
    "auto",
    "add",
    "routines/routine",
    `wish=${uri}`,
    `approved=${wordsOf(note)}`,
    "limit=6",
    "at=19:00",
    "days=Mon,Fri",
  ]);
  // This would start the agent at once, before the time the person chose.
  expect(sowuu.mock.calls.map(([args]) => args)).not.toContainEqual(["auto", "run", "t1"]);
  expect(said()).toContain("Pine");
  expect(said().split("\n")[0]).toMatch(
    /Claude Code.*context directory.*Codex.*every file.*model providers/,
  );
  expect(said()).toContain("19:00");
  expect(said()).toContain("limited rights");
  expect(said()).toContain("sowuu auto pause t1");
  expect(said()).toContain("One start at each chosen time, and one more after a failure");
  vi.restoreAllMocks();
  const once = example();
  await once.run({ wish: note.uri, at: "19:00", limit: 1 });
  expect(once.said()).toContain("One start at each chosen time, 24 a day");
  expect(once.said()).not.toContain("after a failure");
});

test("a card shows only what the person needs to know of the setup, in the language of the wish", async () => {
  const { run, note, result } = example();
  await run({ wish: note.uri, at: "19:00" });
  expect(result()).toBe(
    "Starts an agent on Pine at 19:00 every day, with or without changes.\nTo stop it, run sowuu auto pause t1",
  );
  vi.restoreAllMocks();
  const chinese = example();
  Object.assign(chinese.note, { title: "本子", body: "每天看一眼本子。" });
  await chinese.run({ wish: note.uri, at: "19:00" });
  expect(chinese.result()).toBe(
    "检查时间为每天 19:00。到点就在“Pine”上启动一次 Agent，没有新变化也会。\n要停下来，运行 sowuu auto pause t1",
  );
});

test("bad input leaves no note, and an existing wish is never rewritten", async () => {
  const { run, write, sowuu, note, said } = example();
  await expect(run({ wish: note.uri, text: "two", at: "19:00" })).rejects.toThrow("--wish");
  await expect(run({ text: "one" })).rejects.toThrow("--at 19:00, --when <path> or both");
  await expect(run({ text: "one", at: "19:70" })).rejects.toThrow("time");
  expect(sowuu).not.toHaveBeenCalled();
  await run({ wish: note.uri, when: "/context/personal/card" });
  expect(write).not.toHaveBeenCalled();
  expect(sowuu.mock.calls.find(([args]) => args.includes("add"))?.[0]).toContain(
    "when=personal/card",
  );
  expect(said()).toContain("five minutes");
});

test("words that a source brought in are not the person's", async () => {
  const { run, sowuu, note } = example();
  const usual = sowuu.getMockImplementation()!;
  sowuu.mockImplementation(async (args) =>
    args.includes("read") ? '{"kind":"synced"}' : usual(args),
  );
  await expect(run({ wish: note.uri, at: "19:00" })).rejects.toThrow("not the person's");
  expect(sowuu.mock.calls.some(([args]) => args.includes("add"))).toBe(false);
});

test("setting up the same again does not give it a second device", async () => {
  const { run, sowuu, note } = example();
  const usual = sowuu.getMockImplementation()!;
  const same = {
    extension: "routines",
    source: "routine",
    id: "t1",
    enabled: true,
    params: { wish: note.uri, approved: wordsOf(note), limit: 6, at: "19:00", days: ["Mon"] },
    collectors: [{ name: "Birch" }],
  };
  sowuu.mockImplementation(async (args) =>
    args.includes("ls") ? JSON.stringify([same]) : usual(args),
  );
  await expect(run({ wish: note.uri, at: "19:00", days: ["mon"] })).rejects.toThrow(
    "on Birch. To run it on this device instead, use sowuu auto set t1 --on here",
  );
  same.enabled = false;
  await expect(run({ wish: note.uri, at: "19:00", days: ["mon"] })).rejects.toThrow(
    "sowuu auto resume t1",
  );
  expect(sowuu.mock.calls.some(([args]) => args.includes("add"))).toBe(false);
});

test("say when a routine would wait without a reason that anybody sees", async () => {
  const { run, sowuu, said } = example();
  const usual = sowuu.getMockImplementation()!;
  sowuu.mockImplementation(async (args) =>
    args[1] === "status" ? '{"automaticPause":{"device":"Birch"}}' : usual(args),
  );
  await run({ text: "Check the cards", when: "crad" });
  expect(said()).toContain("nothing under personal/crad yet");
  expect(said()).toContain("sowuu auto resume");
});

test("a routine that may ask says when nobody would go on from the answer", async () => {
  const context = mkdtempSync(join(tmpdir(), "goes-on-"));
  mkdirSync(join(context, "skills/questions"), { recursive: true });
  const skillDir = join(context, "skills/routines");
  const list = (collectors: object[]) =>
    JSON.stringify([
      { extension: "questions", source: "go-on", params: {}, enabled: true, collectors },
    ]);
  try {
    for (const [on, hint] of [
      ["[]", true],
      [list([{ name: "Birch", here: false }]), true],
      [list([{ name: "Pine", here: true }]), false],
    ] as const) {
      const { run, sowuu, said } = example(skillDir);
      const usual = sowuu.getMockImplementation()!;
      sowuu.mockImplementation(async (args) => (args.includes("ls") ? on : usual(args)));
      await run({ text: "Check the cards", at: "19:00" });
      expect(said().includes("sowuu auto add questions/go-on")).toBe(hint);
      vi.restoreAllMocks();
    }
  } finally {
    rmSync(context, { recursive: true });
  }
});

anywhere("on Windows, setup says so before it creates anything", async () => {
  vi.spyOn(process, "platform", "get").mockReturnValue("win32");
  const { run, write, sowuu } = example();
  await expect(run({ text: "Look after it.", at: "19:00" })).rejects.toThrow("Windows");
  expect(write).not.toHaveBeenCalled();
  expect(sowuu).not.toHaveBeenCalled();
});

test("refuse an unavailable agent before creating a note or a subscription", async () => {
  const { run, sowuu, write, said } = example();
  sowuu.mockImplementation(async (args) => {
    if (args.includes("--check")) throw new Error("Codex is not logged in. Run codex login");
    return "{}";
  });
  await expect(run({ text: "Look for promises", at: "19:00" })).rejects.toThrow("Run codex login");
  expect(write).not.toHaveBeenCalled();
  expect(said()).toContain("model providers");
  expect(sowuu).toHaveBeenCalledOnce();
  expect(sowuu.mock.calls[0]![0]).toEqual([
    "run",
    expect.stringMatching(/agent-providers[\\/]scripts[\\/]run\.ts$/),
    "--rights",
    "limited",
    "--check",
  ]);
});

test("the command, skill and app explain file access before setup", () => {
  const source = routine({} as Context);
  const notice = ACCESS;
  expect(source.description).toContain(notice);
  expect(notice).toMatch(/Claude Code.*context directory.*Codex.*every file.*model providers/);
  expect(source.params?.wish?.description).toBe(notice);
  expect(add.description).toContain(notice);
  const skill = readFileSync(new URL("../skill/SKILL.md", import.meta.url), "utf8");
  const beforeSetup = skill.split("/scripts/add.ts")[0]!;
  expect(beforeSetup).toContain(notice);
  expect(beforeSetup).toContain("--rights limited --check");
  expect(beforeSetup).toMatch(/provider.*different or unknown.*wait for approval/s);
  const zh = JSON.parse(readFileSync(new URL("../zh.json", import.meta.url), "utf8"));
  expect(zh[source.description!]).toContain(zh[notice]);
  expect(zh[notice]).toMatch(/Claude Code.*Sowuu 文件夹.*Codex.*所有文件.*模型提供商/);
});

test("the example uses an ordinary page even when tasks are off", () => {
  const skill = readFileSync(new URL("../skill/SKILL.md", import.meta.url), "utf8");
  expect(skill).toContain("--wish ~/sowuu/personal/note/");
  expect(skill).not.toContain("/todo/");
});
