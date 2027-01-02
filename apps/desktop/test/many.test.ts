import * as fs from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ElectronApplication, Page } from "playwright";
import { afterAll, beforeAll, expect, test, vi } from "vite-plus/test";
import { Demo } from "./demo.ts";
import { writeSessions } from "./sessions.ts";

// The real window with a year of sessions, too many to go through one by one.
const demo = new Demo();
const errors: string[] = [];

let app: ElectronApplication;
let page: Page;
let written = 0;

const eventually = (check: () => void | Promise<void>) =>
  vi.waitFor(check, { timeout: process.env.CI ? 60_000 : 20_000, interval: 100 });
const button = (name: string | RegExp) => page.getByRole("button", { name, exact: true });
const sidebar = (name: string) =>
  page.getByRole("navigation").getByRole("button", { name: new RegExp(`^${name}`) });
const list = () => page.getByRole("listbox", { name: "Items" });
const rows = () => list().getByRole("option");
const chosen = () => list().getByRole("option", { selected: true });
const says = (text: string) => page.getByRole("status").getByText(text, { exact: true }).waitFor();
const total = (n: number) => says(`${n.toLocaleString("en")} in total`);
const tab = (name: string) => page.getByRole("tab", { name, exact: true });
const projects = () => page.getByRole("group", { name: "Folders" }).getByRole("button");
const SHOP = "/home/me/code/storefront";
/** Opens one project from the list of all. */
async function openProject(name: string) {
  await tab("Folders").click();
  await projects().filter({ hasText: name }).click();
}
/** Goes back to all conversations. */
async function leaveProject(name: string) {
  await button(name).click();
  await tab("All").click();
}
const listed = async (...args: string[]) =>
  (JSON.parse(await demo.cli("laptop", "--json", "ls", ...args, "--limit", "5000")) as object[])
    .length;

beforeAll(async () => {
  written = writeSessions(demo.sessions("laptop"), false);
  await demo.cli("laptop", "init", "--root", demo.root("laptop"), "--name", "laptop");
  const { id } = JSON.parse(
    await demo.cli("laptop", "--json", "sub", "add", "agent-sessions/claude-code"),
  ) as { id: string };
  await demo.cli("laptop", "sub", "run", id);
  expect(await listed("agent-session")).toBe(written);
  ({ app, page } = await demo.open("laptop"));
  page.setDefaultTimeout(process.env.CI ? 45_000 : 6000);
  page.on("pageerror", (error) => errors.push(error.message));
}, 120_000);
afterAll(async () => {
  await demo.close();
  expect(errors).toEqual([]);
});

test("the agents of a session are part of it, and open in place", async () => {
  await sidebar("Conversations").click();
  await total(written);
  await page.getByLabel(/^Search in/).fill("reproduce race");
  await rows().first().click();
  const main = page.locator("main");
  await main.getByText("3 agents worked on this").click();
  await main.getByText("Reproduce the race in a test", { exact: true }).click();
  await main.getByRole("heading", { name: "Task" }).waitFor();
  await main.getByText("Reproduce the race in a test.", { exact: true }).waitFor();
  expect(await main.getByRole("heading", { name: "Agents" }).count()).toBe(0);
  // The transcripts and the texts of the agents, and what Claude Code noted about each.
  await main.getByRole("button", { name: "Show all 10 files" }).click();
  await main.getByText("original/subagents/agent-a2.meta.json.zst").waitFor();
});

// Many steps, each with its own limit. Together they take almost a minute on a slow computer of the CI.
test(
  "a long list is narrowed down, and all of it is chosen, deleted and brought back",
  { timeout: 180_000 },
  async () => {
    await sidebar("Conversations").click();
    await total(written);
    const inShop = await listed("agent-session", "--where", `project=${SHOP}`);
    await openProject("storefront");
    await total(inShop);
    await button("Select all").click();
    await says(`${inShop} selected`);
    await button("Delete").click();
    await page.getByText("Nothing here").waitFor();
    expect(await listed("agent-session")).toBe(written - inShop);
    await button(/^Undo/).click();
    await total(inShop);

    // Only a part of the list is loaded, and everything is chosen.
    await leaveProject(SHOP);
    await total(written);
    await rows().first().click();
    await list().press("ControlOrMeta+a");
    await says(`${written} selected`);
    await list().press("Escape");
    await total(written);
    await openProject("storefront");
    await list().press("ControlOrMeta+a");
    await says(`${inShop} selected`);
    await button("Delete").click();
    await page.getByText("Nothing here").waitFor();

    await sidebar("Deleted").click();
    await total(inShop);
    await page.getByLabel("Search in Deleted").fill("race");
    await eventually(async () => {
      const titles = await page.locator("div.min-h-14 div.font-medium").allTextContents();
      expect(titles.length).toBeGreaterThan(0);
      for (const title of titles) expect(title).toContain("race");
    });
    const some = await page.getByRole("checkbox").count();
    expect(some).toBeGreaterThan(1);
    await page.getByRole("checkbox").first().check();
    await says("1 selected");
    await button("Restore").first().click();
    await total(some - 1);
    await page.getByLabel("Search in Deleted").fill("");
    await total(inShop - 1);
    await button("Select all").click();
    await says(`${inShop - 1} selected`);
    await button("Restore").first().click();
    await page.locator("main").getByText("Nothing here").waitFor();
    expect(await listed("agent-session")).toBe(written);
  },
);

