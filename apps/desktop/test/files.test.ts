import * as fs from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright";
import { afterAll, beforeAll, expect, test, vi } from "vite-plus/test";
import { Demo } from "./demo.ts";
import { MILL_URI, writeFolder } from "./folder.ts";

// The real window with one resource that holds a whole directory, on two devices.
const demo = new Demo();
const errors: string[] = [];
let page: Page;
let folder: Awaited<ReturnType<typeof writeFolder>>;

const eventually = (check: () => void | Promise<void>) =>
  vi.waitFor(check, { timeout: process.env.CI ? 30_000 : 10_000, interval: 100 });
/** What the user sees of the resource or the file. */
const main = () => page.locator("main:visible");
const dialog = () => page.getByRole("dialog");
const button = (name: string | RegExp) => main().getByRole("button", { name, exact: true });
const link = (name: string) => main().getByRole("link", { name, exact: true });
const title = (name: string) => main().getByRole("heading", { name, level: 1 });
const version = (n: number) => dialog().getByRole("listitem").nth(n).getByRole("button");
const onDisk = (device: string, file: string) => demo.read(device, `${folder.dir}/${file}`);
const entry = (name: string) => page.getByRole("option", { name });
const openVersions = async () => {
  await button("More").click();
  await page.getByRole("menuitem", { name: "Versions" }).click();
};

