import type { Token } from "marked";
import { expect, test } from "vite-plus/test";
import { lexWithNames, type NameLink } from "../src/links.ts";

/** Every `[[name]]` in a text, wherever it stands. */
function names(text: string): string[] {
  const found: string[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) return value.forEach(visit);
    if (typeof value !== "object" || value === null) return;
    const token = value as Token | NameLink;
    if (token.type === "name") {
      const { embed, target, text: shown } = token as NameLink;
      found.push(`${embed ? "!" : ""}${target}${shown === target ? "" : ` as ${shown}`}`);
    }
    Object.values(token).forEach(visit);
  };
  visit(lexWithNames(text));
  return found;
}

test("names in double brackets are links, also in lists, tables and emphasis", () => {
  expect(names("See [[17 Gate]] and **[[Mill/18 Race#Wheel|the race]]**.")).toEqual([
    "17 Gate",
    "Mill/18 Race#Wheel as the race",
  ]);
  expect(names("- ![[plan.png]]\n\n| a | b |\n| - | - |\n| [[x\\|y]] | z |")).toEqual([
    "!plan.png",
    "x as y",
  ]);
  expect(names("[[磨坊/十七 门]]")).toEqual(["磨坊/十七 门"]);
});

test("what has another meaning stays as it is", () => {
  expect(names("`[[ -f a ]]` and\n\n```sh\nif [[ -f a ]]; then [[x]]; fi\n```")).toEqual([]);
  expect(names("if [[ -f a ]] then")).toEqual([]);
  expect(
    names("As shown [[1]](https://example.org) and [[2]].\n\n[2]: https://example.org"),
  ).toEqual([]);
});
