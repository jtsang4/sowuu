import * as fs from "node:fs";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { createClient } from "../../../packages/core/src/ipc.ts";
import { onePlace, page, troubleOf } from "./place.ts";

const { place, web } = await onePlace();
const gh = place.program("gh");
const device = await place.device("mac");

const issue = (body: string, comments: object[] = []) => ({
  title: "Retry",
  state: "OPEN",
  author: { login: "mara" },
  createdAt: "2026-12-30T10:00:00Z",
  body,
  comments,
});

test("a program runs only after a yes, and a new login brings the page back", async () => {
  const url = "https://github.com/acme/shop/issues/7";
  gh.answer(issue("Retries: 3"));
  expect(await device.keep(url)).toMatch(/FAILED[\s\S]*Ask the person first[\s\S]*`gh`/);
  expect(place.calls("gh")).toEqual([]);
  await device.keep(url, "--approved");
  expect((await device.copy(url)).text).toContain("Retries: 3");

  gh.fail("To get started with GitHub CLI, please run:  gh auth login", 4);
  place.clock(5);
  expect(await device.check()).toContain("Log in again with `gh auth login`");
  expect(troubleOf(await device.copy(url))).toMatchObject({
    kind: "login",
    login: "gh auth login",
    device: "mac",
  });
  gh.answer(issue("Retries: 5"));
  place.clock(10);
  expect(await device.check()).not.toContain("Log in");
  const copy = await device.copy(url);
  expect(copy.text).toContain("Retries: 5");
  expect(troubleOf(copy)).toBeUndefined();

  gh.answer("{}");
  expect(await device.keep(url)).toContain("NOT UP TO DATE");
  expect((await device.copy(url)).text).toContain("Retries: 5");
});

test("every change is listed when a text comes back", async () => {
  const url = "https://github.com/acme/shop/issues/8";
  const body = "Detail about the decision. ".repeat(200);
  const comment = { author: { login: "lin" }, createdAt: "2027-01-01T09:00:00Z", body };
  for (const [day, state] of ["A", "B", "A", "C"].entries()) {
    gh.answer(issue(`State ${state}`, [comment]));
    place.clock(day * 24);
    if (day === 0) await device.keep(url, "--approved");
    else await device.check();
  }
  const back = await device.at(url, place.day(0));
  expect(back).toContain("[Cut. All of it:");
  const changes = back.split("\n").find((l) => l.includes("Changes were found on:"))!;
  expect(changes.split(";")).toHaveLength(3);
});

test("a login that is missing does not make other pages look old", async () => {
  web.pages["/a"] = page("Fees", "fee 1");
  gh.answer(issue("Retries: 3"));
  await device.keep(`${web.url}/a`);
  await device.keep("https://github.com/acme/shop/issues/9", "--approved");
  gh.fail("HTTP 401: Bad credentials (https://api.github.com/graphql)");
  place.clock(5);
  await device.check();
  const { needs } = await device.json<{ needs: { values: string[] }[] }>("status");
  expect(needs.map((n) => n.values)).toEqual([["gh"]]);
});

test("each program needs a yes, also when a rule changes later", async () => {
  const url = "https://github.com/acme/shop/issues/10";
  gh.answer(issue("x"));
  place.program("other").answer("# Page\n\nfrom other");
  await device.keep(url, "--approved");
  const rule = {
    id: "mine",
    match: "^https://github\\.com/acme/",
    program: "other",
    args: ["{url}"],
  };
  const file = place.file("rule.json", JSON.stringify(rule));
  expect(await device.script("rules", "--add", file)).toContain("Added mine");
  expect(await device.keep("https://github.com/acme/shop/wiki")).toContain("`other`");
  place.clock(5);
  await device.check();
  expect(place.calls("other")).toEqual([]);
  expect(troubleOf(await device.copy(url))?.text).toContain("Nobody has allowed `other`");
  await device.keep("https://github.com/acme/shop/wiki", "--approved");
  expect((await device.copy("https://github.com/acme/shop/wiki")).text).toContain("from other");

  fs.writeFileSync(join(device.root, "tool"), "", { mode: 0o755 });
  const inside = { ...rule, id: "inside", program: join(device.root, "tool") };
  const bad = place.file("bad.json", JSON.stringify(inside));
  expect(await device.script("rules", "--add", bad)).toContain("outside the context directory");
});

test("comments that are missing once make no new version", async () => {
  const lark = place.program("lark-cli");
  const answer = (comments: object) => ({
    ok: true,
    data: { document: { content: "# Spec\n\nRetries: 3.", reference_map: { comments } } },
  });
  const said = (text: string) => ({ data: `<comment><msg>${text}</msg></comment>` });
  const tips = { data: "too many" };
  const all = { c1: said("Keep it."), c2: said("Why?") };
  lark.answer(answer(all));
  const url = "https://acme.feishu.cn/docx/abc";
  await device.keep(url, "--approved");
  for (const [i, some] of [{ tips }, { c1: all.c1, tips }].entries()) {
    lark.answer(answer(some));
    place.clock(24 * (i + 1));
    expect(await device.keep(url)).toContain("did not return everything");
    expect(await device.at(url, place.day(i + 1))).toContain("Why?");
  }
  lark.answer(answer(all));
  place.clock(72);
  expect(await device.keep(url)).not.toContain("did not return everything");
  expect(await device.versions(url)).toHaveLength(1);
});

