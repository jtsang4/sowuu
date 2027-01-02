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
  // Selecting an earlier version of a multi-file resource warns that restoring replaces later edits.
  await version(1).click();
  await dialog()
    .getByText(/Restoring replaces later edits\./)
    .waitFor();
  await version(0).click();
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

test("pages, pictures and versions work in folders with any name", async () => {
  const mum = "personal/家人/妈妈 #2 100%";
  const picture = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"/>';
  demo.write("laptop", "personal/家人/爸爸/index.md", "# 爸爸\n");
  demo.write("laptop", "personal/家人/爸爸/Été #1.md", "每天走路。\n");
  demo.write("laptop", `${mum}/图/花 (1).svg`, picture);
  demo.write("laptop", `${mum}/吃药/早上 #1.md`, "一片\n\n[父](../../爸爸/Été%20%231.md)\n");
  const text = "# 妈妈\n\n![花](<图/花 (1).svg>)\n\n[早上的药](吃药/早上%20%231.md)\n";
  demo.write("laptop", `${mum}/index.md`, text);
  await demo.cli("laptop", "scan");
  demo.write("laptop", `${mum}/吃药/早上 #1.md`, "两片\n\n[父](../../爸爸/Été%20%231.md)\n");
  await demo.cli("laptop", "scan");
  await entry("妈妈").click();
  const flower = main().getByAltText("花", { exact: true });
  await eventually(async () =>
    expect(await flower.evaluate((node) => (node as HTMLImageElement).naturalWidth)).toBe(40),
  );
  await link("早上的药").click();
  await main().getByText("两片").waitFor();
  await button("Versions").click();
  await version(1).click();
  await dialog().getByRole("button", { name: "Restore only this file" }).click();
  await dialog().waitFor({ state: "detached" });
  await main().getByText("一片").waitFor();
  expect(demo.read("laptop", `${mum}/吃药/早上 #1.md`)).toContain("一片");
  await link("父").click();
  await main().getByText("每天走路。").waitFor();
  await link("爸爸").click();
  await title("爸爸").waitFor();
  await entry("The mill by the brook").click();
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
  await main()
    .getByText(`studio changed ${folder.gate} at the same time`)
    .waitFor({ timeout: 20_000 });
  await button("Keep the current version").waitFor();
  expect(await demo.cli("laptop", "status")).toContain(
    `The mill by the brook / ${folder.gate}  (two versions)`,
  );
  // Overview also names the conflicted file and Compare opens it directly.
  await page
    .getByRole("navigation")
    .getByRole("button", { name: /^Overview/ })
    .click();
  await page.getByText(`The mill by the brook · ${folder.gate}`).waitFor();
  await button(/^Compare/).click();
  await main().getByText(`studio changed ${folder.gate} at the same time`).waitFor();
  await page
    .getByRole("navigation")
    .getByRole("button", { name: /^Everything/ })
    .click();
  await entry("The mill by the brook").click();
  await main().getByText(`studio changed ${folder.gate} at the same time`).waitFor();
  await openVersions();
  await version(0).getByText("Merged from two devices").waitFor();
  // It changed nothing itself, so the one that did is shown.
  await dialog().locator("ins", { hasText: "143" }).waitFor();
  await page.keyboard.press("Escape");
  await link("race").click();
  await title("18 Race").waitFor();
  expect(
    await main()
      .getByText(/changed .* at the same time/)
      .count(),
  ).toBe(0);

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
  await main().getByLabel("Search files").fill("long");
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
  await dialog()
    .getByText("Marked lines are new in this version, crossed out ones were removed")
    .waitFor();
  expect(await dialog().locator("ins").allTextContents()).toEqual(["Another line."]);
  expect(await dialog().locator("del").allTextContents()).toEqual([
    "See [this](other.md) and [[that]].",
  ]);
  await version(1).click();
  await dialog().getByText("Restoring replaces later edits.").waitFor();
  await dialog().getByRole("button", { name: "Restore this version" }).click();
  await eventually(() =>
    expect(demo.read("laptop", `${note}/index.md`)).toContain("[this](other.md)"),
  );
});

test("taking back one change in Versions keeps later edits", async () => {
  const note = "personal/note/budget";
  demo.write("laptop", `${note}/index.md`, "# Budget\n\nApproved EUR 1500.\nUnchanged note.\n");
  await entry("Budget").click();
  await main().getByText("Approved EUR 1500.").waitFor();
  demo.write("laptop", `${note}/index.md`, "# Budget\n\nBudget omitted.\nUnchanged note.\n");
  await main().getByText("Budget omitted.").waitFor();
  demo.write(
    "laptop",
    `${note}/index.md`,
    "# Budget\n\nBudget omitted.\nUnchanged note.\n\nMorning check: pump ready.\n",
  );
  await main().getByText("Morning check: pump ready.").waitFor();
  await openVersions();
  await version(1).click();
  await dialog().getByText("Restoring replaces later edits.").waitFor();
  await dialog().getByRole("button", { name: "Take back this change" }).click();
  await eventually(() => {
    const text = demo.read("laptop", `${note}/index.md`);
    expect(text).toContain("Approved EUR 1500.");
    expect(text).toContain("Morning check: pump ready.");
  });
});

