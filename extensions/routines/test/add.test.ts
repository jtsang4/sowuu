import { afterEach, expect, test, vi } from "vite-plus/test";
import type { Resource } from "@sowuu/sdk";
import add from "../skill/scripts/add.ts";
import { approval } from "../src/schedule.ts";
import * as cli from "../src/sowuu.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

function example() {
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  const sowuu = vi.spyOn(cli, "sowuu").mockImplementation(async (args) => {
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
      skillDir: "/context/skills/routines",
      settings: { get: async () => 24 },
      device: { name: "Pine" },
      resources: {
        changes: async () => {},
        write,
        read: async (uri: string) => ({ ...note, uri }),
      },
    } as unknown as Call);
  return { run, note, write, sowuu, said: () => output.mock.calls.flat().join("\n") };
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
    "sub",
    "add",
    "routines/routine",
    `wish=${uri}`,
    `approved=${approval({ ...note, uri })}`,
    "limit=6",
    "at=19:00",
    "days=mon,fri",
  ]);
  expect(sowuu).toHaveBeenLastCalledWith(["sub", "run", "t1"]);
  expect(said()).toContain("Pine");
  expect(said()).toContain("19:00");
  expect(said()).toContain("limited rights");
  expect(said()).toContain("sowuu sub set t1 --pause");
});

test("bad input leaves no note, and an existing wish is never rewritten", async () => {
  const { run, write, sowuu, note, said } = example();
  await expect(run({ wish: note.uri, text: "two", at: "19:00" })).rejects.toThrow("--wish");
  await expect(run({ text: "one", at: "19:70" })).rejects.toThrow("time");
  expect(sowuu).not.toHaveBeenCalled();
  await run({ wish: note.uri, when: "/context/personal/card" });
  expect(write).not.toHaveBeenCalled();
  expect(sowuu.mock.calls.find(([args]) => args.includes("add"))?.[0]).toContain(
    "when=personal/card",
  );
  expect(said()).toContain("five minutes");
});

test("refuse an unavailable agent before creating a note or a subscription", async () => {
  const { run, sowuu, write } = example();
  sowuu.mockImplementation(async (args) => {
    if (args.includes("--check")) throw new Error("Codex is not logged in. Run codex login");
    return "{}";
  });
  await expect(run({ text: "Look for promises", at: "19:00" })).rejects.toThrow("Run codex login");
  expect(write).not.toHaveBeenCalled();
  expect(sowuu).toHaveBeenCalledOnce();
  expect(sowuu.mock.calls[0]![0]).toEqual([
    "run",
    expect.stringMatching(/agent-providers[\\/]scripts[\\/]run\.ts$/),
    "--rights",
    "limited",
    "--check",
  ]);
});