test("program permission is shown in auto and rules, revocable in one step, refuses without running, and asks again", async () => {
  const tool = place.program("harbour-tool");
  tool.answer("# Berth fees\n\nSummer rate is 420.");
  const rule = {
    id: "harbour",
    name: "Harbour",
    match: "^https://harbour\\.example/docs/",
    program: "harbour-tool",
    args: ["{url}"],
  };
  const ruleFile = place.file("harbour-rule.json", JSON.stringify(rule));
  expect(await device.script("rules", "--add", ruleFile)).toContain("Added harbour");

  const url = "https://harbour.example/docs/berth";
  // Before approval, keep.ts asks for consent and never runs the program.
  expect(await device.keep(url)).toContain("Ask the person first");
  expect(place.calls("harbour-tool")).toEqual([]);

  // Allow -> check runs it and saves copy.
  expect(await device.keep(url, "--approved")).toContain("Saved:");
  expect(place.calls("harbour-tool")).toHaveLength(1);
  expect((await device.copy(url)).text).toContain("Summer rate is 420.");

  // Both `sowuu auto` and `rules.ts` show the full executable path and address on this device.
  const autoBefore = await device.cli("auto");
  expect(autoBefore).toContain("harbour-tool");
  expect(autoBefore).toContain(url);
  const rulesList = await device.script("rules");
  expect(rulesList).toContain("Allowed on");
  expect(rulesList).toContain("harbour-tool");
  expect(rulesList).toContain(url);

  // Take back via script -> next check does NOT run the program and says so plainly.
  expect(await device.script("rules", "--revoke", "harbour-tool")).toContain(
    "Took back permission for harbour-tool",
  );
  const subs = await device.json<{ id: string; extension: string; params: { program?: string } }[]>(
    "auto",
    "ls",
  );
  const harbourSub = subs.find(
    (s) => s.extension === "kept" && s.params.program === "harbour-tool",
  );
  expect(harbourSub).toBeDefined();
  const callsAfterAllow = place.calls("harbour-tool").length;
  await expect(device.cli("auto", "run", harbourSub!.id)).rejects.toThrow();
  expect(place.calls("harbour-tool")).toHaveLength(callsAfterAllow);
  const autoAfterRevoke = await device.cli("auto");
  expect(autoAfterRevoke).toContain("This program may no longer run on this device.");
  expect(await device.cli("status")).toContain("This program may no longer run on this device.");

  // Copy stays intact, `sowuu auto` no longer lists the allowed path, and asking again needs new consent.
  expect((await device.copy(url)).text).toContain("Summer rate is 420.");
  expect(autoAfterRevoke).not.toContain(url);
  expect(await device.keep(url)).toContain("Ask the person first");
  expect(place.calls("harbour-tool")).toHaveLength(callsAfterAllow);

  // Re-approving works; taking back via forgetSourceLocal turns the source off with no trouble,
  // and re-allowing via keep.ts --approved resumes it so future checks continue.
  tool.answer("# Berth fees\n\nSummer rate is 450.");
  expect(await device.keep(url, "--approved")).toContain("Summer rate is 450.");
  expect(place.calls("harbour-tool")).toHaveLength(callsAfterAllow + 1);

  await createClient(device.home).forgetSourceLocal({ id: harbourSub!.id });
  const afterForget = (await device.json<{ id: string; enabled: boolean }[]>("auto", "ls")).find(
    (s) => s.id === harbourSub!.id,
  );
  expect(afterForget?.enabled).toBe(false);
  expect(await device.cli("status")).not.toContain(
    "This program may no longer run on this device.",
  );

  tool.answer("# Berth fees\n\nSummer rate is 475.");
  expect(await device.keep(url, "--approved")).toContain("Summer rate is 475.");
  const afterReallow = (await device.json<{ id: string; enabled: boolean }[]>("auto", "ls")).find(
    (s) => s.id === harbourSub!.id,
  );
  expect(afterReallow?.enabled).toBe(true);
  tool.answer("# Berth fees\n\nSummer rate is 490.");
  place.clock(24);
  await device.cli("auto", "run", harbourSub!.id);
  expect((await device.copy(url)).text).toContain("Summer rate is 490.");

  await device.cli("auto", "pause");
  try {
    await device.cli("auto", "rm", harbourSub!.id);
  } finally {
    await device.cli("auto", "resume");
  }
  expect(await device.keep(url)).toContain("Ask the person first");
  expect((await device.copy(url)).text).toContain("Summer rate is 490.");
});
