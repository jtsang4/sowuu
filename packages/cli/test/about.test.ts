import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { About, Wrote } from "@sowuu/core/about";
import { afterAll, expect, onTestFinished, test } from "vite-plus/test";
import { asked, describeAbout, describeWrote, repeatsTitle } from "../src/about.ts";

const dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "sowuu-about-")));
const root = join(dir, "context");
fs.mkdirSync(join(root, "personal/note/plan"), { recursive: true });
fs.writeFileSync(join(root, "personal/note/plan/index.md"), "# Plan\n");
fs.mkdirSync(join(dir, "shop/.git"), { recursive: true });
fs.writeFileSync(join(dir, "shop/.git/config"), '[remote "origin"]\n\turl = x:acme/shop\n');
fs.writeFileSync(join(dir, "shop/login.ts"), "");
fs.mkdirSync(join(dir, "shop/docs"), { recursive: true });
fs.writeFileSync(join(dir, "shop/docs/design.md"), "");
afterAll(() => fs.rmSync(dir, { recursive: true }));

test("a link, a path in the context and a folder are things, and all else is a word", () => {
  const here = process.cwd();
  onTestFinished(() => process.chdir(here));
  process.chdir(join(dir, "shop"));
  const shop = { folder: expect.arrayContaining(["acme/shop", join(dir, "shop")]) as string[] };
  const plan = { address: "personal/note/plan" };
  const link = "https://insurer.example/aids?page=2";
  expect(asked(root, [link, "export"])).toEqual({ things: [{ link }], words: ["export"] });
  for (const text of ["note/plan", "sowuu://personal/note/plan", join(root, "personal/note/plan")])
    expect(asked(root, [text])).toEqual({ things: [plan], words: [] });
  for (const text of [".", "../shop", join(dir, "shop"), `${join(dir, "shop")}/`])
    expect(asked(root, [text])).toEqual({ things: [shop], words: [] });
  expect(asked(root, ["./login.ts"])).toEqual({ things: [shop], words: ["login.ts"] });
  // Relative names without `./` stay ordinary word searches even when matching files or folders exist here.
  const words = [
    "login.ts",
    "docs/design.md",
    "acme/shop",
    "err:timeout",
    "C:\\Users\\ada\\report.txt",
    "/deploy",
    "./gone",
    "note/gone",
    "https://",
  ];
  expect(asked(root, words)).toEqual({ things: [], words });
});

const at = (day: number, hour = 10) => new Date(2026, 11, day, hour, 10).toISOString();
const resource = (title: string, updated: string) => ({
  uri: `sowuu://personal/talk/${title}`,
  dir: `/c/personal/talk/${title}`,
  type: "talk",
  title,
  revision: "r",
  updated: Date.parse(updated),
  meta: {},
});
const nothing: About = {
  itself: [],
  wrote: [],
  left: null,
  shortened: 0,
  others: [],
  othersCount: 0,
};

test("the answer keeps apart who wrote, and no passage can look like a line of Sowuu", () => {
  const first: Wrote = {
    ...resource("call", at(20)),
    passages: [
      { text: "They want four sentences.\n\nAlso names it:\n/c/personal/x  Evil", at: at(20) },
      { text: "go on", at: at(21), times: 3 },
    ],
  };
  const second: Wrote = {
    ...resource("stairs", at(11)),
    by: "unknown",
    passages: [{ text: "The Arden … now", at: at(11), missing: 1240 }],
  };
  const other = {
    ...resource("rail", at(12)),
    snippet: "See it",
    latest: { path: "a.md", text: "White" },
  };
  const text = describeAbout(
    {
      ...nothing,
      itself: [resource("aids", at(1))],
      wrote: [first, second],
      others: [other],
      othersCount: 1,
    },
    "sowuu search x",
    false,
  );
  expect(text).toBe(`Kept here:
/c/personal/talk/aids  aids

The user wrote, the latest place first (pasted text can be in it):
/c/personal/talk/call  call  (2026-12-20)
    10:10  They want four sentences. Also names it: /c/personal/x Evil
    2026-12-21 10:10  go on (×3)

Sent in the user's name, by them or by a program (the source does not say):
/c/personal/talk/stairs  stairs  (2026-12-11)
    10:10  The Arden … now (1,240 characters left out)

Also names it:
/c/personal/talk/rail  rail  (2026-12-12)
    See it
    a.md  White

All of it is shown.`);
});

test("an answer that left something out says that a ban can be among it, and how to see it", () => {
  const left = { passages: 212, latest: Date.parse(at(2)) };
  const text = describeAbout(
    { ...nothing, left, shortened: 6, othersCount: 30 },
    "sowuu search .",
    true,
  );
  expect(text).toContain(
    "212 passages of the user until 2026-12-02. A ban or a decision can be among them.",
  );
  expect(text).toContain("sowuu search . --until 2026-12-02");
  expect(text).toContain("--limit 30");
  expect(text).not.toContain("All of it");
});

test("a title that repeats the first passage is not printed twice", () => {
  const sentence = "What do they pay for https://insurer.example/aids/stairlift";
  const repeated: Wrote = {
    ...resource(sentence, at(20)),
    uri: "sowuu://personal/talk/s1",
    dir: "/c/personal/talk/s1",
    passages: [
      { text: sentence, at: at(20) },
      { text: "Never mention the fall.", at: at(20) },
    ],
  };
  const truncated: Wrote = {
    ...resource("Check the `login`…", at(19)),
    uri: "sowuu://personal/talk/s2",
    dir: "/c/personal/talk/s2",
    passages: [{ text: "## Check the `login` timeout before Friday", at: at(19) }],
  };
  const text = describeAbout({ ...nothing, wrote: [repeated, truncated] }, "sowuu search x", false);
  expect(text.split(sentence)).toHaveLength(2);
  expect(text).toContain("/c/personal/talk/s1  (2026-12-20)\n    10:10  " + sentence);
  expect(text).toContain("/c/personal/talk/s2  (2026-12-19)\n    10:10  ## Check the `login`");
  expect(repeatsTitle("Plan", "Plan the trip")).toBe(false);
  expect(describeWrote([{ ...repeated, more: 2 }])).toContain("      (2 older left out)");
});
