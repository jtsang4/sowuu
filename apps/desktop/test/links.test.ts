import { uriOf } from "@sowuu/core/names";
import { expect, test } from "vite-plus/test";
import { changedLines, wholeText } from "../src/renderer/lines.ts";
import { addressOf, linksIn } from "../src/renderer/links.ts";

const URI = "sowuu://personal/archive/house";
const files = [
  "index.md",
  "Mill/17 Gate.md",
  "Mill/18 Race.md",
  "Mill/plan (old).png",
  "Mill.md",
  "Garden/Gate.md",
  "Garden/Trees/Pear.md",
  "Yard/Gate.md",
  "Yard/index.md",
  "C#.md",
].map((path) => ({ path }));
const from = (at: string, target: string, by: "path" | "name" = "path") =>
  linksIn(
    URI,
    files,
    at,
  )(target, by)?.map(({ href }) => decodeURIComponent(href).replace(`${URI}/`, ""));
const named = (at: string, target: string) => from(at, target, "name");

test("a path is meant from the directory of its file", () => {
  expect(from("Mill/18 Race.md", "17%20Gate.md")).toEqual(["Mill/17 Gate.md"]);
  expect(from("Mill/18 Race.md", "./17 Gate.md#Wood")).toEqual(["Mill/17 Gate.md"]);
  expect(from("Mill/18 Race.md", "../Garden/Trees/pear")).toEqual(["Garden/Trees/Pear.md"]);
  expect(from("Mill/18 Race.md", "/Garden/Gate.md")).toEqual(["Garden/Gate.md"]);
  // Some editors write every path from the top.
  expect(from("Mill/18 Race.md", "Garden/Gate.md")).toEqual(["Garden/Gate.md"]);
  expect(from("Garden/Trees/Pear.md", "../Mill.md")).toEqual([]);
  expect(from("index.md", "Garden/")).toEqual(["Garden"]);
  expect(from("index.md", "Yard")).toEqual(["Yard/index.md"]);
  expect(from("Mill/18 Race.md", "../index.md")).toEqual([URI]);
  expect(from("index.md", "C%23.md")).toEqual(["C#.md"]);
});

test("a path out of the resource means another one", () => {
  expect(from("index.md", "../boat/index.md")).toEqual(["sowuu://personal/archive/boat"]);
  expect(from("Mill/18 Race.md", "../../../note/trip/day 1.md")).toEqual([
    "sowuu://personal/note/trip/day 1.md",
  ]);
  expect(from("index.md", "../boat/index.md#sails")).toEqual(["sowuu://personal/archive/boat"]);
  // A directory can have such a name. Opening it tells whether there is one.
  expect(from("index.md", "../README.md")).toEqual(["sowuu://personal/archive/README.md"]);
  for (const nowhere of [
    "../../../../etc/hosts",
    "../../x",
    "../conflicts/a.md",
    "../aux/index.md",
  ]) {
    expect(from("index.md", nowhere)).toEqual([]);
  }
});

test("a path leads out of a folder named in any script, and into another", () => {
  const mum = uriOf("personal/家人/妈妈 100%");
  const leads = (target: string, at = "index.md") =>
    linksIn(mum, [{ path: "吃药/早上 (1).md" }], at)(target, "path");
  expect(leads("吃药/早上 (1).md")).toEqual([
    { href: uriOf("personal/家人/妈妈 100%/吃药/早上 (1).md"), label: "吃药/早上 (1).md" },
  ]);
  expect(leads("../爸爸/index.md")).toMatchObject([{ href: uriOf("personal/家人/爸爸") }]);
  expect(leads("../../../House/Roof%20%232/Plan.md", "吃药/早上 (1).md")).toMatchObject([
    { href: uriOf("personal/House/Roof #2/Plan.md") },
  ]);
});

test("a name means the nearest file, and all of them if none is near", () => {
  expect(named("index.md", "17 gate")).toEqual(["Mill/17 Gate.md"]);
  expect(named("index.md", "Pear#Blossom")).toEqual(["Garden/Trees/Pear.md"]);
  expect(named("index.md", "Trees/Pear")).toEqual(["Garden/Trees/Pear.md"]);
  expect(named("Yard/index.md", "Gate")).toEqual(["Yard/Gate.md"]);
  expect(named("index.md", "Gate")).toEqual(["Garden/Gate.md", "Yard/Gate.md"]);
  // The file, not the directory with the same name.
  expect(named("index.md", "Mill")).toEqual(["Mill.md"]);
  expect(named("index.md", "C#")).toEqual(["C#.md"]);
  expect(named("index.md", "plan (old).png")).toEqual(["Mill/plan (old).png"]);
});

test("a link that leads nowhere is known, and the web is left alone", () => {
  expect(from("index.md", "Mill/19 Pond.md")).toEqual([]);
  expect(named("index.md", "Pond")).toEqual([]);
  for (const other of ["https://example.org/a.md", "mailto:a@example.org", URI, "#wood", ""]) {
    expect(from("index.md", other)).toBeUndefined();
  }
});

test("an address survives every character that a name can have", () => {
  expect(addressOf(URI, "Mill/plan (old) #1 100%.png")).toBe(
    `${URI}/Mill/plan%20%28old%29%20%231%20100%25.png`,
  );
  expect(addressOf(URI, "index.md")).toBe(URI);
});

test("what a version removed stands where it was", () => {
  const hunks = [
    { oldStart: 1, oldLines: 2, newStart: 1, newLines: 2, lines: ["-a", "+A", " b"] },
    { oldStart: 5, oldLines: 1, newStart: 5, newLines: 0, lines: ["-e"] },
  ];
  const show = (lines: ReturnType<typeof wholeText>) =>
    lines.map(({ text, mark = "" }) => `${mark} ${text}`.trim());
  expect(show(wholeText("A\nb\nc\nd\nf\n", hunks))).toEqual([
    "removed a",
    "new A",
    "b",
    "c",
    "d",
    "removed e",
    "f",
  ]);
  expect(show(changedLines(hunks))).toEqual(["removed a", "new A", "b", "gap ⋯", "removed e"]);
  expect(wholeText("")).toEqual([]);
});
