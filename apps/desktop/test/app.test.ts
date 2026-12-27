import * as fs from "node:fs";
import { join } from "node:path";
import type { ElectronApplication, Page } from "playwright";
import { afterAll, beforeAll, expect, test, vi } from "vite-plus/test";
import { Demo } from "./demo.ts";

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
const sidebar = (name: string) =>
  page.getByRole("navigation").getByRole("button", { name: new RegExp(`^${name}`) });

beforeAll(async () => {
  ({ app, page } = await demo.open("MacBook"));
  page.setDefaultTimeout(process.env.CI ? 20_000 : 6000);
  page.on("pageerror", (error) => errors.push(error.message));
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
  await page.getByLabel("Context directory").fill(join(demo.dir, "taken"));
  await page.getByLabel("Name of this device").fill("MacBook");
  await button("Create").click();
  await page.getByRole("alert").getByText("There is a file").waitFor();
  await page.getByLabel("Context directory").fill(demo.root("MacBook"));
  await button("Create").click();

  await sidebar("Everything").click();
  await button("New Note").click();
  await page.getByLabel("Title").fill("First note");
  await page.getByLabel("Text").fill("Written in the window");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.locator("main").getByText("Written in the window").waitFor();
  const dir = join(demo.root("MacBook"), "personal/note");
  const [id] = fs.readdirSync(dir).filter((name) => !name.includes("."));
  expect(demo.read("MacBook", `personal/note/${id}/index.md`)).toContain("Written in the window");
});

test("shows what an agent writes, with images, and can take back a deletion", async () => {
  const image = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"/>';
  demo.write("MacBook", `${NOTE}/files/flow.svg`, image);
  demo.write("MacBook", `${NOTE}/index.md`, "# Design\n\nOne line\n\n![Flow](files/flow.svg)\n");
  await entry("Design").click();
  await eventually(async () => {
    const width = await page
      .getByAltText("Flow")
      .evaluate((node) => (node as HTMLImageElement).naturalWidth);
    expect(width).toBe(40);
  });
  await button("More").click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await eventually(() => expect(fs.existsSync(join(demo.root("MacBook"), NOTE))).toBe(false));
  await button("Undo").click();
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
    expect(await demo.cli("MacBook", "history", NOTE)).toMatch(/(.*\n){2}/),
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
  await eventually(() => button("Save").click({ timeout: 500 }));
  await text.waitFor({ state: "detached" });
  expect(demo.read("MacBook", file)).toMatch(/Saved and typed on$/);

  await edit();
  await text.fill("# Design\n\nMine again\n");
  demo.write("MacBook", file, "# Design\n\nTheirs\n");
  await eventually(async () => expect(await demo.cli("MacBook", "read", NOTE)).toContain("Theirs"));
  await button("Save").click();
  await page.getByText("Somebody else changed the same lines").waitFor();
  expect(demo.read("MacBook", file)).toContain("Theirs");
  await button("Keep theirs").click();
  await text.waitFor({ state: "detached" });
  expect(demo.read("MacBook", file)).toContain("Theirs");
  expect(await demo.cli("MacBook", "history", NOTE)).toMatch(/(.*\n){4}/);
  demo.write("MacBook", file, "# Design\n\nOne line\n");
});

test("a day of the overview opens what happened then", async () => {
  await sidebar("Overview").click();
  await page.getByRole("button", { name: /in the past year/ }).focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await page.getByRole("status").getByText("Notes").waitFor();
  await page.keyboard.press("Enter");
  await entry("Design").waitFor();
  await page.getByRole("heading", { name: String(new Date().getFullYear()) }).waitFor();
});

test("the task board of an extension creates and completes tasks", async () => {
  await sidebar("Board").click();
  await page.getByLabel("Add a task").fill("Ship it");
  await page.keyboard.press("Enter");
  const column = (name: string) => page.getByRole("region", { name });
  await column("Open").getByText("Ship it").waitFor();
  await page.getByRole("checkbox", { name: /Ship it/ }).click();
  await column("Done").getByText("Ship it").waitFor();
  const move = async (presses: number, to: string) => {
    await page.getByRole("button", { name: "Move: Ship it" }).focus();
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
    const [task] = JSON.parse(await demo.cli("MacBook", "--json", "ls", "todo"));
    expect(task).toMatchObject({ title: "Ship it", meta: { status: "done" } });
  });
});

test("shows where a file is that had to be moved aside", async () => {
  await app.evaluate(({ shell }) => {
    shell.showItemInFolder = (path) => void Object.assign(globalThis, { shown: path });
  });
  demo.write("MacBook", "personal/note/LIST.md", "My own list\n");
  demo.write("MacBook", `${NOTE}/index.md`, "# Design\n\nOne line\n");
  await page.getByRole("button", { name: "Only on this device" }).click();
  await button("Show").click();
  const shown = () => app.evaluate(() => (globalThis as { shown?: string }).shown);
  await eventually(async () => {
    expect(await shown()).toMatch(/saved-edits[\\/]personal[\\/]note$/);
  });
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
  await page.mouse.click(5, 300);
  await page.keyboard.press("Escape");
  await button("I have saved it").click();
  await button("Add a device").click();
  const invite = await page.getByText(/^sowuu-invite-/).textContent();
  await demo.cli("devbox", "join", invite!, "--root", demo.root("devbox"), "--name", "Dev Box");
  await page.keyboard.press("Escape");
  await page.getByText("Dev Box").waitFor();
  await eventually(() => expect(demo.read("devbox", `${NOTE}/index.md`)).toContain("One line"));

  await demo.cli("devbox", "daemon", "stop");
  demo.write("MacBook", `${NOTE}/index.md`, "# Design\n\nLine from the laptop\n");
  await demo.cli("MacBook", "sync");
  demo.write("devbox", `${NOTE}/index.md`, "# Design\n\nLine from the devbox\n");
  await demo.cli("devbox", "sync");
  await page.getByRole("button", { name: "Needs attention: 1" }).click();
  await button("Compare").click();
  await page.getByText("Dev Box changed this at the same time").waitFor();
  await button("Use the version from Dev Box").click();
  await eventually(() => {
    for (const device of ["MacBook", "devbox"]) {
      expect(demo.read(device, `${NOTE}/index.md`)).toContain("Line from the devbox");
      expect(fs.existsSync(join(demo.root(device), NOTE, "conflicts"))).toBe(false);
    }
  });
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
    } finally {
      await demo.dev(dir, "daemon", "stop");
    }
  },
);