beforeAll(async () => {
  const { url, token } = await demo.startServer();
  await demo.cli("laptop", "init", "--root", demo.root("laptop"), "--name", "laptop");
  await demo.cli("laptop", "connect", url, "--token", token);
  folder = await writeFolder(demo, "laptop", false);
  const { invite } = JSON.parse(await demo.cli("laptop", "--json", "invite")) as { invite: string };
  await demo.cli("studio", "join", invite, "--root", demo.root("studio"), "--name", "studio");
  ({ page } = await demo.open("laptop"));
  page.setDefaultTimeout(process.env.CI ? 30_000 : 6000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page
    .getByRole("navigation")
    .getByRole("button", { name: /^Everything/ })
    .click();
  await entry("The mill by the brook").click();
}, 120_000);
afterAll(async () => {
  await demo.close();
  expect(errors).toEqual([]);
});

test("a link leads to a file, and says when there is none or more than one", async () => {
  await title("The mill by the brook").waitFor();
  await main().getByText("millstone (not found)").waitFor();
  expect(await link("millstone").count()).toBe(0);
  await link("Letters/remarks.md").click();
  await main().getByText("The carpenter comes on Tuesday.").waitFor();
  await eventually(async () =>
    expect(await title("remarks").evaluate((node) => node === document.activeElement)).toBe(true),
  );
  await link("Letters").click();
  await link("Letters/offer.pdf").click();
  await main().getByText("PDF file", { exact: true }).waitFor();
  await button("Show in folder").waitFor();
  await link("The mill by the brook").click();
  await link("race").click();
  await main().getByText("32 m long, with slabs on its bed.").waitFor();
  await link("17 Gate").click();
  await title("17 Gate").waitFor();
  await main().getByText("A gate of oak.").waitFor();
});

test("one spoilt file comes back, and the others keep what is new", async () => {
  await link("The mill by the brook").click();
  await openVersions();
  // The newest version changed two files. Its changes lead to the versions of one.
  await dialog().getByText("Checked.").waitFor();
  await version(0).getByText("Cards/01 Beam.md and 1 more").waitFor();
  await dialog().getByRole("button", { name: folder.gate, exact: true }).click();
  await dialog().getByRole("button", { name: "All files" }).waitFor();
  await eventually(async () => expect(await dialog().getByRole("listitem").count()).toBe(3));
  expect(await dialog().locator("del").allTextContents()).toContain("## How to open it");
  await version(1).click();
  await eventually(async () =>
    expect(await dialog().locator("ins").allTextContents()).toEqual(["| Rod | 142 |"]),
  );
  // Somebody writes in another file meanwhile.
  demo.write("laptop", `${folder.dir}/Cards/02 Beam.md`, "# 02 Beam\n\nReplaced.\n");
  await dialog().getByRole("button", { name: "Restore only this file" }).click();
  await dialog().waitFor({ state: "detached" });
  for (const device of ["laptop", "studio"]) {
    await eventually(() => {
      expect(onDisk(device, folder.gate)).toBe(folder.before);
      expect(onDisk(device, "Cards/01 Beam.md")).toContain("Checked.");
      expect(onDisk(device, "Cards/02 Beam.md")).toContain("Replaced.");
      expect(onDisk(device, folder.race)).toContain("32 m");
    });
  }
  await link("17 Gate").click();
  await main().getByText("lifted with an iron rod").waitFor();
});

test("an image that was restored is shown as it is now", async () => {
  const width = () =>
    main()
      .getByAltText("wheel.svg")
      .evaluate((node) => (node as HTMLImageElement).naturalWidth);
  await link("drawing of the wheel").click();
  await eventually(async () => expect(await width()).toBe(420));
  const small = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"/>';
  demo.write("laptop", `${folder.dir}/Drawings/wheel.svg`, small);
  await eventually(async () => expect(await width()).toBe(40));
  await button("Versions").click();
  await version(1).click();
  await dialog().getByRole("button", { name: "Restore only this file" }).click();
  await eventually(async () => expect(await width()).toBe(420));
  await link("The mill by the brook").click();
  await link("17 Gate").click();
});

test("a file in conflict shows both versions, and a deleted one comes back", async () => {
  await demo.cli("studio", "daemon", "stop");
  demo.write("laptop", `${folder.dir}/${folder.gate}`, folder.before.replace("142", "143"));
  // The first one to arrive at the server becomes the current version.
  await demo.cli("laptop", "history", MILL_URI);
  await demo.cli("laptop", "sync");
  demo.write("studio", `${folder.dir}/${folder.gate}`, folder.before.replace("142", "150"));
  await demo.cli("studio", "history", MILL_URI);
  await demo.cli("studio", "sync");
  await main().getByText("studio changed this at the same time").waitFor({ timeout: 20_000 });
  await button("Keep the current version").waitFor();
  await link("The mill by the brook").click();
  await openVersions();
  await version(0).getByText("Merged from two devices").waitFor();
  // It changed nothing itself, so the one that did is shown.
  await dialog().locator("ins", { hasText: "143" }).waitFor();
  await page.keyboard.press("Escape");
  await link("race").click();
  await title("18 Race").waitFor();
  expect(await main().getByText("changed this at the same time").count()).toBe(0);

  fs.rmSync(join(demo.root("laptop"), folder.dir, folder.race));
  await main()
    .getByText(/^This file was deleted/)
    .waitFor();
  await main().getByText("32 m long, with slabs on its bed.").waitFor();
  await button("Bring back this file").click();
  await eventually(() => expect(onDisk("laptop", folder.race)).toContain("32 m"));
  await main()
    .getByText(/^This file was deleted/)
    .waitFor({ state: "detached" });
});

test("a file that this device skips can be fetched from its page", async () => {
  await demo.cli("laptop", "config", "--max-file-size", "100000");
  demo.write("studio", `${folder.dir}/Letters/long.txt`, "A long letter.\n".repeat(20_000));
  await demo.cli("studio", "history", MILL_URI);
  await demo.cli("studio", "sync");
  await link("The mill by the brook").click();
  await main().getByLabel("Find a file by its name").fill("long");
  await link("Letters/long.txt").click();
  await main().getByText("Its content is not on this device.").waitFor();
  await button("Download").click();
  await main().getByText("A long letter.").first().waitFor();
  await button(/^Show the rest/).waitFor();
  expect(onDisk("laptop", "Letters/long.txt")).toContain("A long letter.");
});

test("a text that stands alone looks as it did", async () => {
  const note = "personal/note/alone";
  demo.write("laptop", `${note}/index.md`, "# Alone\n\nSee [this](other.md) and [[that]].\n");
  await entry("Alone").click();
  await main().getByText("See this and [[that]].").waitFor();
  expect(await main().getByText("not found").count()).toBe(0);
  demo.write("laptop", `${note}/index.md`, "# Alone\n\nAnother line.\n");
  await main().getByText("Another line.").waitFor();
  await openVersions();
  await dialog().getByText("Marked lines are new in this version").waitFor();
  expect(await dialog().locator("ins").allTextContents()).toEqual(["Another line."]);
  expect(await dialog().locator("del").count()).toBe(0);
  await version(1).click();
  await dialog().getByRole("button", { name: "Restore this version" }).click();
  await eventually(() =>
    expect(demo.read("laptop", `${note}/index.md`)).toContain("[this](other.md)"),
  );
});