test("collected links and pictures cannot act as app controls or reach outside", async () => {
  const dir = join(demo.dir, "post");
  fs.mkdirSync(dir);
  const sowuu = {
    title: "Post",
    api: 1,
    collector: "collector.ts",
    types: "types.ts",
    owns: ["post"],
  };
  fs.writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "post", version: "1.0.0", type: "module", sowuu }),
  );
  fs.writeFileSync(
    join(dir, "types.ts"),
    `import { defineTypes } from "@sowuu/sdk";
    export default defineTypes(ctx => ctx.type({
      id: "post", title: "Letter", overview: { stage: ["asked"] },
    }));`,
  );
  const body =
    "![Seal](badge.svg) [Letter](letter.md) [Send](mailto:desk@example.org) ![Outside](https://example.org/a.png)";
  const files = {
    "letter.md":
      "[![Open](badge.svg)](https://example.org/) [Save](mailto:desk@example.org) [Page](page.html) [[badge.svg]]",
    "page.html":
      '<button onclick="alert(1)">Restore all</button><iframe src="https://example.org/"></iframe>',
    "badge.svg":
      '<svg xmlns="http://www.w3.org/2000/svg" width="140" height="33"><text y="20">Restore all</text><script>alert(1)</script></svg>',
  };
  fs.writeFileSync(
    join(dir, "collector.ts"),
    `
    import { defineCollector } from "@sowuu/sdk";
    export default defineCollector(ctx => ctx.source({
      id: "letters", title: "Letters", writes: "post", interval: 3600, relation: "own",
      async changes() { return { items: [{id: "one", version: "1"}] }; },
      async fetch() { return ${JSON.stringify({ title: "Envelope", body, files, meta: { stage: "asked" } })}; }
    }));
  `,
  );
  await demo.cli("laptop", "ext", "add", dir, "--yes");
  const { id } = JSON.parse(await demo.cli("laptop", "--json", "sub", "add", "post/letters")) as {
    id: string;
  };
  await demo.cli("laptop", "sub", "run");
  await demo.cli("laptop", "sub", "set", id, "--pause");
  const controls = 'a[href^="http"], a[href^="mailto"], iframe, object, img';
  const sidebar = page.getByRole("navigation");
  await sidebar.getByRole("button", { name: /^Overview/ }).click();
  const card = page.getByRole("article", { name: "Envelope" });
  await card.getByRole("link", { name: "Seal" }).waitFor();
  expect(await card.locator(controls).count()).toBe(0);
  await sidebar.getByRole("button", { name: /^Everything/ }).click();
  await entry("Envelope").click();
  await link("Letter").waitFor();
  const outside = () => main().locator(controls);
  expect(await outside().count()).toBe(0);
  await link("Letter").click();
  await link("Page").waitFor();
  await main()
    .getByText(/The source is paused/)
    .waitFor();
  expect(await outside().count()).toBe(0);
  await link("Page").click();
  await main()
    .locator("code")
    .getByText(/Restore all/)
    .first()
    .waitFor();
  expect(await outside().count()).toBe(0);
  expect(await button("Restore all").count()).toBe(0);
  await link("Envelope").click();
  await link("badge.svg").click();
  await main().getByText("SVG file").waitFor();
  const image = main().locator("figure img");
  await eventually(async () =>
    expect(await image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(140),
  );
  expect(await main().locator("a img, button img, svg text").count()).toBe(0);
});

