import * as fs from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { Page } from "playwright";
import { afterAll, beforeAll, expect, onTestFinished, test, vi } from "vite-plus/test";
import { Demo } from "./demo.ts";

const demo = new Demo();
const errors: string[] = [];
let page: Page;

const eventually = <T>(check: () => T | Promise<T>) =>
  vi.waitFor(check, { timeout: process.env.CI ? 20_000 : 8000, interval: 100 });
const sidebar = (name: string | RegExp) =>
  page.getByRole("navigation").getByRole("button", { name });
const button = (name: string | RegExp) => page.getByRole("button", { name, exact: true });
const row = (name: string) =>
  page.locator("div.min-h-14").filter({
    has: page.getByText(
      new RegExp(`^\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}( \\d+\\.\\d+\\.\\d+)?\\s*$`),
    ),
  });

function writeTestExt(dir: string) {
  const source = join(dir, "ext-auto");
  const flag = join(dir, "fail-auto");
  fs.mkdirSync(join(source, "src"), { recursive: true });
  fs.writeFileSync(
    join(source, "package.json"),
    JSON.stringify({
      name: "auto-sample",
      version: "1.0.0",
      sowuu: {
        title: "Auto sample",
        description: "Test sources for Automatic",
        api: 1,
        collector: "./src/index.ts",
        owns: ["sample"],
        settings: {
          note: { type: "string", label: "Sample note" },
        },
      },
    }),
  );
  fs.writeFileSync(
    join(source, "src/index.ts"),
    `import { existsSync } from "node:fs";
import { defineCollector, Unavailable } from "@sowuu/sdk";
export default defineCollector((ctx) => {
  ctx.source({
    id: "worker", title: "Background helper", interval: 3600, relation: "own", writes: "sample",
    startsAgent: true,
    params: {
      secretToken: { type: "string", hidden: true, label: "Hidden token" },
      topic: { type: "string", label: "Topic", default: "notes" },
    },
    changes: async () => ({ items: [] }),
    fetch: async () => null,
  });
  ctx.source({
    id: "feed", title: "Flaky feed", interval: 3600, relation: "followed", writes: "sample",
    params: { tag: { type: "string", label: "Tag", default: "a" } },
    async changes({ params }) {
      if (params.tag === "broken" && existsSync(${JSON.stringify(flag)})) {
        throw new Unavailable("The feed layout changed.", "repair-feed broken");
      }
      return { items: [] };
    },
    fetch: async () => null,
  });
});`,
  );
  return { source, flag };
}

beforeAll(async () => {
  await demo.cli("desk", "init", "--root", demo.root("desk"), "--name", "Desk");
  ({ page } = await demo.open("desk"));
  page.setDefaultTimeout(process.env.CI ? 20_000 : 8000);
  page.on("pageerror", (error) => errors.push(error.message));
}, 60_000);

afterAll(async () => {
  await demo.close();
  expect(errors).toEqual([]);
});

test("somebody with nothing connected reads little, and sees what each thing would do before adding it", async () => {
  await sidebar("Settings").click();
  await page.getByRole("tab", { name: "Automatic", selected: true }).waitFor();
  await page.getByRole("heading", { name: "Messages to you" }).waitFor();

  const text = (await page.locator("main > div").innerText()).trim();
  const words = text.split(/\s+/).filter(Boolean);
  expect(
    words.length,
    `Empty Automatic page has ${words.length} words:\n${text}`,
  ).toBeLessThanOrEqual(100);

  // Collapsed multi-source extension + direct notifier entry + agent-setup Copy rows (no dead-end Add form).
  await row("Conversations").getByRole("button", { name: "Choose…" }).waitFor();
  await page.getByRole("heading", { name: "Nothing runs by itself yet" }).waitFor();
  expect(await page.getByText("Automatic runs are on").count()).toBe(0);
  await row("Let my agent go on from answers").getByRole("button", { name: "Add" }).click();
  await page
    .getByRole("dialog")
    .getByText(/including sending messages/)
    .waitFor();
  expect(JSON.parse(await demo.cli("desk", "--json", "auto", "ls"))).toEqual([]);
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await row("Routine").getByRole("button", { name: "Copy" }).waitFor();
  await row("Personal sources").getByRole("button", { name: "Copy" }).waitFor();
  await row("Saved copies").getByRole("button", { name: "Copy" }).waitFor();
  expect(await row("Routine").getByRole("button", { name: "Add" }).count()).toBe(0);
  expect(await row("Saved copies").getByRole("button", { name: "Add" }).count()).toBe(0);
});