test("sessions of a period are shown, searched and chosen", async () => {
  await sidebar("Conversations").click();
  await tab("All").click();
  await total(written);
  const dayBefore = (days: number) => {
    const date = new Date();
    date.setDate(date.getDate() - days);
    return new Intl.DateTimeFormat("sv").format(date);
  };
  const period = page.getByLabel("Time", { exact: true });
  await period.selectOption("Past 30 days");
  await total(await listed("agent-session", "--since", dayBefore(29)));

  await period.selectOption("From … to …");
  await page.getByLabel("First day").fill(dayBefore(90));
  await page.getByLabel("Last day").fill(dayBefore(31));
  const range = ["--since", dayBefore(90), "--until", dayBefore(31)];
  const inRange = await listed("agent-session", ...range);
  expect(inRange).toBeGreaterThan(10);
  expect(inRange).toBeLessThan(written);
  await total(inRange);
  await openProject("storefront");
  const both = await listed("agent-session", ...range, "--where", `project=${SHOP}`);
  await total(both);
  await button("Select all").click();
  await says(`${both} selected`);
  // Opening one keeps the period, and leaving the list ends it.
  await rows().first().click();
  await says(`${both} selected`);
  expect(await page.getByLabel("Last day").inputValue()).toBe(dayBefore(31));
  await period.selectOption("Any time");
  await page.getByLabel("Last day").waitFor({ state: "detached" });
  await leaveProject(SHOP);
  await total(written);
});

test("what is due later is not in the past days", async () => {
  const ask = join(demo.root("laptop"), "skills/questions/scripts/ask.ts");
  const question = (title: string, days: number) => {
    const until = new Date();
    until.setDate(until.getDate() + days);
    const day = new Intl.DateTimeFormat("sv").format(until);
    const given = ["--title", title, "--otherwise", "It stays as it is.", "--until", day];
    return demo.cli("laptop", "run", ask, ...given, "--next", "Tell the harbour.");
  };
  await question("Which berth is ours today?", 0);
  await question("Which colour gets the boat?", 14);
  await sidebar("Questions").click();
  await total(2);
  const period = page.getByLabel("Time", { exact: true });
  for (const name of ["Past 7 days", "Today"]) {
    await period.selectOption(name);
    await total(1);
    await rows().filter({ hasText: "berth" }).waitFor();
    expect(await period.locator("option:checked").textContent()).toBe(name);
    await page.getByRole("heading", { name: "Questions", exact: true }).waitFor();
  }
  await period.selectOption("Any time");
  await total(2);
});

test("sessions are shown by project, also when they are searched", async () => {
  await sidebar("Conversations").click();
  await tab("Folders").click();
  await eventually(async () => expect(await projects().count()).toBe(5));
  const inShop = await listed("agent-session", "--where", `project=${SHOP}`);
  expect(await projects().filter({ hasText: "storefront" }).textContent()).toContain(
    inShop.toLocaleString("en"),
  );
  expect(await list().count()).toBe(0);

  // It stays like this in other places, and the arrow keys go through it.
  await sidebar("Everything").click();
  await rows().first().waitFor();
  await sidebar("Conversations").click();
  await page.getByLabel(/^Search in/).fill("reproduce race");
  await page.getByLabel(/^Search in/).press("ArrowDown");
  await eventually(async () =>
    expect(await page.locator(":focus").textContent()).toBe(
      (await projects().allTextContents())[0],
    ),
  );
  await page.keyboard.press("Enter");
  await eventually(async () => expect(await rows().count()).toBeGreaterThan(0));
  await eventually(async () =>
    expect(await list().evaluate((x) => x === document.activeElement)).toBe(true),
  );
  await page.getByLabel(/^Search in/).fill("");
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await projects().first().waitFor();
  await tab("All").click();
  await page.getByLabel(/^Search in/).fill("");
  await total(written);
});

