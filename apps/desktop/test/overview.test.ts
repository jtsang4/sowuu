import type { ElectronApplication, Page } from "playwright";
import { afterAll, beforeAll, expect, test, vi } from "vite-plus/test";
import type { ResourceChange, ResourceChanges } from "../src/renderer/changes.svelte.ts";
import { Demo } from "./demo.ts";
import { askedFor, pretend, writeGuesthouse } from "./guesthouse.ts";

// Somebody who opens the app for five minutes, and an extension that Sowuu has never heard of.
const demo = new Demo();
const errors: string[] = [];
const HOUR = 3_600_000;
let app: ElectronApplication;
let page: Page;
let logOut: () => void;

const eventually = (check: () => void | Promise<void>) =>
  vi.waitFor(check, { timeout: process.env.CI ? 20_000 : 8000, interval: 100 });
const headline = (name: string) => page.getByRole("heading", { level: 1, name, exact: true });
const card = (name: string) => page.getByRole("article", { name });
const button = (name: string) => page.getByRole("button", { name, exact: true });
/** The local date and time so many hours from now, as people and agents write it. */
const at = (hours: number) =>
  new Date(Date.now() + hours * HOUR).toLocaleString("sv").slice(0, 16).replace(" ", "T");
const ask = (id: string, title: string, text: string, fields: Record<string, string> = {}) => {
  const lines = Object.entries({ title, stage: "asked", ...fields }).map(([k, v]) => `${k}: ${v}`);
  const file = `personal/request/${id}/index.md`;
  demo.write("desk", file, `---\n${lines.join("\n")}\n---\n${text}\n`);
};
const read = (id: string) => demo.read("desk", `personal/request/${id}/index.md`);

beforeAll(async () => {
  const guesthouse = writeGuesthouse(demo.dir, 3);
  logOut = guesthouse.logOut;
  await demo.cli("desk", "init", "--root", demo.root("desk"), "--name", "Desk");
  await demo.cli("desk", "ext", "add", guesthouse.source, "--yes");
  await demo.cli("desk", "sub", "add", "guesthouse/mail");
  await demo.cli("desk", "sub", "run");
  demo.write("desk", "personal/guest/brandt/index.md", "# Family Brandt\n\nThey arrive at 19:30\n");
  ({ app, page } = await demo.open("desk"));
  page.setDefaultTimeout(process.env.CI ? 20_000 : 6000);
  page.on("pageerror", (error) => errors.push(error.message));
}, 60_000);
afterAll(async () => {
  await demo.close();
  expect(errors).toEqual([]);
});

test("says that nothing waits, and on what that is based", async () => {
  await headline("Nothing is waiting for you").waitFor();
  await page.getByText(/^Booking mail works, last checked at \d\d:\d\d\.$/).waitFor();
  await page
    .getByRole("region", { name: "What has happened" })
    .getByText("Family Brandt")
    .waitFor();
});

test("shows what an extension asks the person, what ends first at the top, and takes an answer there", async () => {
  ask("plumber", "Can the plumber come?", "The water is off for **two hours**.");
  ask("towels", "Which towels?", "The shop closes.", { until: at(50) });
  ask("deposit", "Give the deposit back?", "It is 180 €.", { until: at(5) });
  ask("settled", "Settled before", "Nobody has to do anything.", { stage: "yes" });
  await headline("3 things are waiting for you").waitFor();
  const titles = page.getByRole("article").getByRole("heading");
  expect((await titles.allTextContents()).map((title) => title.trim())).toEqual([
    "Give the deposit back?",
    "Which towels?",
    "Can the plumber come?",
  ]);
  await card("Give the deposit back?")
    .getByText(/^Until /)
    .waitFor();
  await card("Can the plumber come?").getByText("two hours").waitFor();
  await page
    .getByRole("navigation")
    .getByRole("button", { name: /^Overview\s*3$/ })
    .waitFor();

  // One click.
  await card("Give the deposit back?").getByRole("button", { name: "Yes" }).click();
  await page.getByText("Yes, they will be told").waitFor();
  await headline("2 things are waiting for you").waitFor();
  expect(read("deposit")).toContain("stage: yes");

  // One sentence. What was typed stays while it is not accepted, and while they look at something else.
  const sentence = () => card("Which towels?").getByRole("textbox", { name: "Answer" });
  await sentence().fill("?");
  await sentence().press("Enter");
  await card("Which towels?").getByRole("alert").getByText("That is no answer").waitFor();
  expect(await sentence().inputValue()).toBe("?");
  await sentence().fill("The blue ones");
  await page
    .getByRole("navigation")
    .getByRole("button", { name: /^Everything/ })
    .click();
  await page
    .getByRole("navigation")
    .getByRole("button", { name: /^Overview/ })
    .click();
  expect(await sentence().inputValue()).toBe("The blue ones");
  await sentence().press("Enter");
  await headline("One thing is waiting for you").waitFor();
  expect(read("towels")).toMatch(/stage: answered[\s\S]*The blue ones/);

  // More than a sentence.
  await card("Can the plumber come?").getByRole("button", { name: "Another day" }).click();
  await page.getByRole("dialog").getByLabel("Day").fill("Thursday");
  await page.getByRole("dialog").getByRole("button", { name: "Another day" }).click();
  await headline("Nothing is waiting for you").waitFor();
  expect(read("plumber")).toMatch(/stage: moved[\s\S]*day: Thursday/);
});