test("adds and changes a phone notifier in the app with test-code confirmation", async () => {
  const got: { title: string; message: string }[] = [];
  const topics: string[] = [];
  const ntfy = createServer((request, response) => {
    let body = "";
    request.on("data", (part) => (body += part));
    request.on("end", () => {
      got.push(JSON.parse(body) as (typeof got)[number]);
      topics.push((JSON.parse(body) as { topic: string }).topic);
      response.end("{}");
    });
  });
  await new Promise<void>((resolve) => ntfy.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => void ntfy.close());
  const host = `127.0.0.1:${(ntfy.address() as AddressInfo).port}`;

  const dialog = page.getByRole("dialog");
  await button(/^Add…/).click();
  await dialog.getByLabel("Subscription name").fill("sowuu-auto-test-9182");
  await dialog.getByLabel("Server").fill(`http://${host}`);
  await dialog.getByRole("button", { name: "Send test message" }).click();
  await eventually(() => expect(got).toHaveLength(1));
  const code = /\d{4}$/.exec(got[0]!.message)![0];
  await dialog.getByLabel("If you agree, enter the number in the message").fill(code);
  await dialog.getByRole("button", { name: "Confirm" }).click();
  await dialog.waitFor({ state: "detached" });

  await row("Phone (ntfy)").getByText("Title and deadline").waitFor();

  // Change what a message shows in the app without leaving Automatic.
  await row("Phone (ntfy)").getByRole("button", { name: "Change…" }).click();
  await dialog.getByLabel("What a message shows").selectOption("all");
  await dialog.getByRole("button", { name: "Send test message" }).click();
  await eventually(() => expect(got).toHaveLength(2));
  const secondCode = /\d{4}$/.exec(got[1]!.message)![0];
  await dialog.getByLabel("If you agree, enter the number in the message").fill(secondCode);
  await dialog.getByRole("button", { name: "Confirm" }).click();
  await dialog.waitFor({ state: "detached" });
  await row("Phone (ntfy)").getByText("Title, deadline and text").waitFor();

  // Another address. What is there now is not shown, and works until the number from the new one is entered.
  await row("Phone (ntfy)").getByRole("button", { name: "Change…" }).click();
  expect(await dialog.getByLabel("Subscription name").inputValue()).toBe("");
  await dialog.getByLabel("Subscription name").fill("sowuu-auto-test-2604");
  await dialog.getByRole("button", { name: "Send test message" }).click();
  await eventually(() => expect(got).toHaveLength(3));
  expect(topics.at(-1)).toBe("sowuu-auto-test-2604");
  const list = async () => JSON.parse(await demo.cli("desk", "--json", "auto", "ls"));
  const before = await list();
  await dialog.getByLabel("If you agree, enter the number in the message").fill("12");
  await dialog.getByRole("button", { name: "Confirm" }).click();
  await dialog.getByText("That is not the number in the message.").waitFor();
  expect(await list()).toEqual(before);
  await dialog
    .getByLabel("If you agree, enter the number in the message")
    .fill(/\d{4}$/.exec(got[2]!.message)![0]);
  await dialog.getByRole("button", { name: "Confirm" }).click();
  await dialog.waitFor({ state: "detached" });
  const after = await list();
  expect(after).toHaveLength(1);
  expect(after[0].id).not.toBe(before[0].id);
  expect(after[0].params).toEqual({ shows: "all" });
  expect(await page.locator("main").innerText()).not.toMatch(/sowuu-auto-test|127\.0\.0\.1/);
});

