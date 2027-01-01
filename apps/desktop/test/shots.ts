/** Takes pictures of every screen: `node apps/desktop/test/shots.ts <directory> [language] [dark]` */
import * as fs from "node:fs";
import { join } from "node:path";
import { writeBees } from "./bees.ts";
import { Demo } from "./demo.ts";
import { MILL_URI, writeFolder } from "./folder.ts";
import { writeMail } from "./mail.ts";
import { WORDS_LINK, writeSessions, writeWords } from "./sessions.ts";
import { writeWeather } from "./weather.ts";

const [out = "shots", language = "en", dark] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const demo = new Demo();
const zh = language.startsWith("zh");

try {
  const { url, token } = await demo.startServer();
  const { page } = await demo.open("MacBook", { language, dark: dark === "dark" });
  page.setDefaultTimeout(8000);
  page.on("console", (m) => m.type() === "error" && console.log("console:", m.text()));
  page.on("pageerror", (e) => console.log("pageerror:", e.message));
  const shot = async (name: string) => {
    await page.waitForTimeout(350);
    await page.screenshot({ path: join(out, `${name}.png`) });
  };
  await page.getByRole("tab").first().waitFor();
  await shot("01-welcome");
  await page.getByRole("tab").nth(1).click();
  await shot("02-welcome-join");
  await page.getByRole("tab").first().click();
  await page.locator("input").nth(0).fill(demo.root("MacBook"));
  await page.locator("input").nth(1).fill("MacBook");
  await page.locator("button[type=submit]").click();
  await page.getByRole("navigation").waitFor();
  await page.waitForTimeout(1200);
  await shot("03-empty");

  const cli = (...args: string[]) => demo.cli("MacBook", ...args);
  await cli("connect", url, "--token", token);
  const { invite } = JSON.parse(await cli("--json", "invite")) as { invite: string };
  await demo.cli("devbox", "join", invite, "--root", demo.root("devbox"), "--name", "Dev Box");
  const todo = (script: string, input: Record<string, string>) =>
    cli(
      "run",
      join(demo.root("MacBook"), `skills/todo/scripts/${script}.ts`),
      ...Object.entries(input).map(([name, value]) => `--${name}=${value}`),
    );
  const create = (title: string, input: Record<string, string>) => todo("add", { title, ...input });
  const project = await todo("add-project", { title: "Sowuu" });
  const first = await create(
    zh ? "冲突时保留两份，并提示用户合并" : "Keep both copies on conflict and ask the user",
    {
      project,
      due: "2026-12-30",
      tags: "sync",
      description: zh
        ? "两台离线设备修改了同一行时，不能丢掉任何一方。\n\n- 正文按行合并\n- 合不了就保留两份\n\n参考 [设计说明](sowuu://personal/note/design)。"
        : "When two offline devices change the same line, neither edit may be lost.\n\n- Merge the text line by line\n- Keep both copies if that fails\n\nSee the [design note](sowuu://personal/note/design).",
    },
  );
  await create(zh ? "服务器支持 S3 存储" : "Store encrypted blobs in S3", { project });
  const third = await create(
    zh ? "给 Linux 设备写安装说明" : "Write install notes for Linux devices",
    {
      due: "2026-12-20",
    },
  );
  const fourth = await create(zh ? "选定应用图标" : "Choose an application icon", {});
  await todo("claim", { task: first });
  const text = zh
    ? "已确认：删除副本目录即视为解决。"
    : "Confirmed: deleting the copy resolves it.";
  await todo("note", { task: first, text });
  await todo("done", { task: fourth });
  await todo("done", { task: third });
  await todo("reopen", { task: third });
  demo.write(
    "MacBook",
    "personal/note/design/index.md",
    zh
      ? '# 同步设计说明\n\n服务器只保存密文，每个资源只有一个当前版本。\n\n## 提交\n\n设备提交时带上自己看到的版本。服务器发现已过期就拒绝，设备合并后重试。\n\n```ts\nconst result = await commit({ base, revision });\nif (result === "behind") await merge();\n```\n\n| 情况 | 结果 |\n| --- | --- |\n| 改了不同的行 | 自动合并 |\n| 改了同一行 | 保留两份 |\n\n> 时钟不参与判断，设备时间不准也不会丢内容。\n\n![示意图](files/flow.svg)\n'
      : '# Sync design\n\nThe server stores only ciphertext and one current version of each resource.\n\n## Commit\n\nA device sends the version it has seen. If that is stale, the server refuses, and the device merges and tries again.\n\n```ts\nconst result = await commit({ base, revision });\nif (result === "behind") await merge();\n```\n\n| Case | Result |\n| --- | --- |\n| Different lines changed | Merged |\n| Same line changed | Both kept |\n\n> Clocks play no part, so a wrong clock cannot lose content.\n\n![Flow](files/flow.svg)\n',
  );
  demo.write(
    "MacBook",
    "personal/note/design/files/flow.svg",
    `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="90"><g fill="none" stroke="#17694c" stroke-width="2"><rect x="5" y="25" width="110" height="40" rx="6"/><rect x="185" y="25" width="110" height="40" rx="6"/><rect x="365" y="25" width="110" height="40" rx="6"/><path d="M115 45h70M295 45h70"/></g></svg>`,
  );
  const written =
    writeSessions(demo.sessions("MacBook"), zh) +
    writeWords(demo.sessions("MacBook"), "sowuu://personal/note/design", zh);
  const sessions = JSON.parse(
    await cli("--json", "sub", "add", "agent-sessions/claude-code", "keepOriginal=false"),
  ) as { id: string };
  const started = Date.now();
  while (
    JSON.parse(await cli("--json", "ls", "agent-session", "--limit", "5000")).length < written
  ) {
    if (Date.now() - started > 60_000) throw new Error("The sessions were not imported");
    await page.waitForTimeout(200);
  }
  console.log(`${written} sessions imported in ${Date.now() - started} ms`);
  await page.mouse.move(0, 0);
  await shot("04-home");
  await demo.cli("devbox", "daemon", "stop");
  await page.getByRole("button", { name: zh ? "暂停自动运行" : "Pause automatic runs" }).click();
  await page.getByText(zh ? /尚未确认/ : /No confirmation yet/).waitFor();
  await shot("04-paused");
  await demo.cli("devbox", "sync");
  await page.getByText(zh ? /均已确认暂停/ : /All known devices have confirmed/).waitFor();
  await shot("04-confirmed");
  await page.getByRole("button", { name: zh ? "恢复自动运行" : "Resume" }).click();
  await page.getByRole("button", { name: zh ? "暂停自动运行" : "Pause automatic runs" }).waitFor();
  await page.keyboard.press("ControlOrMeta+k");
  await shot("04-palette");
  await page
    .getByRole("dialog")
    .getByRole("combobox")
    .fill(zh ? "备份" : "backup");
  await shot("04-palette-search");
  await page.keyboard.press("Escape");
  const sidebar = page.getByRole("navigation");
  await sidebar.getByRole("button", { name: zh ? "全部" : "Everything" }).click();
  await page
    .getByRole("option", { name: zh ? /竞态/ : /race when/ })
    .first()
    .click();
  await shot("04-session");
  await page
    .getByLabel(zh ? "在“全部”中搜索" : "Search in Everything")
    .fill(zh ? "同步设计" : "sync design");
  await page.getByRole("option", { name: zh ? /同步设计说明/ : /Sync design/ }).click();
  await page.keyboard.press("Escape");
  await page.getByLabel(zh ? "在“全部”中搜索" : "Search in Everything").fill("");
  await shot("04-reader");
  const wrote = page.getByRole("heading", { name: zh ? /^你谈到/ : /^What you wrote/ });
  await wrote.scrollIntoViewIfNeeded();
  await page.locator("main:visible").evaluate((node) => node.scrollTo(0, node.scrollHeight));
  await shot("04-wrote");
  await page
    .getByRole("button", { name: zh ? "显示全文" : "Show all of it" })
    .first()
    .click();
  await wrote.evaluate((node) => node.scrollIntoView({ block: "center" }));
  await shot("04-wrote-all");
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("dialog").getByRole("combobox").fill(WORDS_LINK);
  await page.getByRole("dialog").getByRole("option").first().waitFor();
  await shot("04-palette-link");
  await page.keyboard.press("Enter");
  await page.getByText(zh ? /只剩下你输入/ : /^Only what you typed/).waitFor();
  await shot("04-only-typed");
  await page.getByRole("option", { name: zh ? /保留两份/ : /Keep both/ }).click();
  await shot("05-task");
  await page.getByRole("main").getByRole("link", { name: "Sowuu" }).click();
  await page.getByRole("heading", { name: "Sowuu", level: 1 }).waitFor();
  await shot("05-project");
  await sidebar.getByRole("button", { name: zh ? /^任务/ : /^Tasks/ }).click();
  await page.getByRole("button", { name: zh ? "新建任务" : "New Task" }).click();
  await page
    .getByRole("dialog")
    .getByLabel(zh ? "项目" : "Project")
    .selectOption({ label: "Sowuu" });
  await shot("05-new-task");
  await page
    .getByRole("dialog")
    .getByLabel(zh ? "项目" : "Project")
    .selectOption({ label: zh ? "新建项目…" : "New Project…" });
  await shot("05-new-project");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await sidebar
    .getByRole("button", { name: zh ? "看板" : "Board", exact: true })
    .first()
    .click();
  await shot("06-board");

  // The same line changes on both devices while one is offline.
  const arrived = join(demo.root("devbox"), "personal/note/design/index.md");
  for (let n = 0; n < 80 && !fs.existsSync(arrived); n++) await page.waitForTimeout(100);
  await demo.cli("devbox", "daemon", "stop");
  demo.write(
    "MacBook",
    "personal/note/design/index.md",
    demo
      .read("MacBook", "personal/note/design/index.md")
      .replace(/^# .*/, zh ? "# 同步设计" : "# How sync works"),
  );
  await page.waitForTimeout(1500);
  demo.write(
    "devbox",
    "personal/note/design/index.md",
    demo
      .read("devbox", "personal/note/design/index.md")
      .replace(/^# .*/, zh ? "# 多设备同步" : "# Sync between devices"),
  );
  await demo.cli("devbox", "status");
  await page.waitForTimeout(2500);
  await sidebar.getByRole("button", { name: zh ? "全部" : "Everything" }).click();
  await page.getByRole("option").first().click();
  await shot("07-conflict");
  await page.getByRole("button", { name: zh ? "更多" : "More", exact: true }).click();
  await shot("08-menu");
  await page.getByRole("menuitem", { name: zh ? "历史版本" : "Versions" }).click();
  await shot("09-versions");
  await page.keyboard.press("Escape");
  await page
    .getByLabel(zh ? "在“全部”中搜索" : "Search in Everything")
    .fill(zh ? "设备" : "device");
  await shot("10-search");
  await sidebar.getByRole("button", { name: zh ? "设置" : "Settings" }).click();
  for (const [i, name] of ["automatic", "sync", "device", "general"].entries()) {
    await page.getByRole("tab").nth(i).click();
    await shot(`12-${name}`);
  }
  await page.getByRole("tab").nth(2).click();
  fs.mkdirSync(join(demo.dir, "MacBook", "codex"), { recursive: true });
  await page.getByRole("button", { name: zh ? "选择页面…" : "Choose a page…" }).click();
  await shot("12-let-know");
  await page.getByRole("dialog").locator("button[type=submit]").click();
  await page
    .getByText(zh ? "下次对话生效" : "Ready for the next conversation", { exact: true })
    .first()
    .waitFor();
  await shot("12-known");
  demo.write(
    "MacBook",
    "personal/note/me/index.md",
    zh ? "# 关于我\n\n请用中文回答，尽量简短。\n" : "# About me\n\nShort answers, please.\n",
  );
  await page.waitForTimeout(1500);
  await sidebar
    .getByRole("button", { name: zh ? "概览" : "Overview" })
    .first()
    .click();
  await shot("12-known-change");
  await page.getByRole("button", { name: zh ? "知道了" : "Seen", exact: true }).click();
  await sidebar.getByRole("button", { name: zh ? "设置" : "Settings" }).click();

  // The other device has a login that this one lacks, and then loses it.
  const mail = writeMail(demo.dir, zh);
  await cli("ext", "add", mail.source, "--yes");
  await page.getByRole("tab").nth(0).click();
  await page.getByText(zh ? "星标邮件" : "Starred messages").waitFor();
  await page
    .getByRole("button", { name: zh ? "添加" : "Add", exact: true })
    .last()
    .click();
  await page.getByRole("dialog").getByLabel("Dev Box").check();
  await page
    .getByRole("dialog")
    .getByLabel(/MacBook/)
    .uncheck();
  await shot("14-add-source");
  await page.getByRole("dialog").locator("button[type=submit]").click();
  await page.waitForTimeout(4000);
  await demo.cli("devbox", "auto", "run");
  await page.waitForTimeout(2500);
  await shot("15-sources-both");
  mail.logOut();
  // It fails, as it should.
  await demo.cli("devbox", "auto", "run").catch(() => {});
  await page.waitForTimeout(5000);
  await shot("15-sources-trouble");
  const more = page.getByRole("button", { name: zh ? "更多操作" : "More actions", exact: true });
  await more.last().click();
  await page.getByRole("menuitem", { name: zh ? "设置…" : "Settings…", exact: true }).click();
  await shot("15-choose-each");
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await more.first().click();
  await page.getByRole("menuitem", { name: zh ? "设置…" : "Settings…", exact: true }).click();
  await page.getByRole("dialog").getByLabel("Dev Box").uncheck();
  await page
    .getByRole("dialog")
    .getByLabel(/MacBook/)
    .check();
  await shot("15-choose-one");
  await page.getByRole("dialog").locator("button[type=submit]").click();
  await page.waitForTimeout(3000);
  await shot("15-handover");
  await page.getByRole("tab").nth(3).click();
  await shot("15-extensions");
  await page.getByPlaceholder("@me/sowuu-crm").fill(mail.source);
  await page.locator("form button[type=submit]").first().click();
  await page.getByRole("dialog").waitFor();
  await shot("15-install");
  await page.keyboard.press("Escape");
  await cli("ext", "add", writeWeather(demo.dir, zh).source, "--yes");
  await cli("auto", "add", "weather/reports", "city=lima");
  await page
    .getByRole("button", { name: zh ? "设置" : "Settings", exact: true })
    .last()
    .click();
  await page.getByRole("dialog").waitFor();
  await shot("16-extension-settings");
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await shot("16-extensions");
  await page.getByRole("tab").nth(0).click();
  await more.last().click();
  await page.getByRole("menuitem", { name: zh ? "设置…" : "Settings…", exact: true }).click();
  await page.getByRole("dialog").waitFor();
  await shot("16-source-settings");
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await shot("16-sources");
  await cli("auto", "set", sessions.id, "directory=/srv/claude/projects", "--for", "Dev Box");
  await more.first().click();
  await page.getByRole("menuitem", { name: zh ? "设置…" : "Settings…", exact: true }).click();
  await page.getByRole("dialog").waitFor();
  await shot("17-each-device");
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await shot("17-sources");
  await sidebar.getByRole("button", { name: zh ? "全部" : "Everything" }).click();
  await page
    .getByRole("option", { name: zh ? /竞态/ : /race when/ })
    .first()
    .click();
  await page.getByText(zh ? /个子 Agent 参与/ : /agents worked on this/).click();
  await page
    .getByText(zh ? "用测试重现竞态" : "Reproduce the race in a test", { exact: true })
    .click();
  await shot("17-session");
  await page.getByRole("button", { name: zh ? "更多" : "More", exact: true }).click();
  await page.getByRole("menuitem", { name: zh ? "删除" : "Delete", exact: true }).click();
  await sidebar.getByRole("button", { name: zh ? "已删除" : "Deleted" }).click();
  await page.getByRole("checkbox").first().check();
  await shot("18-deleted");
  await sidebar
    .getByRole("button", { name: zh ? /对话/ : /Conversations/ })
    .first()
    .click();
  await page.getByRole("tab", { name: zh ? "项目" : "Projects", exact: true }).click();
  await shot("18-projects");
  await page
    .getByRole("group", { name: zh ? "项目" : "Projects" })
    .getByRole("button")
    .nth(1)
    .click();
  await shot("18-project");
  await page.getByRole("button", { name: /^\/home\/me/ }).click();
  await page.getByRole("tab", { name: zh ? "全部" : "All", exact: true }).click();
  await page.getByLabel(zh ? "时间" : "Time", { exact: true }).selectOption({ index: 6 });
  await page.getByLabel(zh ? "开始日期" : "First day").fill("2026-06-01");
  const inList = page.locator("#list").getByRole("option");
  await inList.nth(1).locator("[data-check]").click();
  await inList.nth(4).click({ modifiers: ["Shift"] });
  await shot("18-list-chosen");
  await page.getByLabel(zh ? "时间" : "Time", { exact: true }).selectOption({ index: 0 });
  await page.getByRole("button", { name: zh ? /的操作$/ : /^Actions for/ }).click();
  await shot("18-list-menu");
  await page.getByRole("menuitem").click();
  await page.getByRole("dialog").waitFor();
  await shot("18-clear");
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await sidebar.getByRole("button", { name: zh ? "设置" : "Settings" }).click();
  await page.getByRole("tab").nth(0).click();
  await more.first().click();
  await page.getByRole("menuitem", { name: zh ? "移除" : "Remove", exact: true }).click();
  await page.getByRole("checkbox", { name: zh ? /同时删除/ : /Also delete/ }).check();
  await shot("18-remove-source");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: zh ? "取消" : "Cancel" })
    .click();
  await page.getByRole("tab").nth(2).click();
  await page.getByText(zh ? "搜索索引和记录" : "Search index and records").scrollIntoViewIfNeeded();
  await shot("18-storage");
  await sidebar.getByRole("button", { name: zh ? "设置" : "Settings" }).click();
  await page.getByRole("tab").nth(1).click();
  await shot("15-devices");
  await sidebar
    .getByRole("button", { name: zh ? "概览" : "Overview" })
    .first()
    .click();
  await shot("15-home-needs");

  // An appointment is cancelled and replaced, and a source fails once and then again.
  const bees = writeBees(demo.dir, zh);
  await cli("ext", "add", bees.source, "--yes");
  await cli("sub", "add", "bees/calendar");
  await cli("sub", "add", "bees/scale");
  await cli("sub", "run").catch(() => {});
  bees.replace();
  bees.weight(null);
  await cli("sub", "run").catch(() => {});
  await sidebar.getByRole("button", { name: /^visit/i }).click();
  await page.getByRole("option", { name: bees.cancelled }).click();
  await page.getByRole("heading", { name: bees.cancelled }).waitFor();
  await shot("19-gone");
  await page.keyboard.press("ControlOrMeta+k");
  await page
    .getByRole("dialog")
    .getByRole("combobox")
    .fill(zh ? "巡检" : "inspect");
  await shot("19-gone-palette");
  await page.keyboard.press("Escape");
  await sidebar.getByRole("button", { name: /^hive/i }).click();
  await page.getByRole("option").first().click();
  await shot("19-may-be-old");
  await sidebar.getByRole("button", { name: zh ? "设置" : "Settings" }).click();
  await page.getByRole("tab").nth(0).click();
  // It is also among the sources to add, further down.
  await page
    .getByText(zh ? "蜂箱秤" : "Hive scale", { exact: true })
    .first()
    .scrollIntoViewIfNeeded();
  await shot("19-failed-once");
  await cli("auto", "run").catch(() => {});
  await shot("19-failed-twice");
  await sidebar
    .getByRole("button", { name: zh ? "概览" : "Overview" })
    .first()
    .click();
  await shot("19-home");
  await sidebar.getByRole("button", { name: zh ? "设置" : "Settings" }).click();
  await page.getByRole("tab").nth(1).click();
  await page.getByRole("button", { name: zh ? "添加设备" : "Add a device" }).click();
  await shot("13-invite");
  await page.keyboard.press("Escape");

  // A resource that holds a whole directory, and one of its files.
  const folder = await writeFolder(demo, "MacBook", zh);
  const main = page.locator("main:visible");
  const versions = zh ? "历史版本" : "Versions";
  const mill = zh ? "溪边的水磨" : "The mill by the brook";
  const second = page.getByRole("dialog").getByRole("listitem").nth(1).getByRole("button");
  await sidebar.getByRole("button", { name: zh ? "全部" : "Everything" }).click();
  await page.getByRole("option", { name: mill }).click();
  await main.getByRole("heading", { name: mill }).waitFor();
  await shot("19-folder");
  await page.getByRole("button", { name: zh ? "更多" : "More", exact: true }).click();
  await page.getByRole("menuitem", { name: versions }).click();
  await shot("19-folder-versions");
  await page.getByRole("dialog").getByRole("button", { name: folder.gate, exact: true }).click();
  await shot("19-folder-versions-of-one");
  await page.keyboard.press("Escape");
  await main.getByRole("link", { name: folder.gateName }).first().click();
  await main.getByRole("heading", { name: folder.gateName }).waitFor();
  await main.getByRole("button", { name: versions }).click();
  await second.click();
  await shot("20-file-versions");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: zh ? "只恢复这个文件" : "Restore only this file" })
    .click();
  await shot("20-file");
  await main.getByRole("link", { name: zh ? "水轮图" : "drawing of the wheel" }).click();
  await shot("20-file-image");
  await main.getByRole("link", { name: mill }).click();
  await main.getByRole("link", { name: zh ? "木工" : "the carpenter" }).click();
  await shot("20-file-not-shown");
  await main.getByRole("link", { name: mill }).click();
  await main.getByRole("link", { name: zh ? "引水渠" : "race", exact: true }).click();
  fs.rmSync(join(demo.root("MacBook"), folder.dir, folder.race));
  await cli("history", MILL_URI);
  await main.getByRole("button", { name: zh ? "恢复这个文件" : "Bring back this file" }).waitFor();
  await shot("20-file-deleted");
} finally {
  await demo.close();
}
