import { expect, test } from "vite-plus/test";
import { highlight } from "../src/highlight.ts";

const kinds = (code: string, language: string) =>
  highlight(code, language)
    .filter((token) => token.kind)
    .map(({ text, kind }) => `${kind}:${text}`);

test("finds the parts of common languages and never loses text", () => {
  const ts = 'const a = "x // y"; // note\nreturn `b` + 0x1f;';
  expect(kinds(ts, "ts")).toEqual([
    "keyword:const",
    'string:"x // y"',
    "comment:// note",
    "keyword:return",
    "string:`b`",
    "number:0x1f",
  ]);
  expect(kinds('echo "$#" # done', "bash")).toEqual(['string:"$#"', "comment:# done"]);
  expect(kinds("SELECT 1 -- one", "sql")).toEqual(["keyword:SELECT", "number:1", "comment:-- one"]);
  expect(kinds("--- a\n-old\n+new\n", "diff")).toEqual(["removed:-old\n", "added:+new\n"]);
  for (const language of ["ts", "bash", "sql", "html", "diff", "unknown", ""]) {
    const text = highlight(ts, language).map((token) => token.text);
    expect(text.join("")).toBe(ts);
  }
});