test("pins broken sources first, does not duplicate failures in the sidebar, discloses cost only for agents, and says what stops and stays", async () => {
  const { source, flag } = writeTestExt(demo.dir);
  fs.writeFileSync(flag, "1");
  await demo.cli("desk", "ext", "add", source, "--yes");
  await demo.cli("desk", "sub", "add", "auto-sample/worker", "topic=daily");
  await demo.cli("desk", "sub", "add", "auto-sample/feed", "tag=alpha");
  await demo.cli("desk", "sub", "add", "auto-sample/feed", "tag=broken");
  await demo.cli("desk", "sub", "run").catch(() => {});

  // Overview badges and shows the failing source; the sidebar does not repeat it as a yellow strip.
  await sidebar(/^Overview/).click();
  await page.getByText("Flaky feed · broken").waitFor();
  await sidebar(/^Everything/).click();
  expect(await sidebar(/Flaky feed · broken/).count()).toBe(0);
  await sidebar("Settings").click();
  await page.getByRole("tab", { name: "Automatic", selected: true }).waitFor();

  // Cost disclosure appears on Starts your agent, nowhere else.
  const sections = page.locator("main section");
  const agentSection = sections.filter({
    has: page.getByRole("heading", { name: "Starts your agent" }),
  });
  const contentSection = sections.filter({
    has: page.getByRole("heading", { name: "Brings content in" }),
  });
  const messageSection = sections.filter({
    has: page.getByRole("heading", { name: "Messages to you" }),
  });
  await agentSection.getByText(/costs money/).waitFor();
  expect(await contentSection.getByText(/costs money/).count()).toBe(0);
  expect(await messageSection.getByText(/costs money/).count()).toBe(0);

  // Broken feed is pinned BEFORE the healthy alphabetically earlier "alpha" feed, with Copy for agent.
  const contentTitles = await contentSection
    .locator("div.min-h-14 div.font-medium")
    .allTextContents();
  expect(contentTitles.map((t) => t.trim())).toEqual(["Flaky feed · broken", "Flaky feed · alpha"]);
  await row("Flaky feed · broken").getByRole("button", { name: "Copy for agent" }).waitFor();

  // Hidden field is omitted from Settings… form, and extension settings are reachable from the row's … menu.
  const dialog = page.getByRole("dialog");
  await row("Background helper · daily").getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Settings…", exact: true }).click();
  await dialog.getByLabel("Topic").waitFor();
  expect(await dialog.getByLabel("Hidden token").count()).toBe(0);
  await dialog.getByRole("button", { name: "Close" }).click();
  await dialog.waitFor({ state: "detached" });

  await row("Background helper · daily").getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Settings for Auto sample", exact: true }).click();
  await dialog.getByLabel("Sample note").waitFor();
  await dialog.getByRole("button", { name: "Close" }).click();
  await dialog.waitFor({ state: "detached" });

  // Every switched-off row states what stops and what stays.
  await row("Background helper · daily").getByRole("switch").click();
  await row("Background helper · daily")
    .getByText("Paused · Your agent is not started any more. What it wrote stays.")
    .waitFor();
  await row("Flaky feed · alpha").getByRole("switch").click();
  await row("Flaky feed · alpha")
    .getByText("Paused · Nothing new arrives. What is already there stays.")
    .waitFor();
  await row("Phone (ntfy)").getByRole("switch").click();
  await row("Phone (ntfy)")
    .getByText("Paused · No messages are sent there. Reminders on your computers go on.")
    .waitFor();

  // While everything is paused, nothing says that it runs. What was paused on its own stays so afterwards.
  await row("Phone (ntfy)").getByRole("switch").click();
  await row("Phone (ntfy)").getByText("Title, deadline and text").waitFor();
  await button("Pause automatic runs").click();
  await page.getByText("Automatic runs paused").waitFor();
  for (const name of ["On this computer", "Phone (ntfy)"])
    await row(name).getByText("Goes on when you resume").waitFor();
  await row("Flaky feed · alpha")
    .getByText("Paused · Nothing new arrives. What is already there stays.")
    .waitFor();
  expect(await page.getByText(/On while|^Checked/).count()).toBe(0);
  await sidebar(/^Everything/).click();
  await sidebar(/Automatic runs paused/).click();
  await button("Resume").click();
  await page.getByText("Automatic runs are on").waitFor();
  const isOn = (name: string) =>
    row(name).getByRole("switch").getAttribute("aria-checked", { timeout: 2000 });
  expect(await isOn("On this computer")).toBe("true");
  expect(await isOn("Phone (ntfy)")).toBe("true");
  expect(await isOn("Flaky feed · alpha")).toBe("false");
  expect(await isOn("Background helper · daily")).toBe("false");

  await row("On this computer").getByRole("switch").click();
  await row("On this computer").getByText("No reminders on this computer").waitFor();
  expect(await isOn("On this computer")).toBe("false");
  await row("On this computer").getByRole("switch").click();
  await row("On this computer")
    .getByText(/^On while Sowuu/)
    .waitFor();
  expect(await isOn("On this computer")).toBe("true");
});

