import { expect, test } from "vite-plus/test";
import { finderOf, linkKey } from "../src/links.ts";

test("a link is the same however somebody writes it", () => {
  const key = linkKey("https://insurer.example/aids/stairlift");
  for (const link of [
    "http://www.Insurer.example/aids/stairlift/",
    "https://insurer.example/aids/stairlift#prices",
    "https://insurer.example/aids/stairlift?utm_source=mail&fbclid=1",
    "https://insurer.example/aids/stairlift?from=from_copylink",
  ])
    expect(linkKey(link)).toBe(key);
  for (const other of [
    "https://insurer.example/aids/stairlift2",
    "https://insurer.example/aids/Stairlift",
    "https://insurer.example/aids/stairlift?page=2",
    "https://insurer.example:8080/aids/stairlift",
    "https://insurer.example/aids/stairlift#/prices",
  ])
    expect(linkKey(other)).not.toBe(key);
  expect(linkKey("https://a.example/%E8%B4%B9%E7%94%A8")).toBe(linkKey("https://a.example/费用"));
  for (const text of ["stairlift", "sowuu://personal/note/a", "mailto:a@b.example", "https://"])
    expect(linkKey(text)).toBeNull();
});

test("a text names a link, also within a sentence, but not one that only begins like it", () => {
  const find = finderOf(new Set([linkKey("https://a.example/wiki/Lift_(stairs)")!]), new Set());
  const names = (text: string) => find(text) >= 0;
  for (const text of [
    "see https://a.example/wiki/Lift_(stairs).",
    "(https://a.example/wiki/Lift_(stairs))",
    "[lift](https://www.a.example/wiki/Lift_%28stairs%29#x), please",
    "**https://a.example/wiki/Lift_(stairs)**",
    "a.example/wiki/Lift_(stairs) is old, and https://a.example/other too",
    "https://a.example/other then https://a.example/wiki/Lift_(stairs)",
    "看https://a.example/wiki/Lift_(stairs)的内容，谢谢",
  ])
    expect(names(text), text).toBe(true);
  for (const text of [
    "https://a.example/wiki/Lift_(stairs)/history",
    "https://a.example/wiki/Lift",
    "https://b.a.example/wiki/Lift_(stairs)",
    "https://xa.example/wiki/Lift_(stairs)",
  ])
    expect(names(text), text).toBe(false);
});

test("a text names content by its address or its path", () => {
  const find = finderOf(new Set(), new Set(["personal/note/plan", "personal/家人/妈妈 1"]));
  expect(find("see ~/sowuu/personal/note/plan/index.md")).toBe(12);
  expect(find("sowuu://personal/note/plan的内容")).toBeGreaterThan(0);
  expect(find("sowuu://personal/%E5%AE%B6%E4%BA%BA/%E5%A6%88%E5%A6%88%201")).toBeGreaterThan(0);
  expect(find("~/sowuu/personal/家人/妈妈 1")).toBeGreaterThan(0);
  expect(find("personal/note/plan-b and impersonal/note/plan")).toBe(-1);
});
