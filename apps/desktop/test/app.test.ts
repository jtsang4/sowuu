import * as fs from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright";
import { afterAll, beforeAll, expect, test, vi } from "vite-plus/test";
import { Demo } from "./demo.ts";

// The real window over the real background process, server and files.
const demo = new Demo();
const errors: string[] = [];
let page: Page;
const NOTE = "personal/note/design";

const eventually = (check: () => void | Promise<void>) =>
  vi.waitFor(check, { timeout: process.env.CI ? 20_000 : 8000, interval: 100 });
const button = (name: string | RegExp) => page.getByRole("button", { name, exact: true });
const entry = (name: string) => page.getByRole("option", { name });
const sidebar = (name: string) =>
  page.getByRole("navigation").getByRole("button", { name: new RegExp(`^${name}`) });

beforeAll(async () => {
  ({ page } = await demo.open("MacBook"));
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
  await page.getByLabel("Context directory").fill(demo.root("MacBook"));
  await page.getByLabel("Name of this device").fill("MacBook");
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

test("the task board of an extension creates and completes tasks", async () => {
  await sidebar("Tasks").click();
  await page.getByLabel("Add a task").fill("Ship it");
  await page.keyboard.press("Enter");
  const column = (name: string) => page.getByRole("region", { name });
  await column("Open").getByText("Ship it").waitFor();
  await page.getByRole("checkbox", { name: /Ship it/ }).click();
  await column("Done").getByText("Ship it").waitFor();
  const [task] = JSON.parse(await demo.cli("MacBook", "--json", "ls", "todo"));
  expect(task).toMatchObject({ title: "Ship it", meta: { status: "done" } });
});

test("connects to a server, adds a device and settles a conflict", async () => {
  const { url, token } = await demo.startServer();
  await page.getByRole("button", { name: "Only on this device" }).click();
  await page.getByLabel("Server address").fill(url);
  await page.getByLabel("Access token").fill(token);
  await button("Connect").click();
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
  await page.getByText("dev-box changed this at the same time").waitFor();
  await button("Use the version from dev-box").click();
  await eventually(() => {
    for (const device of ["MacBook", "devbox"]) {
      expect(demo.read(device, `${NOTE}/index.md`)).toContain("Line from the devbox");
      expect(fs.existsSync(join(demo.root(device), NOTE, "conflicts"))).toBe(false);
    }
  });
});