test("folds Extensions into General and hides empty owned pages from sidebar, ⌘K and Settings until content exists", async () => {
  // Four Settings tabs: Automatic, Sync, This device, General (no separate Extensions tab).
  const tabs = await page.getByRole("tab").allTextContents();
  expect(tabs.map((x) => x.trim())).toEqual(["Automatic", "Sync", "This device", "General"]);

  // Per-device helper extension (Agent providers) is directly configurable under This device.
  await page.getByRole("tab", { name: "This device", exact: true }).click();
  await row("Agent providers").getByRole("button", { name: "Settings" }).waitFor();

  // Board is absent from sidebar, Settings, and ⌘K while there are zero tasks.
  expect(await sidebar("Board").count()).toBe(0);
  await page.getByRole("tab", { name: "General", exact: true }).click();
  await page.locator("summary", { hasText: "Built-in extensions" }).click();
  expect(await row("Projects and tasks").getByRole("button", { name: "Open Board" }).count()).toBe(
    0,
  );
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog");
  await palette.getByRole("combobox").fill("Board");
  expect(await palette.getByRole("option", { name: "Board" }).count()).toBe(0);
  await page.keyboard.press("Escape");

  // Once a task exists, Board appears in sidebar, ⌘K, and Settings.
  await demo.cli(
    "desk",
    "run",
    join(demo.root("desk"), "skills/todo/scripts/add.ts"),
    "--title=First task",
  );
  await sidebar("Board").waitFor();
  await row("Projects and tasks").getByRole("button", { name: "Open Board" }).waitFor();
  await page.keyboard.press("ControlOrMeta+k");
  await palette.getByRole("combobox").fill("Board");
  await palette.getByRole("option", { name: "Board" }).click();
  await page.getByLabel("Add a task").waitFor();
});

test("turning off extensions one by one and all together leaves no unavailable offers", async () => {
  const empty = new Demo();
  try {
    await empty.cli("solo", "init", "--root", empty.root("solo"), "--name", "Solo");
    const { page: p } = await empty.open("solo");
    p.setDefaultTimeout(process.env.CI ? 20_000 : 8000);
    await p.getByText("Nothing here yet").waitFor();
    // With agent-sessions enabled, Overview offers Conversations from the extension.
    await p.getByRole("button", { name: /Conversations/ }).waitFor();

    const allExts = [
      "agent-providers",
      "agent-sessions",
      "file-text",
      "kept",
      "ntfy",
      "personal-sources",
      "questions",
      "routines",
      "todo",
    ];
    for (const id of allExts) {
      await empty.cli("solo", "ext", "disable", id);
      if (id === "agent-sessions") {
        await eventually(async () =>
          expect(await p.getByRole("button", { name: /Conversations/ }).count()).toBe(0),
        );
      } else if (id === "questions") {
        await p.getByText("New and changed files appear here.").waitFor();
      } else if (id === "file-text") {
        expect(await empty.cli("solo", "skills", "context")).not.toContain(
          "Non-text files readable",
        );
      }
      await empty.cli("solo", "ext", "enable", id);
    }

    // Turning off every built-in extension removes all extension offers and Messages to you.
    for (const id of allExts) await empty.cli("solo", "ext", "disable", id);
    await p.getByText("New and changed files appear here.").waitFor();
    expect(await p.getByRole("button", { name: /Conversations/ }).count()).toBe(0);
    await p.keyboard.press("ControlOrMeta+k");
    expect(await p.getByRole("dialog").getByRole("option", { name: "Board" }).count()).toBe(0);
    await p.keyboard.press("Escape");
    await p.getByRole("navigation").getByRole("button", { name: "Settings" }).click();
    await p.getByRole("tab", { name: "Automatic", selected: true }).waitFor();
    await p.getByText("Nothing runs by itself yet").waitFor();
    expect(await p.getByRole("heading", { name: "Messages to you" }).count()).toBe(0);
    expect(await p.getByText("On this computer").count()).toBe(0);
    const context = await empty.cli("solo", "skills", "context");
    expect(context).not.toContain("Non-text files readable");
    expect(context).not.toContain("Skills for what is here");
  } finally {
    await empty.close();
  }
});