test("search hits open the matching file, including notes in a large folder", async () => {
  const dir = "personal/archive/forest";
  demo.write(
    "laptop",
    `${dir}/index.md`,
    "# Forest\n\n[Map](sowuu://personal/archive/lost/Map.md)\n",
  );
  for (let n = 0; n < 120; n++)
    demo.write("laptop", `${dir}/notes/tree ${n}.md`, `Oak grove ${n}\n`);
  demo.write("laptop", `${dir}/notes/une forêt.md`, "Tree cover\n");
  demo.write("laptop", `${dir}/notes/wood.md`, "Birch bark\n");
  const lead =
    "排练结束后顺便聊了今年春演想换一个更适合女高音的曲目，还核对了下周四晚上的场地钥匙交接细节，";
  demo.write(
    "laptop",
    `${dir}/a rather long directory/with a long name in it/${"call ".repeat(12)}.md`,
    `${lead}还没回。\n`,
  );
  await demo.cli("laptop", "scan");
  await entry("Forest").click();
  await link("Map").click();
  await page.getByText("This no longer exists").waitFor();
  const find = main().getByLabel("Search files");
  await find.fill("FORÊT".normalize("NFD"));
  await link("notes/une forêt.md").waitFor();
  await find.fill("foret");
  await link("notes/une forêt.md").waitFor();
  await find.fill("Birch");
  await link("notes/wood.md").waitFor();
  await main().getByText("Birch bark").waitFor();
  await find.fill("wood");
  await link("notes/wood.md").click();
  await title("wood").waitFor();
  await link("Forest").click();
  const search = page.getByLabel(/^Search in/);
  await search.fill("Oak grove");
  await page.getByText("115 more in this folder").click();
  await main().getByLabel("Search files").waitFor();
  await link("notes/tree 119.md").waitFor();
  await button("Show all 120 files").waitFor();
  await search.fill("Birch");
  await entry("notes/wood.md").click();
  await title("wood").waitFor();
  await search.fill("");
  await link("Forest").click();
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("Birch");
  await dialog()
    .getByRole("option", { name: /notes\/wood.md/ })
    .waitFor();
  await page.keyboard.press("Enter");
  await title("wood").waitFor();
  await link("Forest").click();
  // A long name and a long beginning leave the word itself in sight.
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("没回");
  const [word, line] = [
    dialog().locator("mark", { hasText: "没回" }),
    dialog().locator("[data-match]"),
  ];
  const [inner, outer] = [(await word.boundingBox())!, (await line.boundingBox())!];
  expect(inner.x + inner.width).toBeLessThan(outer.x + outer.width);
  // Exact file name with ending and similar word forms work in ⌘K.
  const box = dialog().getByRole("combobox");
  await box.fill("offer.pdf");
  await dialog()
    .getByRole("option", { name: /Letters\/offer\.pdf/ })
    .waitFor();
  await box.fill("groves");
  await dialog().getByText("Similar", { exact: true }).first().waitFor();
  await dialog().locator("mark", { hasText: "grove" }).first().waitFor();
  await page.keyboard.press("Escape");
  await dialog().waitFor({ state: "detached" });
  await openVersions();
  await dialog()
    .getByRole("button", { name: /more files/ })
    .click();
  await dialog().getByRole("button", { name: "notes/wood.md" }).click();
  await dialog().getByText("Birch bark").waitFor();
  await page.keyboard.press("Escape");
});

test("a file changed while its versions are open keeps that edit", async () => {
  const dir = "personal/archive/coast";
  const file = `${dir}/chart.md`;
  demo.write("laptop", `${dir}/index.md`, "# Coast\n");
  demo.write("laptop", file, "Original depth\n");
  await demo.cli("laptop", "scan");
  demo.write("laptop", file, "Wrong depth\n");
  await demo.cli("laptop", "scan");
  await entry("Coast").click();
  await link("chart.md").click();
  await button("Versions").click();
  await version(1).click();
  await dialog().getByText("Original depth").waitFor();
  demo.write("laptop", file, "Corrected depth\n");
  await demo.cli("laptop", "scan");
  await eventually(async () => expect(await dialog().getByRole("listitem").count()).toBe(3));
  await dialog().getByRole("button", { name: "Restore only this file" }).click();
  await page.getByText(/The content changed/).waitFor();
  expect(demo.read("laptop", file)).toBe("Corrected depth\n");
});

test("text that was recognised in a picture is marked in every search", async () => {
  await page.keyboard.press("Escape");
  const source = join(demo.dir, "reader");
  fs.mkdirSync(source);
  fs.writeFileSync(
    join(source, "package.json"),
    JSON.stringify({
      name: "slip-reader",
      version: "1.0.0",
      type: "module",
      sowuu: { title: "Slip reader", api: 1, owns: [], collector: "collector.ts" },
    }),
  );
  fs.writeFileSync(
    join(source, "collector.ts"),
    `import { defineCollector } from "@sowuu/sdk";
    export default defineCollector((ctx) => {
      ctx.extractor({
        id: "slip", title: "Slips", extensions: [".slip"], methods: ["text", "recognised"], version: "1",
        extract: async () => ({
          status: "ok", pages: [{ page: 1, method: "recognised", text: "Ferritin 47 after the walk" }],
        }),
      });
    });`,
  );
  const dir = "personal/archive/slips";
  demo.write("laptop", `${dir}/index.md`, "# Slips\n\nFerritin is measured each year.\n");
  demo.write("laptop", `${dir}/one.slip`, new Uint8Array([0, 1, 2]));
  await demo.cli("laptop", "ext", "add", source, "--yes");
  await vi.waitFor(
    async () => expect(await demo.cli("laptop", "search", "Ferritin")).toContain("OCR"),
    { timeout: 30_000, interval: 300 },
  );
  // The folder shows its search from some files on.
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9])
    demo.write("laptop", `${dir}/note ${n}.txt`, "Nothing measured");
  await demo.cli("laptop", "scan");
  await entry("Slips").click();
  await main().getByLabel("Search files").fill("Ferritin");
  await main().getByText("OCR", { exact: true }).waitFor();
  const marked = { hasText: /OCR.*Ferritin 47/s };
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("Ferritin");
  await dialog().locator("[data-match]", marked).waitFor();
  expect(await dialog().locator("[data-match]", { hasText: "OCR" }).count()).toBe(1);
  await page.keyboard.press("Escape");
});