test("says what is too late, and does not ask for it any more", async () => {
  ask("choir", "May the choir come?", "They look elsewhere.", { until: at(-30) });
  await page.getByText("One more is too late now.").waitFor();
  await headline("Nothing is waiting for you").waitFor();
  expect(await page.getByRole("article").count()).toBe(0);
  await page.getByText("It ended").waitFor();
  await button("Show").click();
  await page.getByRole("heading", { level: 1, name: "May the choir come?" }).waitFor();
  await page
    .getByRole("navigation")
    .getByRole("button", { name: /^Overview/ })
    .click();
});

test("shows a few of many, and the others when asked", async () => {
  for (const n of [1, 2, 3, 4, 5]) ask(`many${n}`, `Question ${n}`, "Yes or no?", { until: at(n) });
  await headline("5 things are waiting for you").waitFor();
  expect(await page.getByRole("article").count()).toBe(3);
  await page.getByText("2 more are waiting").waitFor();
  await button("Show").first().click();
  await card("Question 5").waitFor();
  for (const n of [1, 2, 3, 4, 5]) ask(`many${n}`, `Question ${n}`, "Yes or no?", { stage: "no" });
  await headline("Nothing is waiting for you").waitFor();
});

test("counts a source that does not work among what waits", async () => {
  logOut();
  await demo.cli("desk", "sub", "run").catch(() => {});
  await headline("One thing is waiting for you").waitFor();
  await page.getByText(/^Nobody is logged in.* · Last up to date: .+$/).waitFor();
  expect(await page.getByText("last checked at").count()).toBe(0);
  await button("Show").first().click();
  await page.getByRole("tab", { name: "Sources", selected: true }).waitFor();
  await page
    .getByRole("navigation")
    .getByRole("button", { name: /^Overview/ })
    .first()
    .click();
});

test("says what has happened since they last looked, and how much was collected", async () => {
  const change = (n: number, type: string, rest: Partial<ResourceChange>): ResourceChange => ({
    uri: `sowuu://personal/${type}/c${n}`,
    type,
    title: `${type} ${n}`,
    change: "changed",
    time: Date.now() - n * 60_000,
    by: [{ actor: "claude-code", device: "Desk" }],
    ...rest,
  });
  const places = [{ line: 2, removed: [], added: ["stage: open", "- They bring a **dog**"] }];
  const answer: ResourceChanges = {
    changes: [
      change(1, "guest", { files: [{ path: "index.md", change: "changed", places }] }),
      change(2, "guest", { change: "deleted" }),
      change(50, "request", {
        files: [
          {
            path: "index.md",
            change: "changed",
            places: [{ line: 2, removed: [], added: ["until: 2027-01-31", "Breakfast: no nuts"] }],
          },
        ],
      }),
      ...Array.from({ length: 40 }, (_, n) => change(n + 3, "note", {})),
    ],
    collected: [
      {
        origin: {
          extension: "guesthouse",
          source: "mail",
        },
        type: "letter",
        new: 4300,
        changed: 0,
        deleted: 0,
        back: 0,
        titles: ["Letter 9"],
      },
    ],
    same: 0,
    more: 0,
    mark: "desk-90",
    since: "desk-12",
  };
  await pretend(app, "changes", answer);
  const look = (hours: number, mark: string) =>
    page.evaluate(
      (value) => localStorage.setItem("looked", value),
      JSON.stringify({ since: null, seen: { mark, time: Date.now() - hours * HOUR } }),
    );
  await look(30, "desk-12");
  await page.reload();
  const happened = page.getByRole("region", { name: "What has happened" });
  await happened.getByText("1 changed, 1 deleted").waitFor();
  await happened.getByText("They bring a dog").waitFor();
  await happened.getByText("Breakfast: no nuts").waitFor();
  await happened.getByText("Claude Code").first().waitFor();
  await happened.getByText("40 changed").waitFor();
  await happened.getByText("37 more").waitFor();
  await happened.getByText("4,300 new").waitFor();
  expect(await askedFor(app)).toEqual({ since: "desk-12" });
  const period = happened.getByRole("combobox");
  expect(await period.locator("option:checked").textContent()).toContain("Since you last looked");

  // They are here now, so a look a minute later still compares with the same.
  await headline("One thing is waiting for you").click();
  await page.reload();
  await happened.getByText("4,300 new").waitFor();
  expect(await askedFor(app)).toEqual({ since: "desk-12" });
  // After a night it is what they saw this time.
  await page.evaluate((hour) => {
    const { since, seen } = JSON.parse(localStorage.getItem("looked")!) as {
      since: unknown;
      seen: { mark: string; time: number };
    };
    const earlier = { ...seen, time: seen.time - 10 * hour };
    localStorage.setItem("looked", JSON.stringify({ since, seen: earlier }));
  }, HOUR);
  await page.reload();
  await happened.getByText("4,300 new").waitFor();
  await eventually(async () => expect(await askedFor(app)).toEqual({ since: "desk-90" }));

  await period.selectOption({ label: "Past 30 days" });
  await eventually(async () => {
    const { since } = (await askedFor(app)) as { since: string };
    expect(since).toMatch(/^\d{4}-\d\d-\d\d$/);
  });

  // The core does not know this mark any more. The day of the last look is still right.
  await pretend(app, "changes", answer, "forgotten-5");
  await look(30, "forgotten-5");
  await page.reload();
  await happened.getByText("4,300 new").waitFor();
  const day = new Date(Date.now() - 30 * HOUR).toLocaleDateString("sv");
  expect(await askedFor(app)).toEqual({ since: day });
});

test("does not say that nothing waits while an extension starts", async () => {
  const none = { count: 0, items: [] };
  const overview = { open: none, ended: none, starting: true, first: null, days: [], latest: [] };
  await pretend(app, "overview", overview);
  await page.reload();
  await headline("Looking…").waitFor();
});