test("multi-device settings name the target computer, propose the asking device, and note idle devices", async () => {
  const pair = new Demo();
  try {
    const { url, token } = await pair.startServer();
    const prevTz = process.env.TZ;
    process.env.TZ = "UTC";
    await pair.cli("remote", "init", "--root", pair.root("remote"), "--name", "remote-box");
    await pair.cli("remote", "connect", url, "--token", token);
    const invite = await pair.cli("remote", "invite");
    pair.write(
      "remote",
      "personal/note/wish/index.md",
      "---\ntitle: Morning check\n---\nCheck the inbox.\n",
    );
    await pair.cli("remote", "scan");
    await pair.cli(
      "remote",
      "auto",
      "add",
      "routines/routine",
      "wish=sowuu://personal/note/wish",
      "at=08:00",
    );
    const mailerName = process.platform === "win32" ? "bureau-mailer.cmd" : "bureau-mailer";
    const mailer = join(pair.dir, "remote/bin", mailerName);
    fs.mkdirSync(join(pair.dir, "remote/bin"), { recursive: true });
    fs.writeFileSync(
      mailer,
      process.platform === "win32" ? "@echo ok\r\n" : "#!/bin/sh\necho ok\n",
      { mode: 0o755 },
    );
    const askScript = join(pair.root("remote"), "skills/questions/scripts/ask.ts");
    await pair.cli(
      "remote",
      "run",
      askScript,
      "--title",
      "Send quote to Karin?",
      "--step-words",
      "Send quote",
      "--step-with",
      mailer,
      "--step-text",
      "Hi Karin",
      "--otherwise",
      "Hold until Monday.",
      "--next",
      "Update job note.",
    );
    await pair.cli(
      "remote",
      "run",
      askScript,
      "--title",
      "Log follow-up task?",
      "--step-words",
      "Add task",
      "--step-script",
      "todo/scripts/add.ts",
      "--step-input",
      JSON.stringify({ title: "Follow up with Karin" }),
      "--otherwise",
      "No task is added.",
    );
    await pair.cli("remote", "sync");
    if (prevTz === undefined) delete process.env.TZ;
    else process.env.TZ = prevTz;

    await pair.cli("laptop", "join", "--root", pair.root("laptop"), "--name", "Laptop", invite);
    await pair.cli("laptop", "sync");

    const { page: p } = await pair.open("laptop");
    p.setDefaultTimeout(process.env.CI ? 20_000 : 10_000);
    // Remote cards name remote-box in the visible program line and before the path, and offer to turn on go-on for remote-box directly.
    const qCard = p.getByRole("article", { name: "Send quote to Karin?" });
    await qCard.getByText(`with ${mailerName} on remote-box`, { exact: true }).waitFor();
    await qCard.getByText(`remote-box · ${mailer}`, { exact: true }).waitFor();
    await qCard.getByRole("button", { name: "Turn on for remote-box" }).waitFor();
    await p.getByRole("button", { name: /Log follow-up task\?/ }).click();
    const sCard = p.getByRole("article", { name: "Log follow-up task?" });
    await sCard.getByText("with add.ts of todo on remote-box", { exact: true }).waitFor();
    await sCard.getByText("remote-box · todo/scripts/add.ts", { exact: true }).waitFor();

    // Settings -> Automatic -> Add go-on proposes remote-box (the asking device), not Laptop.
    await p.getByRole("navigation").getByRole("button", { name: "Settings" }).click();
    await p.getByRole("tab", { name: "Automatic", selected: true }).waitFor();
    const goOnAdd = p.getByRole("button", {
      name: "Add Let my agent go on from answers",
      exact: true,
    });
    await goOnAdd.click();
    const dlg = p.getByRole("dialog");
    expect(await dlg.getByRole("checkbox", { name: /remote-box/ }).isChecked()).toBe(true);
    expect(await dlg.getByRole("checkbox", { name: /Laptop/ }).isChecked()).toBe(false);

    // Explicitly assigning go-on to Laptop surfaces that it goes on with nothing.
    await dlg.getByRole("checkbox", { name: /remote-box/ }).uncheck();
    await dlg.getByRole("checkbox", { name: /Laptop/ }).check();
    await dlg.getByRole("button", { name: "Add", exact: true }).click();
    await dlg.waitFor({ state: "detached" });
    await p.getByText(/Nothing to go on with here\. What waits comes from remote-box\./).waitFor();

    // Routine settings name remote-box (and its timezone if different from here).
    await p
      .locator("div.flex.items-center")
      .filter({ hasText: /Morning check/ })
      .getByRole("button", { name: "More actions" })
      .last()
      .click();
    await p.locator("[popover]:popover-open").getByRole("menuitem", { name: "Settings…" }).click();
    await p
      .getByRole("dialog")
      .getByText(/Time on remote-box/)
      .waitFor();
    await p.keyboard.press("Escape");
    await p.getByRole("dialog").waitFor({ state: "detached" });
  } finally {
    await pair.close();
  }
});

