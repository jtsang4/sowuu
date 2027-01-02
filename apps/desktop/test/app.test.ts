import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { createClient } from "@sowuu/core/ipc";
import type { ElectronApplication, Locator, Page } from "playwright";
import { afterAll, beforeAll, expect, test, vi } from "vite-plus/test";
import { writeBees } from "./bees.ts";
import { Demo } from "./demo.ts";
import { WORDS_LINK, writeWords } from "./sessions.ts";
import { writeSign } from "./sign.ts";
import { writeWeather } from "./weather.ts";

// The real window over the real background process, server and files.
const demo = new Demo();
const errors: string[] = [];
let app: ElectronApplication;
let page: Page;
const NOTE = "personal/note/design";

const eventually = (check: () => void | Promise<void>) =>
  vi.waitFor(check, { timeout: process.env.CI ? 20_000 : 8000, interval: 100 });
const button = (name: string | RegExp) => page.getByRole("button", { name, exact: true });
const entry = (name: string) => page.getByRole("option", { name });
/** What a field of the open resource shows, such as its project. */
const property = async (name: string) => {
  const field = page.getByRole("main").locator("dl > div").filter({ hasText: name });
  return (await field.locator("dd").textContent())?.trim();
};
const sidebar = (name: string) =>
  page.getByRole("navigation").getByRole("button", { name: new RegExp(`^${name}`) });

beforeAll(async () => {
  ({ app, page } = await demo.open("MacBook"));
  page.setDefaultTimeout(process.env.CI ? 20_000 : 6000);
  page.on("pageerror", (error) => errors.push(`${error.message}\n${error.stack}`));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
});
afterAll(async () => {
  await demo.close();
  expect(errors).toEqual([]);
});

test("sets up this device and writes notes as files", async () => {
  fs.writeFileSync(join(demo.dir, "taken"), "");
  await page.getByLabel("Sowuu folder").fill(join(demo.dir, "taken"));
  await page.getByLabel("Name of this device").fill("MacBook");
  await button("Create").click();
  await page.getByRole("alert").getByText("There is a file").waitFor();
  await page.getByLabel("Sowuu folder").fill(demo.dir);
  await button("Create").click();
  await page.getByRole("alert").getByText("You can bring this folder in afterwards").waitFor();
  await page.getByLabel("Sowuu folder").fill(demo.root("MacBook"));
  await button("Create").click();
  await button(/^Bring in a folder/).click();
  await page
    .getByRole("dialog")
    .getByText(`${demo.root("MacBook")}/personal/note`)
    .waitFor();
  // Whoever follows the first step still needs to read the second one, although the page is not empty any more.
  await page.getByText("Nothing here yet").waitFor();
  demo.write("MacBook", "personal/note/Moved/index.md", "# Moved here\n");
  await demo.cli("MacBook", "scan");
  await page.locator("main").getByText("Moved here").waitFor();
  await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
  await demo.cli("MacBook", "rm", "note/Moved");

  await sidebar("Everything").click();
  await button("New Note").click();
  await page.getByLabel("Title").fill("First note");
  await page.getByLabel("Text").fill("Written in the window");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.locator("main").getByText("Written in the window").waitFor();
  expect(demo.read("MacBook", "personal/note/First note/index.md")).toContain(
    "Written in the window",
  );
});

test("a plain collection creates beside its other pages, and any title will do", async () => {
  demo.write("MacBook", "personal/妈妈/信/index.md", "# A letter\n");
  await demo.cli("MacBook", "scan");
  await sidebar("妈妈").click();
  await button("New in 妈妈").click();
  const form = page.getByRole("dialog");
  await form.getByLabel("Title").fill("信");
  await form.getByRole("button", { name: "Create" }).click();
  await form.getByText("already in use", { exact: false }).waitFor();
  await form.getByLabel("Title").fill("Roof #2: who pays?");
  await form.getByLabel("Text").fill("Tile samples");
  await form.getByRole("button", { name: "Create" }).click();
  await page.locator("main").getByText("Tile samples").waitFor();
  expect(demo.read("MacBook", "personal/妈妈/Roof #2 who pays/index.md")).toBe(
    "# Roof #2: who pays?\n\nTile samples\n",
  );
  expect(demo.read("MacBook", "personal/妈妈/信/index.md")).toContain("A letter");
  expect(await page.getByTitle("Copy address").textContent()).toContain("Roof #2");
  await sidebar("Everything").click();
});

test("a folder's first page can tell agents where to begin", async () => {
  await sidebar("Overview").click();
  demo.write("MacBook", "personal/book/mill/RULES.md", "Keep original names.");
  await demo.cli("MacBook", "scan");
  await button(/^Bring in a folder/).waitFor();
  await button(/^Save this folder…/).click();
  await page.getByRole("dialog").getByRole("textbox").fill("Read RULES.md first.");
  await page.getByRole("dialog").getByRole("button", { name: "Save", exact: true }).click();
  await button(/^Save this folder…/).waitFor({ state: "hidden" });
  await button(/^Bring in a folder/).waitFor({ state: "hidden" });
  expect(demo.read("MacBook", "personal/book/mill/index.md")).toBe("Read RULES.md first.\n");
  await sidebar("Everything").click();
});

test("shows what an agent writes, with images, and can take back a deletion", async () => {
  const image = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"/>';
  demo.write("MacBook", `${NOTE}/files/flow.svg`, image);
  demo.write(
    "MacBook",
    `${NOTE}/index.md`,
    `---\nplace: Hall\nrun:\n  steps: [a1, b2]\n---\n\n# Design\n\nOne line\n\n![Flow](files/flow.svg)\n`,
  );
  await entry("Design").click();
  // A field inside a field is for programs.
  expect(await page.getByRole("main").locator("dl").innerText()).toMatch(/^Place\s+Hall$/);
  await eventually(async () => {
    const width = await page
      .getByAltText("Flow")
      .evaluate((node) => (node as HTMLImageElement).naturalWidth);
    expect(width).toBe(40);
  });
  await button("More").click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await eventually(() => expect(fs.existsSync(join(demo.root("MacBook"), NOTE))).toBe(false));
  await button(/^Undo\b/).click();
  await eventually(() => expect(demo.read("MacBook", `${NOTE}/index.md`)).toContain("One line"));
});

test("search opens what was found, and the page takes the focus", async () => {
  await sidebar("Overview").click();
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("one line");
  await page.getByRole("dialog").getByRole("option", { name: "Design" }).waitFor();
  await page.keyboard.press("Enter");
  const title = page.getByRole("heading", { name: "Design", level: 1 });
  await eventually(async () =>
    expect(await title.evaluate((node) => node === document.activeElement)).toBe(true),
  );
  // The same when it is open already.
  await sidebar("Notes").focus();
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("one line");
  await page.getByRole("dialog").getByRole("option", { name: "Design" }).waitFor();
  await page.keyboard.press("Enter");
  await eventually(async () =>
    expect(await title.evaluate((node) => node === document.activeElement)).toBe(true),
  );
});

test("the palette and the list name the file containing a match", async () => {
  demo.write("MacBook", `${NOTE}/files/booking.eml`, "Subject: Booking CC418");
  await demo.cli("MacBook", "scan");
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("CC418");
  await page
    .getByRole("dialog")
    .getByRole("option", { name: /files\/booking.eml.*CC418/ })
    .waitFor();
  await page.keyboard.press("Escape");
  // While it fades out, it still has an option of the same name.
  await page.getByRole("dialog").waitFor({ state: "detached" });
  const search = page.getByLabel(/^Search in/);
  await search.fill("CC418");
  await entry("files/booking.eml").waitFor();
  // The page itself needs no name of a file.
  await search.fill("line");
  const hit = entry("Design");
  await hit.getByText("One line").waitFor();
  expect(await hit.textContent()).not.toContain("index.md");
  await search.fill("");
});