test("the command that continues a session is copied", async () => {
  await rows().first().click();
  await button("Copy the command to continue").click();
  await page.getByText(/^Command copied/).waitFor();
  const copied = await app.evaluate(({ clipboard }) => clipboard.readText());
  expect(copied).toMatch(/^cd '\/home\/me\/code\/[\w-]+' && claude --resume [0-9a-f-]{36}$/);
});

test("some of a list are chosen with the mouse and with the keyboard", async () => {
  await sidebar("Conversations").click();
  await total(written);
  const at = (n: number) => rows().nth(n);
  await at(1).click();
  await at(4).click({ modifiers: ["Shift"] });
  await says("4 selected");
  // A range replaces the one before.
  await at(2).click({ modifiers: ["Shift"] });
  await says("2 selected");
  await at(6).click({ modifiers: ["ControlOrMeta"] });
  await says("3 selected");
  // The page shows another one, and the choice stays.
  await at(8).click();
  await says("3 selected");
  await at(8).locator("[data-check]").click();
  await says("4 selected");
  expect(await chosen().count()).toBe(4);
  await button("Clear selection").click();
  await total(written);

  await at(0).click();
  await list().press("Shift+ArrowDown");
  await list().press("Shift+ArrowDown");
  await says("3 selected");
  await list().press(" ");
  await says("2 selected");
  await sidebar("Everything").click();
  await sidebar("Conversations").click();
  await total(written);
});

test("more of the list stays loaded when something is opened, and a search can go on in a list", async () => {
  expect(written).toBeGreaterThan(300);
  await eventually(async () => expect(await rows().count()).toBe(300));
  await button("Show more").click();
  await eventually(async () => expect(await rows().count()).toBe(written));
  await rows().nth(310).click();
  await page.locator("main article, main h1").first().waitFor();
  expect(await rows().count()).toBe(written);

  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("dialog").getByRole("combobox").fill("find cause");
  await page.getByRole("dialog").getByText("Show all in a list").click();
  expect(await page.getByLabel("Search in Everything").inputValue()).toBe("find cause");
  await total(written);
  await rows().first().click();
  expect(await page.getByLabel("Search in Everything").inputValue()).toBe("find cause");
});

test("both palette and list search warn while files are still being indexed", async () => {
  demo.write("laptop", "personal/note/locked/index.md", "# Locked\n\nBody.\n");
  demo.write("laptop", "personal/note/locked/extra.md", "Extra text.\n");
  await demo.cli("laptop", "scan");
  await demo.cli("laptop", "daemon", "stop");
  const home = demo.home("laptop");
  const db = new DatabaseSync(join(home, "state.db"));
  const rev = db
    .prepare("SELECT data FROM revisions WHERE path = 'personal/note/locked' LIMIT 1")
    .get() as { data: string };
  const { files } = JSON.parse(rev.data) as {
    files: { path: string; hash: string; chunks?: string[] }[];
  };
  const extra = files.find((f) => f.path === "extra.md")!;
  const chunk = extra.chunks?.[0] ?? extra.hash;
  const blob = join(home, "blobs", chunk.slice(0, 2), chunk);
  db.exec("DELETE FROM unflushed; DELETE FROM search_w_rows WHERE path = 'personal/note/locked'");
  db.close();
  // Nobody can read a directory as a file, on any system.
  fs.renameSync(blob, `${blob}.aside`);
  fs.mkdirSync(blob);
  try {
    await demo.cli("laptop", "status");
    await sidebar("Everything").click();
    await page.getByLabel("Search in Everything").fill("locked");
    await page.getByText("Still indexing files. Results may be incomplete.").waitFor();
    await page.keyboard.press("ControlOrMeta+k");
    await page.getByRole("dialog").getByRole("combobox").fill("locked");
    await page
      .getByRole("dialog")
      .getByText("Still indexing files. Results may be incomplete.")
      .waitFor();
    await page.keyboard.press("Escape");
  } finally {
    fs.rmdirSync(blob);
    fs.renameSync(`${blob}.aside`, blob);
  }
});