test("Automatic shows Pause automatic runs whenever reminders can fire, even with no sources", async () => {
  const solo = new Demo();
  try {
    await solo.cli("solo", "init", "--root", solo.root("solo"), "--name", "Solo");
    solo.write("solo", "personal/note/a/index.md", "# A\n");
    await solo.cli("solo", "scan");
    const { page: p } = await solo.open("solo");
    await p.getByRole("navigation").getByRole("button", { name: "Settings" }).click();
    await p.getByRole("tab", { name: "Automatic", selected: true }).waitFor();
    expect(await p.getByRole("button", { name: "Pause automatic runs" }).count()).toBe(0);
    await solo.cli("solo", "auto", "notify", "note", "--for", "urgent notes");
    await p.getByRole("button", { name: "Pause automatic runs" }).waitFor();
    await solo.cli("solo", "auto", "notify", "note", "--off");
    await p.getByRole("button", { name: "Pause automatic runs" }).waitFor({ state: "detached" });
  } finally {
    await solo.close();
  }
});

test("Automatic shows local permissions with one-step Take back, reports describe failures, and names gone devices", async () => {
  const local = new Demo();
  try {
    await local.cli("desk", "init", "--root", local.root("desk"), "--name", "Desk");
    const extDir = join(local.dir, "ext-local");
    const failDescribe = join(local.dir, "fail-describe");
    fs.mkdirSync(join(extDir, "src"), { recursive: true });
    fs.writeFileSync(
      join(extDir, "package.json"),
      JSON.stringify({
        name: "local-demo",
        version: "1.0.0",
        sowuu: {
          title: "Local demo",
          api: 1,
          collector: "./src/index.ts",
          owns: ["demo-item"],
        },
      }),
    );
    fs.writeFileSync(
      join(extDir, "src/index.ts"),
      `import * as fs from "node:fs";
import { join } from "node:path";
import { defineCollector } from "@sowuu/sdk";
export default defineCollector((ctx) => {
  ctx.source({
    id: "tool", title: "Harbour tool", interval: 3600, relation: "followed", writes: "demo-item",
    changes: async () => ({ items: [] }),
    fetch: async () => null,
    local: {
      async describe() {
        if (fs.existsSync(${JSON.stringify(failDescribe)})) throw new Error("boom");
        const f = join(await ctx.localDir(), "allow.txt");
        return fs.existsSync(f) ? [fs.readFileSync(f, "utf8").trim()] : [];
      },
      async forget() {
        fs.rmSync(join(await ctx.localDir(), "allow.txt"), { force: true });
      },
    },
  });
});`,
    );
    await local.cli("desk", "ext", "add", extDir, "--yes");
    await local.cli("desk", "auto", "add", "local-demo/tool");
    const dataDir = join(
      fs.realpathSync.native(local.home("desk")),
      "extension-data",
      "local-demo",
    );
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(
      join(dataDir, "allow.txt"),
      "/usr/local/bin/harbour · https://harbour.example",
    );

    // Also create a gone-device subscription (like a disconnected old iPad).
    await local.cli("desk", "daemon", "stop");
    const { Core } = await import("@sowuu/core/core");
    const core = new Core(local.home("desk"));
    core.store.put(
      "personal/system/device/old-ipad",
      {
        "index.md":
          "---\nname: Old Workshop iPad\nplatform: darwin\nversion: 0.9.2\nleft: false\n---\n",
      },
      { kind: "system" },
    );
    core.store.put(
      "personal/system/subscription/sub-gone",
      {
        "index.md": [
          "---",
          "extension: kept",
          "source: pages",
          "params: {}",
          "devices:",
          "  - old-ipad",
          "except: []",
          "leaving: []",
          "interval: 3600",
          "relation: followed",
          "enabled: true",
          "---",
          "",
        ].join("\n"),
      },
      { kind: "system" },
    );
    await core.stop();

    const { page: p } = await local.open("desk");
    p.setDefaultTimeout(process.env.CI ? 20_000 : 8000);
    await p.getByRole("navigation").getByRole("button", { name: "Settings" }).click();
    await p.getByRole("tab", { name: "Automatic", selected: true }).waitFor();

    // Local permission line + Take back button + confirmation dialog.
    const toolRow = p.locator("div.min-h-14").filter({ has: p.getByText("Harbour tool") });
    await toolRow.getByText("/usr/local/bin/harbour · https://harbour.example").waitFor();
    expect(
      await toolRow.getByRole("switch", { name: "Turned on" }).getAttribute("aria-checked"),
    ).toBe("true");
    await toolRow.getByRole("button", { name: "Take back" }).click();
    const dlg = p.getByRole("dialog");
    await dlg
      .getByText(
        /Future checks on this device will not use this until you allow it again, and this turns it off\./,
      )
      .waitFor();
    await dlg.getByRole("button", { name: "Take back" }).click();
    await dlg.waitFor({ state: "detached" });
    await toolRow
      .getByText("/usr/local/bin/harbour · https://harbour.example")
      .waitFor({ state: "detached" });
    expect(await toolRow.getByRole("button", { name: "Take back" }).count()).toBe(0);
    await toolRow.getByText(/^Paused/).waitFor();
    expect(
      await toolRow.getByRole("switch", { name: "Turned on" }).getAttribute("aria-checked"),
    ).toBe("false");

    // When describe fails, Automatic shows the plain fallback line instead of nothing.
    fs.writeFileSync(failDescribe, "1");
    await p.getByRole("tab", { name: "General", exact: true }).click();
    await p.getByRole("tab", { name: "Automatic", exact: true }).click();
    await toolRow.getByText("Could not check what it may use here").waitFor();

    // Gone-device row names Old Workshop iPad and offers Collect here.
    const goneRow = p.locator("div.min-h-14").filter({ has: p.getByText("Saved copies") });
    await goneRow
      .getByText("Old Workshop iPad is gone. Collect on this device, or remove it.")
      .waitFor();
    await goneRow.getByRole("button", { name: "Collect here" }).click();
    await goneRow
      .getByText("Old Workshop iPad is gone. Collect on this device, or remove it.")
      .waitFor({ state: "detached" });
  } finally {
    await local.close();
  }
});