test("keeps unsaved text, and merges or asks when somebody else was faster", async () => {
  const file = `${NOTE}/index.md`;
  const text = page.getByLabel("Text", { exact: true });
  const edit = async () => {
    await button("More").click();
    await page.getByRole("menuitem", { name: "Edit text" }).click();
    await eventually(async () => expect(await text.inputValue()).toContain("# Design"));
  };
  demo.write("MacBook", file, "# Design\n\nOne line\n\nTwo\n\nThree\n");
  await page.locator("main").getByText("Three").waitFor();
  await edit();
  await eventually(async () =>
    expect(await text.evaluate((node) => node === document.activeElement)).toBe(true),
  );
  await text.fill("# Design\n\nOne line of mine\n\nTwo\n\nThree\n");
  await entry("First note").click();
  await page.locator("main").getByText("Written in the window").waitFor();
  await entry("Design").click();
  expect(await text.inputValue()).toContain("One line of mine");

  demo.write("MacBook", file, "# Design\n\nOne line\n\nTwo\n\nThree of an agent\n");
  await eventually(async () =>
    expect(await demo.cli("MacBook", "history", `sowuu://${NOTE}`)).toMatch(/(.*\n){2}/),
  );
  await button("Save").click();
  await eventually(() =>
    expect(demo.read("MacBook", file)).toBe(
      "# Design\n\nOne line of mine\n\nTwo\n\nThree of an agent\n",
    ),
  );

  await edit();
  await text.fill("# Design\n\nSaved");
  await text.evaluate((node: HTMLTextAreaElement) => {
    const keys = { key: "s", ctrlKey: true, bubbles: true };
    node.dispatchEvent(new KeyboardEvent("keydown", keys));
    node.value += " and typed on";
    node.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await eventually(() => expect(demo.read("MacBook", file)).toMatch(/Saved$/));
  expect(await text.inputValue()).toMatch(/Saved and typed on$/);
  await button("Save").click();
  await text.waitFor({ state: "detached" });
  expect(demo.read("MacBook", file)).toMatch(/Saved and typed on$/);

  await edit();
  await text.fill("# Design\n\nMine again\n");
  demo.write("MacBook", file, "# Design\n\nTheirs\n");
  await eventually(async () =>
    expect(await demo.cli("MacBook", "read", `sowuu://${NOTE}`)).toContain("Theirs"),
  );
  await button("Save").click();
  await page.getByText("Somebody else changed the same lines").waitFor();
  expect(demo.read("MacBook", file)).toContain("Theirs");
  await button("Keep theirs").click();
  await text.waitFor({ state: "detached" });
  expect(demo.read("MacBook", file)).toContain("Theirs");
  expect(await demo.cli("MacBook", "history", `sowuu://${NOTE}`)).toMatch(/(.*\n){4}/);
  demo.write("MacBook", file, "# Design\n\nOne line\n");
});

test("the task board of an extension creates, completes and deletes tasks", async () => {
  // With no tasks yet, Board stays out of the sidebar and ⌘K.
  expect(await sidebar("Board").count()).toBe(0);
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog");
  await palette.getByRole("combobox").fill("Board");
  expect(await palette.getByRole("option", { name: "Board" }).count()).toBe(0);
  await page.keyboard.press("Escape");

  // Once a task exists, Board appears in the sidebar and ⌘K.
  await demo.cli(
    "MacBook",
    "run",
    join(demo.root("MacBook"), "skills/todo/scripts/add.ts"),
    "--title=Seed task",
  );
  await sidebar("Board").waitFor();
  await page.keyboard.press("ControlOrMeta+k");
  await palette.getByRole("combobox").fill("Board");
  await palette.getByRole("option", { name: "Board" }).click();
  await page.getByLabel("Add a task").fill("Ship it");
  await page.keyboard.press("Enter");
  const column = (name: string) => page.getByRole("region", { name });
  await column("Open").getByText("Ship it").waitFor();
  await page.getByRole("checkbox", { name: /Ship it/ }).click();
  await column("Done").getByText("Ship it").waitFor();
  const move = async (presses: number, to: string) => {
    await page.getByRole("button", { name: "More: Ship it" }).focus();
    await page.keyboard.press("Enter");
    for (let i = 0; i < presses; i++) await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await column(to).getByText("Ship it").waitFor();
  };
  await move(1, "In progress");
  await move(0, "Open");
  await page.getByRole("checkbox", { name: /Ship it/ }).click();
  await column("Done").getByText("Ship it").waitFor();
  // The board shows at once where the moves lead, and makes them one after the other.
  await eventually(async () => {
    const list = JSON.parse(await demo.cli("MacBook", "--json", "ls", "todo")) as {
      title: string;
      meta: { status: string };
    }[];
    expect(list.find((t) => t.title === "Ship it")).toMatchObject({ meta: { status: "done" } });
  });

  const tasks = async () =>
    (JSON.parse(await demo.cli("MacBook", "--json", "ls", "todo")) as { title: string }[]).length;
  await page.getByText("Ship it").hover();
  await page.getByRole("button", { name: "More: Ship it" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await column("Done").getByText("Ship it").waitFor({ state: "detached" });
  await page.getByRole("status").getByText("Deleted").waitFor();
  expect(await tasks()).toBe(1);
  await button(/^Undo\b/).click();
  await column("Done").getByText("Ship it").waitFor();
  expect(await tasks()).toBe(2);
});

test("a form offers what a task can belong to by its title", async () => {
  await sidebar("Tasks").click();
  await button("New Task").click();
  const form = page.getByRole("dialog");
  const project = form.getByLabel("Project");
  const offered = () => project.locator("option").allTextContents();
  await eventually(async () => expect(await offered()).toEqual(["", "New Project…"]));
  const write = (id: string, title: string, status = "active") =>
    demo.write(
      "MacBook",
      `personal/project/${id}/index.md`,
      `---\ntitle: ${title}\nstatus: ${status}\n---\n`,
    );
  write("shop", "Shop");
  write("one", "Site");
  write("two", "Site");
  write("attic", "Attic", "archived");
  // Somebody creates them while the form is open.
  await eventually(async () =>
    expect(await offered()).toEqual([
      "",
      "Shop",
      "Site (one)",
      "Site (two)",
      "Attic",
      "New Project…",
    ]),
  );
  expect(await project.locator('optgroup[label="Archived"] option').allTextContents()).toEqual([
    "Attic",
  ]);
  await form.getByLabel("Title").fill("Paint");
  await project.selectOption({ label: "Shop" });
  await form.getByRole("button", { name: "Create" }).click();
  await form.waitFor({ state: "detached" });
  const saved = async () => {
    const tasks = JSON.parse(await demo.cli("MacBook", "--json", "ls", "todo")) as {
      title: string;
      meta: { project?: string };
    }[];
    return tasks.find(({ title }) => title === "Paint")!.meta.project;
  };
  const SHOP = "sowuu://personal/project/shop";
  expect(await saved()).toBe(SHOP);

  const chosen = () =>
    project.evaluate((select: HTMLSelectElement) => select.selectedOptions[0]!.text);
  const edit = async (expected: string, change?: string) => {
    await button("More").click();
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    await eventually(async () => expect(await chosen()).toBe(expected));
    if (change !== undefined) await project.selectOption({ label: change });
    await form.getByRole("button", { name: "Save" }).click();
    await form.waitFor({ state: "detached" });
  };
  write("shop", "Shop", "archived");
  await edit("Shop");
  expect(await saved()).toBe(SHOP);
  // Whatever became of it, only the user takes it away from the task.
  await demo.cli("MacBook", "rm", SHOP);
  // The task names it as it was, not by its address.
  await eventually(async () => expect(await property("Project")).toBe("Shop· Deleted"));
  expect(await page.getByRole("main").getByRole("link", { name: SHOP }).count()).toBe(0);
  await edit("Deleted or not here yet");
  expect(await saved()).toBe(SHOP);
  await edit("Deleted or not here yet", "Site (two)");
  expect(await saved()).toBe("sowuu://personal/project/two");
  await edit("Site (two)", "");
  expect(await saved()).toBeUndefined();
});

test("a task gets a new project from its form, which can be edited and deleted", async () => {
  type Listed = { uri: string; title: string; meta: { project?: string } };
  const list = async (type: string) =>
    JSON.parse(await demo.cli("MacBook", "--json", "ls", type)) as Listed[];
  await sidebar("Tasks").click();
  await button("New Task").click();
  const form = page.getByRole("dialog", { name: "New Task" });
  const project = form.getByLabel("Project");
  const chosen = () =>
    project.evaluate((select: HTMLSelectElement) => select.selectedOptions[0]!.text);
  await form.getByLabel("Title").fill("Plan the trip");
  const another = page.getByRole("dialog", { name: "New Project" });
  // Leaving the new one changes nothing.
  await project.selectOption({ label: "New Project…" });
  await another.getByLabel("Title").fill("Holiday");
  await page.keyboard.press("Escape");
  await another.waitFor({ state: "detached" });
  expect(await chosen()).toBe("");
  await project.selectOption({ label: "New Project…" });
  await another.getByLabel("Title").fill("Holiday");
  await another.getByRole("button", { name: "Create" }).click();
  await another.waitFor({ state: "detached" });
  expect(await chosen()).toBe("Holiday");
  expect(await form.getByLabel("Title").inputValue()).toBe("Plan the trip");
  await form.getByRole("button", { name: "Create" }).click();
  await form.waitFor({ state: "detached" });
  const holiday = (await list("project")).find(({ title }) => title === "Holiday")!;
  const task = (await list("todo")).find(({ title }) => title === "Plan the trip")!;
  expect(task.meta.project).toBe(holiday.uri);

  // The task links to its project, whose page lists the task.
  await page.getByRole("main").getByRole("link", { name: "Holiday" }).click();
  await page.getByRole("heading", { name: "Holiday", level: 1 }).waitFor();
  await page.getByRole("main").getByRole("link", { name: "Plan the trip" }).waitFor();
  await button("Edit").click();
  const editing = page.getByRole("dialog", { name: "Edit" });
  expect(await editing.getByLabel("Title").inputValue()).toBe("Holiday");
  await editing.getByLabel("Title").fill("Summer holiday");
  await editing.getByLabel("Description").fill("Two weeks by the sea");
  await editing.getByRole("button", { name: "Save" }).click();
  await editing.waitFor({ state: "detached" });
  await page.getByRole("heading", { name: "Summer holiday", level: 1 }).waitFor();
  const read = JSON.parse(await demo.cli("MacBook", "--json", "read", holiday.uri)) as {
    title: string;
    body: string;
  };
  expect(read).toMatchObject({ title: "Summer holiday", body: "Two weeks by the sea\n" });

  await button("More").click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await eventually(async () =>
    expect((await list("project")).map(({ uri }) => uri)).not.toContain(holiday.uri),
  );
  await sidebar("Tasks").click();
  await entry("Plan the trip").click();
  await eventually(async () => expect(await property("Project")).toBe("Summer holiday· Deleted"));
  await button(/^Undo\b/).click();
  await page.getByRole("heading", { name: "Summer holiday", level: 1 }).waitFor();
  await page.getByRole("main").getByRole("link", { name: "Plan the trip" }).click();
  await page.getByRole("main").getByRole("link", { name: "Summer holiday" }).waitFor();
  expect(await property("Project")).toBe("Summer holiday");
});

test("menus and dialogs never move the window", async () => {
  // Clicks of Playwright skip macOS, which would take a click on a drag area as a move of the window.
  const region = (locator: Locator) =>
    locator.evaluate((node) => getComputedStyle(node).getPropertyValue("-webkit-app-region"));
  const dialog = page.getByRole("dialog");
  const leave = async () => {
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
  };
  await sidebar("Tasks").click();
  await entry("Paint").click();
  await button("More").click();
  expect(await region(page.getByRole("menu"))).toBe("no-drag");
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  expect(await region(dialog)).toBe("no-drag");
  await leave();
  await button("New Task").click();
  expect(await region(dialog)).toBe("no-drag");
  await leave();
  await page.keyboard.press("ControlOrMeta+k");
  expect(await region(dialog)).toBe("no-drag");
  await leave();
});

test("what is due is clear at a glance, in lists, on the board, and on the page of a task", async () => {
  const day = (offset: number) => {
    const date = new Date();
    date.setDate(date.getDate() + offset);
    const two = (n: number) => String(n).padStart(2, "0");
    return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
  };
  const todo = (script: string, ...args: string[]) =>
    demo.cli(
      "MacBook",
      "run",
      join(demo.root("MacBook"), `skills/todo/scripts/${script}.ts`),
      ...args,
    );
  const late = await todo("add", "--title", "Answer dentist", "--due", day(-1));
  await todo("note", "--task", late, "--text", "Morning or afternoon?");
  await todo("add", "--title", "Flight check-in", "--due", day(0));
  await todo("add", "--title", "Tax form", "--due", day(400));
  await todo("add", "--title", "Roof", "--due", "next spring", "--tags", "屋顶维修");
  const settled = (await todo("add", "--title", "Settled", "--due", day(1))).split("\n")[0]!;
  await todo("done", "--task", settled);
  demo.write(
    "MacBook",
    "personal/todo/permit/index.md",
    `---\nstatus: doing\nassignee: Alex Parker\ndue: "${day(-400)}"\n---\n# Renew permit\n`,
  );
  await demo.cli("MacBook", "scan");

  await sidebar("Board").click();
  const cards = page.getByRole("region", { name: "Open" }).locator("article");
  await cards.getByText("Roof").waitFor();
  const finished = page
    .getByRole("region", { name: "Done" })
    .locator("article")
    .filter({ hasText: "Settled" });
  await finished.waitFor();
  expect(await finished.locator("time").count()).toBe(0);
  const due = await cards.locator("time").allTextContents();
  expect(due.slice(0, 3).map((text) => text.trim())).toEqual([
    "Overdue · Due yesterday",
    "Due today",
    expect.stringMatching(/^Due \w{3} \d+, \d{4}$/),
  ]);

  // In the order of due dates, a time of the last change would look like one more of them.
  await sidebar("Tasks").click();
  const list = page.getByRole("listbox", { name: "Items" });
  const row = (title: string) => list.getByRole("option", { name: title }).textContent();
  await list.getByRole("option", { name: "Roof" }).waitFor();
  const first = await list.getByRole("option").allTextContents();
  // What slipped yesterday can still be caught up on, so it stands above what is long overdue.
  expect(first[0]).toContain("Overdue · Due yesterday");
  expect(first[1]).toMatch(/Renew permit.*Overdue · Due .*Alex Parker/);
  expect(first[2]).toContain("Due today");
  expect(await row("Roof")).toContain("Due next spring");
  expect(await list.getByRole("group").first().getAttribute("aria-label")).toBe("Overdue");
  expect(await list.getByRole("group", { name: "Closed" }).textContent()).not.toMatch(
    /Due|\d:\d\d/,
  );

  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog");
  await palette.getByRole("combobox").fill("permit");
  const match = palette.getByRole("option", { name: /Renew permit/ });
  await match.waitFor();
  expect(await match.textContent()).toMatch(/Overdue · Due .*Alex Parker/);
  await page.keyboard.press("Escape");
  await palette.waitFor({ state: "detached" });

  await list.getByRole("option", { name: "Answer dentist" }).click();
  expect(await property("Due")).toMatch(/Overdue · .*\d{4}/);
  // Beside the notes is the one place to add another.
  const add = page.getByRole("button", { name: "Add note", exact: true });
  expect(await add.count()).toBe(1);
  await button("More").click();
  await page.getByRole("menuitem", { name: "Cancel task" }).waitFor();
  expect(await page.getByRole("menuitem", { name: "Add note" }).count()).toBe(0);
  await page.keyboard.press("Escape");
  await list.getByRole("option", { name: "Flight check-in" }).click();
  await page.getByRole("heading", { name: "Flight check-in", level: 1 }).waitFor();
  expect(await property("Due")).not.toContain("Overdue");
  await add.click();
  const dialog = page.getByRole("dialog", { name: "Add note" });
  await dialog.getByLabel("Note").fill("Seat at the window");
  await dialog.getByRole("button", { name: "Save" }).click();
  await page.locator("main article").getByText("Seat at the window").waitFor();

  // This list is in the order of changes, so what is due says so, and the rest shows when it changed.
  await sidebar("Everything").click();
  await list.getByRole("option", { name: "Settled" }).waitFor();
  expect(await row("Tax form")).toMatch(/Due \w{3} \d+, \d{4}/);
  expect(await row("Settled")).toMatch(/\d:\d\d/);
});

test("speaks another language everywhere at once, and stays where the user is", async () => {
  await button("Settings").click();
  await page.getByRole("tab", { name: "General", exact: true }).click();
  await page.getByRole("tab", { name: "简体中文" }).click();
  await page.getByRole("tab", { name: "通用", selected: true }).waitFor();
  expect(await page.evaluate(() => document.documentElement.lang)).toBe("zh-CN");
  const menu = await app.evaluate(({ Menu }) =>
    Menu.getApplicationMenu()?.items.map(({ label }) => label),
  );
  if (process.platform === "darwin") expect(menu).toEqual(["Sowuu", "编辑", "显示", "窗口"]);
  // A page of an extension has its own texts.
  await sidebar("看板").click();
  await page.getByRole("region", { name: "已完成" }).getByText("Ship it").waitFor();
  const due = page.getByRole("region", { name: "待办" }).locator("time");
  expect((await due.allTextContents()).slice(0, 2).map((text) => text.trim())).toEqual([
    "已逾期 · 截止 昨天",
    "截止 今天",
  ]);
  await sidebar("全部").click();
  const query = "维修 spring";
  await page.getByLabel("在“全部”中搜索").fill(query);
  const match = /标签：屋顶维修.*截止：next spring/;
  await page.getByRole("option", { name: match }).waitFor();
  await page.keyboard.press("ControlOrMeta+k");
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox").fill(query);
  await dialog.getByRole("option", { name: match }).waitFor();
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+,");
  await page.getByRole("tab", { name: "通用", exact: true }).click();
  await page.getByRole("tab", { name: "English" }).click();
  await page.getByRole("tab", { name: "General", selected: true }).waitFor();
});

test("follows the chosen appearance and size, and remembers them", async () => {
  const look = () =>
    app.evaluate(({ BrowserWindow, nativeTheme }) => [
      nativeTheme.themeSource,
      BrowserWindow.getAllWindows()[0]?.webContents.getZoomFactor(),
    ]);
  await page.getByRole("tab", { name: "Dark" }).click();
  await page.getByRole("tab", { name: "125%" }).click();
  await eventually(async () => expect(await look()).toEqual(["dark", 1.25]));
  const file = join(demo.dir, "MacBook/app/preferences.json");
  const stored = JSON.parse(fs.readFileSync(file, "utf8")) as object;
  expect(stored).toEqual({ language: "en", appearance: "dark", scale: 1.25 });
  await page.getByRole("tab", { name: "Light" }).click();
  await page.getByRole("tab", { name: "100%" }).click();
  await eventually(async () => expect(await look()).toEqual(["light", 1]));

  // The next start knows it before the first page, and also in what the browser itself says.
  const next = join(demo.dir, "Studio/app");
  fs.mkdirSync(next, { recursive: true });
  fs.writeFileSync(
    join(next, "preferences.json"),
    '{"language":"zh-CN","appearance":"dark","scale":"damaged"}',
  );
  const studio = await demo.open("Studio", { dark: null });
  await studio.page.getByRole("button", { name: "创建" }).waitFor();
  const isDark = () =>
    studio.page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches);
  expect(await isDark()).toBe(true);
  await studio.page.evaluate(() => window.sowuu.prefer({ appearance: "light" }));
  await eventually(async () => expect(await isDark()).toBe(false));
  const reason = await studio.page
    .getByLabel("本机名称")
    .evaluate((input: HTMLInputElement) => ((input.value = ""), input.validationMessage));
  // On Linux, Chromium only asks the system for this.
  if (process.platform !== "linux") expect(reason).toMatch(/填写/);
  await studio.page.getByRole("button", { name: "English" }).click();
  await studio.page.getByRole("button", { name: "Create" }).waitFor();
  await studio.close();
});

test("says whether there is a newer version, and where", async () => {
  const release = (version: string) =>
    app.evaluate(({ net }, tag_name) => {
      const html_url = `https://example.com/${tag_name}`;
      net.fetch = () => Promise.resolve(Response.json(tag_name ? { tag_name, html_url } : {}));
    }, version);
  await app.evaluate(({ shell }) => {
    shell.openExternal = async (url) => void Object.assign(globalThis, { opened: url });
  });
  const { version } = JSON.parse(await demo.cli("MacBook", "--json", "status")) as {
    version: string;
  };
  await release("");
  await button(/^Check for updates/).click();
  await page.getByText("The page with the versions cannot be reached").waitFor();
  await release(`v${version}`);
  await button(/^Check for updates/).click();
  await page.getByText("This is the newest version").waitFor();
  await release("v99.0.0");
  await button(/^Check for updates/).click();
  await page.getByText("Version 99.0.0 is available").waitFor();
  await button(/^Download/).click();
  const opened = () => app.evaluate(() => (globalThis as { opened?: string }).opened);
  await eventually(async () => expect(await opened()).toBe("https://example.com/v99.0.0"));
});

test("gives this device another name", async () => {
  await page.getByRole("tab", { name: "This device" }).click();
  const name = page.getByLabel("Name of this device");
  const known = async () =>
    (JSON.parse(await demo.cli("MacBook", "--json", "status")) as { device: { name: string } })
      .device.name;
  await name.fill("Studio");
  await name.press("Enter");
  await eventually(async () => expect(await known()).toBe("Studio"));
  // An empty one is not accepted, and the present one comes back.
  await name.fill(" ");
  await name.press("Enter");
  await eventually(async () => expect(await name.inputValue()).toBe("Studio"));
  await name.fill("MacBook");
  await name.press("Enter");
  await eventually(async () => expect(await known()).toBe("MacBook"));
});

// It registers a real service of this user, so only a computer that is thrown away afterwards may do it.
// scripts/test-systemd.sh does the same for Linux.
test.runIf(process.env.CI && process.env.SOWUU_APP && process.platform !== "linux")(
  "starts with the system when the user wants it",
  { timeout: 120_000 },
  async () => {
    await page.getByRole("tab", { name: "General" }).click();
    const start = page.getByRole("switch", { name: "Start when I log in" });
    const isInstalled = async () =>
      (
        JSON.parse(await demo.cli("MacBook", "--json", "service", "status")) as {
          installed: boolean;
        }
      ).installed;
    // Not through the command line, because that would start a process if there is none.
    const pid = () => page.evaluate(async () => (await window.sowuu.call("status")).pid);
    const before = await pid();
    for (const on of [true, false]) {
      await start.click();
      await vi.waitFor(async () => expect(await isInstalled()).toBe(on), 40_000);
      await start.and(page.locator(`[aria-checked=${on}]`)).waitFor();
      // The window goes on with the process that the system started, and later with one of its own.
      await sidebar("Everything").waitFor();
      await vi.waitFor(async () => expect(await pid()).toBeGreaterThan(0), 40_000);
    }
    expect(await pid()).not.toBe(before);
  },
);

test("pages that load while the background process stops come back without an error", async () => {
  await app.evaluate(({ ipcMain }) => {
    type Handler = (event: unknown, method: string, params: unknown) => Promise<unknown>;
    const { _invokeHandlers: handlers } = ipcMain as unknown as {
      _invokeHandlers: Map<string, Handler>;
    };
    const original = handlers.get("call") as Handler;
    handlers.set("call", async (event, method, params) => {
      if (method !== "extensionUi" && method !== "storage") return original(event, method, params);
      Object.assign(globalThis, { refused: true });
      return { error: "Sowuu is not running" };
    });
    Object.assign(globalThis, { answerAgain: () => handlers.set("call", original) });
  });
  await page.reload();
  const refused = () => app.evaluate(() => (globalThis as { refused?: boolean }).refused);
  await eventually(async () => expect(await refused()).toBe(true));
  await sidebar("Everything").waitFor();
  expect(await page.getByText("Sowuu is not running").count()).toBe(0);
  expect(await sidebar("Board").count()).toBe(0);
  // Nobody waits for this answer. The page is loaded anew as soon as the process is back.
  await sidebar("Settings").click();
  await page.getByRole("tab", { name: "This device" }).click();
  await page.getByText("Sowuu folder").waitFor();
  await app.evaluate(() => (globalThis as unknown as { answerAgain(): void }).answerAgain());
  await demo.cli("MacBook", "daemon", "stop");
  // The app starts the process again, which takes a while on a busy computer.
  await sidebar("Board").waitFor({ timeout: 60_000 });
  expect(errors).toEqual([]);
}, 120_000);

test("shows where a file is that had to be moved aside", async () => {
  await app.evaluate(({ shell }) => {
    shell.showItemInFolder = (path) => void Object.assign(globalThis, { shown: path });
  });
  demo.write("MacBook", "personal/note/LIST.md", "My own list\n");
  demo.write("MacBook", `${NOTE}/index.md`, "# Design\n\nOne line\n");
  await page.getByRole("button", { name: "Only on this device" }).click();
  await button(/^Show\b/).click();
  const shown = () => app.evaluate(() => (globalThis as { shown?: string }).shown);
  await eventually(async () => {
    expect(await shown()).toMatch(/saved-edits[\\/]personal[\\/]note$/);
  });
});

test("lets the agents here know a page, and shows what changes in it until it was seen", async () => {
  const claude = join(demo.sessions("MacBook"), "../CLAUDE.md");
  const known = () => fs.readFileSync(claude, "utf8");
  fs.mkdirSync(join(claude, ".."), { recursive: true });
  fs.writeFileSync(claude, "Use tabs.\n");
  await demo.cli("MacBook", "agents", "add");
  await sidebar("Settings").click();
  await page.getByRole("tab", { name: "This device" }).click();
  await page.getByText(/Sowuu instructions only/).waitFor();
  const hereSwitch = page.getByRole("switch", { name: "On this device" });
  /** A click before the window shows the last one would ask for the same again. */
  const isOn = (on: boolean) =>
    eventually(async () => expect(await hereSwitch.getAttribute("aria-checked")).toBe(String(on)));
  await hereSwitch.click();
  await eventually(() => expect(known()).toBe("Use tabs.\n"));
  await isOn(false);
  // Switching off without a page keeps the switch visible so it can be undone immediately.
  await hereSwitch.click();
  await eventually(() => expect(known()).toContain("# Sowuu context"));
  await isOn(true);
  await hereSwitch.click();
  await eventually(() => expect(known()).toBe("Use tabs.\n"));
  await page.getByRole("button", { name: /^Choose a page…/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText(/claude[\\/]CLAUDE.md/).waitFor();
  await dialog.getByLabel("Text").fill("# About me\n\nI keep bees.\n");
  await dialog.getByText("Preview the instructions").click();
  await dialog.locator("pre").getByText("I keep bees.").waitFor();
  expect(known()).toBe("Use tabs.\n");
  await dialog.getByRole("button", { name: "Use this page" }).click();
  await dialog.waitFor({ state: "detached" });
  await page.getByText("Ready for the next conversation").waitFor();
  expect(known()).toMatch(/^Use tabs\.\n[^]*I keep bees\./);

  demo.write("MacBook", "personal/note/me/index.md", "# About me\n\nI keep goats.\n");
  await sidebar("Overview").click();
  await page.getByText("“About me” changed").waitFor();
  await page.getByText("I keep goats.").waitFor();
  expect(known()).toContain("I keep goats.");
  await button(/^Undo\b/).click();
  await page.getByText("“About me” changed").waitFor({ state: "detached" });
  await eventually(() => expect(known()).toContain("I keep bees."));
  const list = Array.from({ length: 300 }, (_, i) => `- 第 ${i + 1} 条：请用中文回复。`).join("\n");
  demo.write("MacBook", "personal/note/me/index.md", `# About me\n\nI keep sheep.\n${list}\n`);
  await page.getByText("第 300 条：请用中文回复。").waitFor();
  await button(/^Dismiss\b/).click();
  await page.getByText("“About me” changed").waitFor({ state: "detached" });
  expect(known()).toContain("I keep sheep.");

  await sidebar("Settings").click();
  await page.getByRole("tab", { name: "This device" }).click();
  await page.getByRole("switch", { name: "On this device" }).click();
  await eventually(() => expect(known()).toBe("Use tabs.\n"));
});

test("connects to a server, adds a device and settles a conflict", async () => {
  const { url, token } = await demo.startServer();
  await page.getByRole("button", { name: "Only on this device" }).click();
  await page.getByLabel("Server address").fill("http://127.0.0.1:9");
  await page.getByLabel("Access token").fill(token);
  await button("Connect").click();
  await page.getByRole("alert").getByText("No server answers").waitFor();
  await page.getByLabel("Server address").fill(url);
  await button("Connect").click();
  await page.getByText("Your recovery code").waitFor();
  await page.getByRole("dialog").getByText(`Server address: ${url}`).waitFor();
  await page
    .getByRole("dialog")
    .getByText(/Recovery code: [A-Z0-9-]{39}/)
    .waitFor();
  await page.mouse.click(5, 300);
  await page.keyboard.press("Escape");
  await button("I have saved it").click();
  await button("Add a device").click();
  const invite = await page.getByText(/^sowuu-invite-/).textContent();
  await demo.cli("devbox", "join", invite!, "--root", demo.root("devbox"), "--name", "Dev Box");
  await page.keyboard.press("Escape");
  await page.getByText("Dev Box").waitFor();
  await button("Remove Dev Box").click();
  await page
    .getByRole("dialog")
    .getByText(/recovery code/i)
    .waitFor();
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  await eventually(() => expect(demo.read("devbox", `${NOTE}/index.md`)).toContain("One line"));

  await demo.cli("devbox", "daemon", "stop");
  demo.write("MacBook", `${NOTE}/index.md`, "# Design\n\nLine from the laptop\n");
  await demo.cli("MacBook", "sync");
  demo.write("devbox", `${NOTE}/index.md`, "# Design\n\nLine from the devbox\n");
  await demo.cli("devbox", "sync");
  await sidebar("Overview").click();
  await page.getByRole("heading", { level: 1, name: "One thing is waiting for you" }).waitFor();
  await button(/^Compare\b/).click();
  await page.getByText("Dev Box changed this at the same time").waitFor();
  await button("Use the version from Dev Box").click();
  await eventually(() => {
    for (const device of ["MacBook", "devbox"]) {
      expect(demo.read(device, `${NOTE}/index.md`)).toContain("Line from the devbox");
      expect(fs.existsSync(join(demo.root(device), NOTE, "conflicts"))).toBe(false);
    }
  });

  // Point 8: without a page, another device that is on stays visible together with both switches.
  fs.mkdirSync(join(demo.dir, "devbox", "codex"), { recursive: true });
  await demo.cli("devbox", "agents", "add", "--no-page");
  await sidebar("Settings").click();
  await page.getByRole("tab", { name: "This device" }).click();
  await page.getByText(/Codex · Instructions added/).waitFor();
  await page.getByRole("switch", { name: "On this device" }).waitFor();
  await page.getByRole("switch", { name: "On all my devices" }).waitFor();
  await demo.cli("devbox", "agents", "rm", "--all");
});

test("says where the person is, so that other devices read times as they do", async () => {
  const zone = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const zoneAt = async (device: string) =>
    (JSON.parse(await demo.cli(device, "--json", "status")) as { zone: string | null }).zone;
  const heading = page.getByRole("heading", { level: 2 }).first();
  await heading.click();
  await eventually(async () => expect(await zoneAt("devbox")).toBe(zone));

  // Another computer is used while this window stays open. Only using it again takes the next turn.
  const away = zone === "UTC" ? "Asia/Shanghai" : "UTC";
  await createClient(demo.home("devbox")).here({ zone: away });
  await eventually(async () => expect(await zoneAt("MacBook")).toBe(away));
  await eventually(async () => {
    // The window hears of it a moment after the background process, and a click before that says nothing new.
    await heading.click();
    expect(await zoneAt("devbox")).toBe(zone);
  });
});

test("one click pauses automatic runs and shows when the other device has stopped", async () => {
  await sidebar("Overview").click();
  await page.getByRole("heading", { level: 1 }).waitFor();
  // Nothing runs by itself yet, even with built-in extensions enabled.
  await button("Pause automatic runs").waitFor({ state: "detached" });
  const added = await demo.cli("devbox", "--json", "sub", "add", "agent-sessions/codex");
  const { id } = JSON.parse(added) as { id: string };
  await button("Pause automatic runs").waitFor();
  await demo.cli("devbox", "daemon", "stop");
  await button("Pause automatic runs").click();
  await page.getByText(/Paused from MacBook at/).waitFor();
  await page.getByText(/No confirmation yet from Dev Box/).waitFor();
  await demo.cli("devbox", "sync");
  await page.getByText("All known devices have confirmed.").waitFor();
  await sidebar("Everything").click();
  await button("Automatic runs paused").click();
  await button("Resume").click();
  await button("Pause automatic runs").waitFor();
  await sidebar("Overview").click();
  await eventually(async () => {
    expect(JSON.parse(await demo.cli("devbox", "--json", "status"))).toMatchObject({
      automaticPause: null,
    });
  });
  await demo.cli("devbox", "sub", "rm", id);
  await button("Pause automatic runs").waitFor({ state: "detached" });
});

test("an extension and a source are set up in the settings, here and on the other device", async () => {
  const { source } = writeWeather(demo.dir);
  const dialog = page.getByRole("dialog");
  const tab = (name: string) => page.getByRole("tab", { name, exact: true }).click();
  /** The title of an extension ends with its version. */
  const row = (name: string) =>
    page
      .locator("div.min-h-14")
      .filter({ has: page.getByText(new RegExp(`^\\s*${name}( 1\\.0\\.0)?\\s*$`)) });
  const save = async () => {
    await dialog.getByRole("button", { name: "Save" }).click();
    await dialog.waitFor({ state: "detached" });
  };
  /** What the collector wrote, once it has arrived there. */
  const report = async (device: string, city: string, content: string) =>
    eventually(() =>
      expect(demo.read(device, `personal/weather/${city}/index.md`)).toContain(content),
    );

  // What only the user can enter is asked for right after the installation.
  await sidebar("Settings").click();
  await tab("General");
  await page.getByPlaceholder("@me/sowuu-crm").fill(source);
  await button("Continue").click();
  await dialog.getByRole("button", { name: "Install" }).click();
  await dialog.getByRole("heading", { name: "Settings for Weather" }).waitFor();
  await dialog.getByLabel("Name of the station").fill("Roof");
  await dialog.getByLabel("Unit").selectOption("kelvin");
  await dialog.getByLabel("token").fill("s3cret");
  await dialog.getByText("Only on this device").waitFor();
  await save();

  // Before Weather has any content, Forecast stays out of the sidebar and Settings.
  expect(await sidebar("Forecast").count()).toBe(0);
  expect(await row("Weather").getByRole("button", { name: "Open Forecast" }).count()).toBe(0);

  const more = async (target: ReturnType<typeof row>, label: string) => {
    await target.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: label, exact: true }).click();
  };

  // Parameters are asked for although none is required, and can be changed later.
  await tab("Automatic");
  await row("Reports").getByRole("button", { name: "Add" }).click();
  expect(await dialog.getByLabel("City").inputValue()).toBe("oslo");
  await dialog.getByRole("button", { name: "Add" }).click();
  await dialog.waitFor({ state: "detached" });
  await report("devbox", "oslo", "Roof kelvin s3cret short=false");

  // Once Weather has content, Forecast appears and reflects extension settings.
  await tab("General");
  await row("Weather").getByRole("button", { name: "Open Forecast" }).click();
  await page.getByText("Roof in kelvin").waitFor();
  await sidebar("Settings").click();
  await tab("General");
  await row("Weather").getByRole("button", { name: "Settings" }).click();
  expect(await dialog.getByLabel("Name of the station").inputValue()).toBe("Roof");
  // Which credentials there are arrives after the dialog has opened.
  await eventually(async () =>
    expect(await dialog.getByLabel("token").getAttribute("placeholder")).toContain("Saved"),
  );
  await dialog.getByLabel("Unit").selectOption("celsius");
  await save();
  await row("Weather").getByRole("button", { name: "Open Forecast" }).click();
  await page.getByText("Roof in celsius").waitFor();

  await sidebar("Settings").click();
  await tab("Automatic");
  await more(row("Reports · oslo"), "Remove");
  await dialog.getByLabel("Also delete what it brought in").check();
  await dialog.getByText(/^\s*1 item, /).waitFor();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await dialog.waitFor({ state: "detached" });
  await more(row("Reports · oslo"), "Settings…");
  await dialog.getByLabel("City").fill("lima");
  await dialog.getByRole("switch", { name: "Short reports" }).click();
  await save();
  await row("Reports · lima").waitFor();
  await report("devbox", "lima", "Roof celsius s3cret short=true built-in");

  // What is right on one device only is asked for each of them by its name, and shown with it.
  await more(row("Reports · lima"), "Settings…");
  await dialog.getByRole("checkbox", { name: "Dev Box" }).check();
  await save();
  // The form asks for the devices that the list names when it opens.
  await row("Reports · lima").getByText("Dev Box").waitFor();
  await more(row("Reports · lima"), "Settings…");
  expect(await dialog.getByLabel("Antenna · MacBook").inputValue()).toBe("built-in");
  await dialog.getByLabel("Antenna · Dev Box").fill("/dev/radio");
  await save();
  await row("Reports · lima").getByText("Dev Box · /dev/radio").waitFor();
  await eventually(async () =>
    expect(JSON.parse(await demo.cli("devbox", "--json", "sub", "ls"))).toContainEqual(
      expect.objectContaining({
        source: "reports",
        collectors: expect.arrayContaining([
          expect.objectContaining({ here: true, params: { antenna: "/dev/radio" } }),
          expect.objectContaining({ here: false, params: { antenna: "built-in" } }),
        ]) as unknown,
      }),
    ),
  );
  const [reports] = (
    JSON.parse(await demo.cli("devbox", "--json", "sub", "ls")) as { id: string; source: string }[]
  ).filter(({ source }) => source === "reports");
  await demo.cli("devbox", "sub", "set", reports!.id, "antenna=mast", "--for", "MacBook");
  await row("Reports · lima").getByText("MacBook · mast").waitFor();

  // The other device has the shared settings, also the switch that nobody touched, but not the one of this device.
  const there = async () =>
    JSON.parse(await demo.cli("devbox", "--json", "ext", "set", "weather")) as object;
  await eventually(async () => expect(await there()).toEqual({ unit: "celsius", alerts: false }));
  await demo.cli("devbox", "ext", "set", "weather", "unit=kelvin", "station=Cellar");
  await sidebar("Forecast").click();
  await page.getByText("Roof in kelvin").waitFor();
});

test("sessions of two devices, each from its own directory, say which device they are from", async () => {
  const session = (device: string, prompt: string) => {
    const dir = join(demo.dir, device, "elsewhere");
    fs.mkdirSync(join(dir, "project"), { recursive: true });
    const said = {
      type: "user",
      timestamp: new Date(Date.now() - 3_600_000).toISOString(),
      cwd: "/work/shop",
      message: { content: prompt },
    };
    const file = join(dir, "project", `${randomUUID()}.jsonl`);
    fs.writeFileSync(file, `${JSON.stringify(said)}\n`);
    // One that is still going on is looked at later.
    fs.utimesSync(file, new Date(), new Date(Date.now() - 3_600_000));
    return dir;
  };
  const here = session("MacBook", "Asked on the laptop");
  const there = session("devbox", "Asked on the server");
  const dialog = page.getByRole("dialog");
  const source = page
    .locator("div.min-h-14")
    .filter({ has: page.getByText(/^\s*Claude Code\s*$/) });
  const openSources = async () => {
    await sidebar("Settings").click();
    await page.getByRole("tab", { name: "Automatic", exact: true }).click();
  };
  const removeSource = async () => {
    await source.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Remove", exact: true }).click();
  };
  const add = async (second: string) => {
    await openSources();
    await page
      .locator("div.min-h-14")
      .filter({ has: page.getByText(/^\s*Conversations\s*$/) })
      .getByRole("button", { name: "Choose…" })
      .click();
    await dialog
      .locator("div.min-h-14")
      .filter({ has: page.getByText(/^\s*Claude Code\s*$/) })
      .getByRole("button", { name: "Add" })
      .click();
    await dialog.getByLabel("Directory · MacBook").fill(here);
    await dialog.getByLabel(`Directory · ${second}`).fill(there);
    await dialog.getByRole("button", { name: "Add" }).click();
    await dialog.waitFor({ state: "detached" });
    await source.getByText(`${second} · ${there}`).waitFor();
  };
  await add("Dev Box");

  await sidebar("Everything").click();
  await entry("Asked on the laptop").getByText("shop · MacBook").waitFor();
  await entry("Asked on the server").getByText("shop · Dev Box").waitFor();
  // The name can change, and the address cannot.
  await demo.cli("devbox", "config", "--name", "Attic");
  await entry("Asked on the server").getByText("shop · Attic").waitFor();
  await entry("Asked on the server").click();
  await page.locator("main dl").getByText("Attic", { exact: true }).waitFor();

  // One that is deleted stays away until it is wanted.
  await button("More").click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await entry("Asked on the server").waitFor({ state: "detached" });
  await sidebar("Deleted").click();
  const deleted = page.locator("div.min-h-14").filter({ hasText: "Asked on the server" });
  await deleted.getByRole("button", { name: "Restore" }).click();
  await deleted.waitFor({ state: "detached" });
  await sidebar("Everything").click();
  await entry("Asked on the server").waitFor();

  // What the source brought in stays without it, and can be deleted later.
  await openSources();
  await removeSource();
  await dialog.getByLabel("Also delete what it brought in").waitFor();
  await dialog.getByRole("button", { name: "Remove", exact: true }).click();
  await dialog.waitFor({ state: "detached" });
  await sidebar("Conversations").click();
  await entry("Asked on the laptop").waitFor();
  await button("Actions for Conversations").click();
  await page.getByRole("menuitem", { name: "Delete collected content" }).click();
  await dialog.getByText(/^\s*2 items, /).waitFor();
  expect(await dialog.textContent()).not.toContain("still collected");
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await dialog.waitFor({ state: "detached" });
  await page.getByText("Nothing here").waitFor();
  const stored = (device: string) => {
    const dir = join(demo.root(device), "personal/agent-session");
    return fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, encoding: "utf8" }) : [];
  };
  await eventually(() => expect(stored("devbox")).toEqual([]));

  // The same source brings it back, and can take it along when it goes.
  await add("Attic");
  // The list shows at first what it had before. Only what has arrived here can go with the source.
  await eventually(() =>
    expect(stored("MacBook").filter((file) => file.endsWith("index.md"))).toHaveLength(2),
  );
  await sidebar("Everything").click();
  await entry("Asked on the laptop").waitFor();
  await entry("Asked on the server").waitFor();
  await openSources();
  await removeSource();
  await dialog.getByLabel("Also delete what it brought in").check();
  await dialog.getByRole("button", { name: "Remove and delete" }).click();
  await dialog.waitFor({ state: "detached" });
  await sidebar("Everything").click();
  await entry("Asked on the laptop").waitFor({ state: "detached" });
  await eventually(() => expect(stored("devbox")).toEqual([]));

  await sidebar("Settings").click();
  await page.getByRole("tab", { name: "This device", exact: true }).click();
  await page.getByText("Search and records").waitFor();
  await page.getByText(/^http:/).waitFor();
});

test("a source waits for changed words, which are approved where they are shown", async () => {
  const cli = (...args: string[]) => demo.cli("devbox", ...args);
  const sign = writeSign(demo.dir);
  await cli("ext", "add", sign.source, "--yes");
  sign.says("Feed the hens.\n\nOne.\nTwo.\nThree.\nFour.\nFive.\nClose the gate. Then rest.");
  await cli("sub", "add", "sign/words");
  const main = page.getByRole("main");
  const dialog = page.getByRole("dialog");
  const mark = dialog.locator("pre span span[class*=accent]");
  const marked = () => mark.allTextContents();
  const approved = async () =>
    (
      JSON.parse(await cli("--json", "sub", "ls")) as {
        source: string;
        params: { words?: string };
      }[]
    ).find(({ source }) => source === "words")?.params.words;
  // Without approved words, there is nothing to compare.
  await cli("sub", "run").catch(() => {});
  await sidebar("Overview").click();
  await main.getByText("On Attic: The sign says something else").waitFor();
  await button(/^Approve…/).click();
  await dialog.getByText("Words on the sign").waitFor();
  await dialog.getByText("Feed the hens.").waitFor();
  expect(await marked()).toEqual([]);
  // What is approved is what was shown, and not what the sign says by then.
  sign.says("Feed the hens.\n\nOne.\nTwo.\nThree.\nFour.\nFive.\nClose the gate. Sell the hens.");
  await cli("sub", "run").catch(() => {});
  await dialog.getByRole("button", { name: "Approve", exact: true }).click();
  await dialog.waitFor({ state: "detached" });
  await eventually(async () => expect(await approved()).toMatch(/Then rest\.$/));

  // One sentence of a paragraph, without what is far from it.
  await cli("sub", "run").catch(() => {});
  await sidebar("Settings").click();
  await page.getByRole("tab", { name: "Automatic", exact: true }).click();
  await main.getByText(/The sign says something else/).waitFor();
  await button(/^Approve…/).click();
  await eventually(async () => expect(await marked()).toEqual(["Then rest.", "Sell the hens."]));
  expect(await dialog.textContent()).not.toContain("Feed the hens.");
  await dialog.getByRole("button", { name: "Show all of it" }).click();
  expect(await dialog.textContent()).toContain("Feed the hens.");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await dialog.waitFor({ state: "detached" });
  expect(await approved()).toMatch(/Then rest\.$/);
  await button(/^Approve…/).click();
  await dialog.getByRole("button", { name: "Approve", exact: true }).click();
  await dialog.waitFor({ state: "detached" });
  await eventually(async () => expect(await approved()).toMatch(/Sell the hens\.$/));
  await button(/^Approve…/).waitFor({ state: "detached" });
  await main.getByText(/Does every hour what the sign says: Feed the hens\./).waitFor();
});

test("a page shows what the person wrote about it, and a link finds their words", async () => {
  const uri = "sowuu://personal/note/ferry";
  demo.write("MacBook", "personal/note/ferry/index.md", "# Ferry\n\nTimes of the ferry\n");
  writeWords(demo.sessions("MacBook"), uri);
  const main = page.locator("main:visible");
  const theirs = main.locator("section").filter({ hasText: "What you wrote about this" });
  await sidebar("Everything").click();
  await entry("Ferry").click();
  await main.getByText("Times of the ferry").waitFor();
  expect(await theirs.count()).toBe(0);

  const added = await demo.cli("MacBook", "--json", "sub", "add", "agent-sessions/claude-code");
  const { id } = JSON.parse(added) as { id: string };
  // The latest three, each by where it names the page, plus what a program can have written.
  const words = (section: Locator) => section.locator("li a > span:nth-child(2)");
  const unknown = main.locator("section").filter({ hasText: "by you or by a program" });
  await eventually(async () => {
    expect(await words(theirs).allTextContents()).toEqual([
      `Read ${uri} and list the open questions.`,
      `Draw the flow for ${uri} as a picture.`,
      `Shorten ${uri}. Somebody who never saw the code should understand it.`,
    ]);
    expect(await words(unknown).allTextContents()).toEqual([
      `Check whether ${uri} still fits the code.`,
    ]);
  });
  // Nothing stands there twice, once both lists know the same sessions.
  await main.getByText("Referred to by").waitFor({ state: "detached" });
  await theirs.getByRole("button", { name: "Show all of it" }).click();
  await theirs.getByText("No clocks, please.").waitFor();
  await theirs.getByText("Leave out everything about accounts.").waitFor();

  await page.keyboard.press("ControlOrMeta+k");
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox").fill(`${WORDS_LINK}/?utm_source=mail`);
  const choice = dialog.getByRole("option");
  await choice.getByText("You wrote").waitFor();
  // The title is the message with the link, so the row shows what followed.
  await choice.getByText("Leave out everything about accounts.").waitFor();
  expect(await dialog.getByRole("option").count()).toBe(1);
  await dialog.getByRole("combobox").fill(uri);
  await eventually(async () => expect(await dialog.getByRole("option").count()).toBe(6));
  expect(await dialog.getByRole("option").first().textContent()).toContain("Ferry");
  expect(await dialog.getByRole("option").getByText("You or a program").count()).toBe(1);
  await dialog.getByRole("combobox").fill(WORDS_LINK);
  await eventually(async () => expect(await dialog.getByRole("option").count()).toBe(1));
  await page.keyboard.press("Enter");
  await main.getByText("Only what you typed is left").waitFor();
  expect(await property("Partial")).toBe("Yes");
  expect(await main.getByText("said.jsonl").count()).toBe(0);

  await demo.cli("MacBook", "sub", "rm", id);
  await demo.cli("MacBook", "clear", "personal/agent-session", "--yes");
});

test("says what is gone at its source, and that content can be old when its source fails", async () => {
  const cli = (...args: string[]) => demo.cli("MacBook", ...args);
  const bees = writeBees(demo.dir);
  await cli("ext", "add", bees.source, "--yes");
  const { id: calendar } = JSON.parse(await cli("--json", "sub", "add", "bees/calendar"));
  demo.write("MacBook", "personal/note/apiary/index.md", "# Apiary\n");
  demo.write("MacBook", "personal/note/orchard/index.md", "# Orchard\n");
  await cli("scan");
  const about = `about=${join(demo.root("MacBook"), "personal/note/apiary")}`;
  const { id: scale } = JSON.parse(await cli("--json", "sub", "add", "bees/scale", about));
  await cli("sub", "run");
  const main = page.getByRole("main");

  await sidebar("Visit").click();
  await entry(bees.cancelled).click();
  await main.getByRole("heading", { name: bees.cancelled }).waitFor();
  expect(await page.getByText("Gone at its source").count()).toBe(0);
  bees.replace();
  await cli("sub", "run", calendar);
  await entry(bees.cancelled).getByText("Gone at its source").waitFor();
  await main.getByText("Gone at its source").waitFor();
  // Once, and not also as a field of its own.
  expect(await main.textContent()).not.toContain("at its sourceGone");
  await entry(bees.replaced).waitFor();
  expect(await entry(bees.replaced).textContent()).not.toContain("Gone");

  await sidebar("Hive").click();
  await entry("Meadow hive").click();
  await main.getByText("41.2 kg").waitFor();
  await main.getByText(/^From Hive scale · Apiary · Checked /).waitFor();
  expect(await main.getByText("May be old").count()).toBe(0);
  bees.weight(null);
  await expect(cli("sub", "run", scale)).rejects.toThrow("Not everything could be pulled");
  await main
    .getByText(
      /^From Hive scale · Apiary · May be old · The scale did not answer · Last up to date: /,
    )
    .waitFor();

  // One failure alarms nobody, and a second one does.
  const attention = main.getByText(/^The scale did not answer · Last up to date: /);
  await sidebar("Overview").click();
  await main
    .getByText(/^Hive scale · Apiary · May be old · The scale did not answer · Last up to date: /)
    .waitFor();
  expect(await attention.count()).toBe(0);
  await expect(cli("sub", "run", scale)).rejects.toThrow("Not everything could be pulled");
  await attention.waitFor();
  await main.getByText("Hive scale · Apiary", { exact: true }).waitFor();
  expect(await main.getByText("May be old").count()).toBe(0);

  bees.weight("42 kg");
  await sidebar("Hive").click();
  await entry("Meadow hive").click();
  const choose = async (name: string) => {
    await main.getByRole("button", { name: "Change this source" }).click();
    await page.getByRole("menuitem", { name }).click();
  };
  await choose("Check now");
  await main.getByText("42 kg").waitFor();
  const paused = main.getByText(/^From Hive scale · Apiary · The source is paused · Last up to /);
  await choose("Pause this source on all devices");
  await paused.waitFor();
  expect(await main.textContent()).not.toContain("May be old");
  await page.getByText("Paused Hive scale · Apiary. What it brought in stays.").waitFor();
  await button(/^Undo\b/)
    .last()
    .click();
  await main.getByText(/Apiary · Checked /).waitFor();
  await choose("Pause this source on all devices");
  await paused.waitFor();
  // With one command, because the offer stays only for some seconds.
  await cli("sub", "set", scale, "--every", "7200");
  await button(/^Undo\b/)
    .last()
    .click();
  await page.getByText("The source changed. Check its settings before resuming.").waitFor();
  await paused.waitFor();
  await main.getByRole("button", { name: "Resume this source" }).click();
  await main.getByText(/Apiary · Checked /).waitFor();

  await choose("Change what it collects…");
  await page.getByRole("dialog").getByLabel("Notes").selectOption({ label: "Orchard" });
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await main.getByText(/^From Hive scale · Orchard · Checked /).waitFor();
  await cli("config", "--mode", "receive");
  await choose("Change what it collects…");
  await page
    .getByRole("dialog")
    .getByText(/Changes stay here until you turn on sending/)
    .waitFor();
  await page.keyboard.press("Escape");
  await choose("Pause here (syncs if you turn on sending)");
  await main.getByText(/Orchard · Paused on this device/).waitFor();
  await button(/^Undo\b/)
    .last()
    .click();
  await main.getByText(/Orchard · Checked /).waitFor();
  await cli("config", "--mode", "full");
  await choose("Automatic");
  await page.getByText("Hive scale · Orchard", { exact: true }).waitFor();
  for (const id of [calendar, scale]) await cli("sub", "rm", id, "--clear", "--yes");
  await cli("ext", "rm", "bees");
});

test("properties hide agent-only relation and make web addresses clickable without duplicating kept details", async () => {
  const server = createServer(
    (_, res) =>
      void res
        .writeHead(200, { "content-type": "text/html; charset=utf-8" })
        .end(
          "<!doctype html><title>Recovery guide</title><main><h1>Recovery guide</h1><p>Rest well.</p></main>",
        ),
  );
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/guide`;
  const cli = (...args: string[]) => demo.cli("MacBook", ...args);
  try {
    await cli("run", join(demo.root("MacBook"), "skills/kept/scripts/keep.ts"), "--url", url);
    await sidebar("Saved copies").click();
    await entry("Recovery guide").click();
    const main = page.getByRole("main");
    await main.getByText("Rest well.").waitFor();
    expect(await main.locator("dl dt").allTextContents()).toEqual(["Address"]);
    expect(await main.locator(`a[href="${url}"]`).count()).toBe(1);
    const body = (await main.textContent()) ?? "";
    expect(body).not.toContain("followed");
    expect(body.match(/Checked /g) ?? []).toHaveLength(1);
    await sidebar("Everything").click();
  } finally {
    const subs = JSON.parse(await cli("--json", "sub", "ls")) as {
      id: string;
      extension: string;
    }[];
    for (const s of subs.filter((s) => s.extension === "kept"))
      await cli("sub", "rm", s.id, "--clear", "--yes");
    server.close();
    server.closeAllConnections();
  }
});

// It starts the app three times, which takes a slow machine in CI more than a minute.
test(
  "takes pictures of the pages of an extension for its author",
  { timeout: 180_000 },
  async () => {
    const dir = join(demo.dir, "sample");
    fs.mkdirSync(dir);
    const sowuu = { title: "Sample", api: 1, ui: "ui.ts", owns: [] };
    const write = (code: string) =>
      fs.writeFileSync(
        join(dir, "ui.ts"),
        `import { defineUi } from "@sowuu/sdk/ui";
       export default defineUi((ctx) => ctx.page({ id: "hello", title: "Hello", mount: (target) => {
         ${code}
         return { destroy() {} };
       } }));`,
      );
    fs.writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "sample", sowuu }));
    write('target.textContent = "From the page";');
    const file = join(dir, "page.png");
    const shot = (target: string) => demo.dev(dir, "shot", target, file);
    try {
      expect(await shot("hello")).toContain("From the page");
      expect(fs.readFileSync(file).subarray(1, 4).toString()).toBe("PNG");
      // Nothing is left to try, and neither the picture nor its removal counts as a change.
      expect(await demo.dev(dir, "check")).toContain("sample works");
      fs.rmSync(file);
      expect(await demo.dev(dir, "check")).toContain("sample works");
      await expect(shot("other")).rejects.toThrow("Pages: todo/board, sample/hello");
      expect(fs.existsSync(file)).toBe(false);
      write('throw new Error("No luck");');
      await expect(shot("hello")).rejects.toThrow("No luck");
      // The components of the app find the content from there, too.
      fs.writeFileSync(
        join(dir, "Form.svelte"),
        `<script>
          import { FieldsForm } from "@sowuu/ui";
          const fields = { task: { type: "resource", of: "todo", label: "Task" } };
        </script>
        <FieldsForm {fields} submit="Send" onsubmit={() => {}} />`,
      );
      fs.writeFileSync(
        join(dir, "ui.ts"),
        `import { defineUi } from "@sowuu/sdk/ui";
         import { fromSvelte } from "@sowuu/ui";
         import Form from "./Form.svelte";
         export default defineUi((ctx) =>
           ctx.page({ id: "form", title: "Form", mount: fromSvelte(Form) }));`,
      );
      const { dir: task } = JSON.parse(
        await demo.dev(dir, "--json", "press", "todo", "create", "--title", "Paint the fence"),
      ) as { dir: string };
      expect(task).toContain("/personal/todo/");
      expect(await shot("form")).toContain("Paint the fence");
    } finally {
      await demo.dev(dir, "daemon", "stop");
    }
  },
);

test("Welcome join mentions sowuu invite, supports recovery code, and Sync warns before creating a second space", async () => {
  const fresh = new Demo();
  try {
    const { url, token } = await fresh.startServer();
    await fresh.cli("first", "init", "--root", fresh.root("first"), "--name", "First Box");
    const connected = JSON.parse(
      await fresh.cli("first", "--json", "connect", url, "--token", token),
    ) as { recoveryCode: string };
    fresh.write("first", "personal/note/hello/index.md", "# Hello from First\n");
    await fresh.cli("first", "sync");

    // Welcome -> Join my other devices: mentions sowuu invite and can join with recovery code.
    const { app: a1, page: p1, close: close1 } = await fresh.open("recovered");
    p1.setDefaultTimeout(process.env.CI ? 20_000 : 10_000);
    await p1.getByRole("tab", { name: "Join my other devices" }).click();
    await p1.getByText(/sowuu invite/).waitFor();
    await p1.getByRole("button", { name: "Use a recovery code instead" }).click();
    await p1.getByLabel("Server address").fill(url);
    await p1.getByLabel("Recovery code").fill(connected.recoveryCode);
    await p1.getByLabel("Sowuu folder").fill(fresh.root("recovered"));
    await p1.getByLabel("Name of this device").fill("Recovered Laptop");
    // So little arrives here that nobody would see it, so the number comes from the main process.
    await a1.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.webContents.send("event", {
        type: "progress",
        space: "personal",
        received: 2000,
        total: 12_056,
      }),
    );
    await p1.getByText("Receiving 2,000 of 12,056…", { exact: true }).waitFor();
    await p1.getByRole("button", { name: "Join" }).click();
    await p1
      .getByRole("navigation")
      .getByRole("button", { name: "Overview" })
      .waitFor({ timeout: 20_000 });
    await eventually(() =>
      expect(fresh.read("recovered", "personal/note/hello/index.md")).toContain("Hello from First"),
    );
    await close1();

    // Second init -> Settings -> Sync -> First device -> Connect warns before creating a second space.
    await fresh.cli("second", "init", "--root", fresh.root("second"), "--name", "Second Laptop");
    const { page: p2, close: close2 } = await fresh.open("second");
    p2.setDefaultTimeout(process.env.CI ? 20_000 : 10_000);
    await p2.getByRole("navigation").getByRole("button", { name: "Settings" }).click();
    await p2.getByRole("tab", { name: "Sync" }).click();
    await p2.getByLabel("Server address").fill(url);
    await p2.getByLabel("Access token").fill(token);
    await p2.getByRole("button", { name: "Connect" }).click();
    await p2.getByText(/This server already has a space/).waitFor();
    await p2.getByRole("button", { name: "Join instead" }).waitFor();
    await p2.getByRole("button", { name: "Create another space" }).click();
    await p2.getByRole("dialog", { name: "Your recovery code" }).waitFor();
    await close2();
  } finally {
    await fresh.close();
  }
});
