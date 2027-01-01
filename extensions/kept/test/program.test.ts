import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vite-plus/test";
import { read } from "../src/fetch.ts";
import { throughShell } from "../src/program.ts";
import { addRule, matchRule } from "../src/rules.ts";
import { putProgram } from "./place.ts";

test("a program gets exactly the arguments that its rule says", async () => {
  const dir = fs.mkdtempSync(join(tmpdir(), "kept-program-"));
  onTestFinished(() => fs.rmSync(dir, { recursive: true }));
  const bin = putProgram(dir, "echo-args", "console.log(JSON.stringify(process.argv.slice(2)));");
  const args = [
    "https://a.example/%E4%BD%A0?a=1&b=2|3",
    "%PATH%",
    "two words",
    "",
    "^caret^ <in >out (all) !now!",
    "ends with \\",
    "每天",
  ];
  const said = async (given: string[]) => {
    addRule(dir, {
      id: "echo",
      match: "^https://a\\.example/",
      program: "echo-args",
      args: given,
    });
    const url = "https://a.example/x";
    return read(url, matchRule(url, dir), bin, {}, new AbortController().signal);
  };
  expect(await said(args)).toMatchObject({ text: `${JSON.stringify(args)}\n` });
  const quote = await said(['say "hi"']);
  if (process.platform === "win32")
    expect(quote).toMatchObject({
      trouble: { kind: "failed", text: expect.stringContaining("cannot be passed to a .cmd") },
    });
  else expect(quote).toMatchObject({ text: '["say \\"hi\\""]\n' });
});

test("the shell of Windows does not get to see what an address contains", () => {
  const { args, env } = throughShell("C:\\npm files\\gh.cmd", ["a&calc", "", "%PATH%", "b\\"]);
  expect(args).toEqual([
    "/d",
    "/v:off",
    "/s",
    "/c",
    '""%KEPT_PART_0%" "%KEPT_PART_1%" "" "%KEPT_PART_3%" "%KEPT_PART_4%""',
  ]);
  expect(Object.values(env)).toEqual(["C:\\npm files\\gh.cmd", "a&calc", "", "%PATH%", "b\\\\"]);
  for (const bad of ['"', "\n"]) expect(() => throughShell("gh.cmd", [bad])).toThrow(".cmd");
});
