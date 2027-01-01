import * as fs from "node:fs";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import {
  NOT_RESPONDING,
  NOT_RUNNING,
  NOTICES,
  notSaved,
  PROBLEMS,
  REASONS,
  ROLES,
  TROUBLES,
} from "@sowuu/core/messages";
import { KNOWN } from "../../../extensions/agent-sessions/src/known.ts";
import { inWindow, syncProblem, translateError } from "../src/renderer/wording.ts";
import zh from "../src/renderer/zh.ts";

const DIR = join(import.meta.dirname, "../src");

test("every text in the window has a Chinese translation", () => {
  const used = new Set<string>();
  const files = ["renderer", "main"].flatMap((part) =>
    fs.globSync(join(DIR, part, "*.{svelte,ts}")),
  );
  for (const file of files) {
    const source = fs.readFileSync(file, "utf8");
    for (const [, text] of source.matchAll(/\bt\(\s*"((?:[^"\\]|\\.)*)"/g)) used.add(text!);
  }
  expect(used.size).toBeGreaterThan(100);
  expect([...used].filter((text) => !(text in zh))).toEqual([]);
});

test("a date that is over does not read like one that is ahead, and deadlines use one word", () => {
  expect(zh["Ended {time}"]).not.toBe(zh["Until {time}"]);
  for (const key of [
    "Due {time}",
    "Overdue since {time}",
    "Until {time}",
    "Ended {time}",
  ] as const) {
    expect(zh[key], key).toContain("截止");
    expect(zh[key], key).not.toMatch(/原定|最晚/);
  }
});

test("Chinese translations use one kind of quotation marks throughout", () => {
  const mixed = Object.entries(zh).filter(([, value]) => /[「」『』]/.test(value));
  expect(mixed).toEqual([]);
  const extensions = join(import.meta.dirname, "../../../extensions");
  for (const name of fs.readdirSync(extensions)) {
    const texts = JSON.parse(fs.readFileSync(join(extensions, name, "zh.json"), "utf8")) as Record<
      string,
      string
    >;
    expect(
      Object.entries(texts).filter(([, value]) => /[「」『』]/.test(value)),
      name,
    ).toEqual([]);
  }
});

test("every problem and notice of the core has a Chinese translation", () => {
  const texts = [
    NOT_RUNNING,
    NOT_RESPONDING,
    ...Object.values(PROBLEMS).map(inWindow),
    ...Object.values(NOTICES),
    ...Object.values(TROUBLES),
    ...Object.values(ROLES).flatMap((role) => Object.values(role)),
    ...Object.values(REASONS).map(notSaved),
  ];
  expect(texts.filter((text) => !(text in zh))).toEqual([]);
});

test("the extensions that come with Sowuu bring their own", () => {
  const extensions = join(import.meta.dirname, "../../../extensions");
  const ui = join(import.meta.dirname, "../../../packages/ui/src/i18n.svelte.ts");
  const [, dictionary = ""] = /\? \{(.*?)\n {6}\}/s.exec(fs.readFileSync(ui, "utf8")) ?? [];
  const shared = [...dictionary.matchAll(/^ +(?:"(.+?)"|(\w+)): "/gm)].map((m) => m[1] ?? m[2]!);
  expect(shared).toContain("Undo");
  for (const name of fs.readdirSync(extensions)) {
    const dir = join(extensions, name);
    const texts = JSON.parse(fs.readFileSync(join(dir, "zh.json"), "utf8")) as object;
    const { sowuu } = JSON.parse(fs.readFileSync(join(dir, "package.json"), "utf8"));
    /** What its pages say themselves. They have no access to the texts of the app. */
    const own = new Set<string>();
    const used = new Set<string>([sowuu.title, sowuu.description]);
    for (const file of fs.readdirSync(join(dir, "src"))) {
      const source = fs.readFileSync(join(dir, "src", file), "utf8");
      const said = source.matchAll(/\bt\(\s*["']((?:[^"'\\]|\\.)*)["']/g);
      for (const [, text] of said) own.add(text!);
      const described = /\b(?:title|plural|label|description|message|setup): "((?:[^"\\]|\\.)*)"/g;
      for (const [, text] of source.matchAll(described)) used.add(text!);
    }
    const names: string[] = Object.values(KNOWN).map(({ title }) => title);
    if (name === "agent-sessions") {
      expect(sowuu.title).toBe("Conversations");
      expect(texts).toMatchObject({ Conversation: "对话", Conversations: "对话" });
      for (const title of names)
        used.add(`Your ${title} conversations, searchable from every device and agent`);
    }
    const missing = [...used].filter((x) => !(x in texts) && !(x in zh) && !names.includes(x));
    expect(missing, name).toEqual([]);
    expect(
      [...own].filter((x) => !(x in texts) && !shared.includes(x)),
      name,
    ).toEqual([]);
  }
});

test("core and sync failure reasons translate into Chinese, including patterned ones", () => {
  const tr = (text: string, values: Record<string, string | number> = {}) =>
    ((zh as Record<string, string>)[text] ?? text).replace(/\{(\w+)\}/g, (_, k: string) =>
      String(values[k] ?? ""),
    );
  const samples = [
    "The connection went silent",
    "Wrong access token",
    "This code is wrong, expired or already used",
    "The server disk is full",
    "Sowuu's background process is not responding.",
    "This installation has expired. Start again.",
    "Built-in extensions can only be turned off",
    "No such entry",
    "This is paused",
    "Watching failed: The extension's process stopped",
    'The extension "todo" is not ready: It is starting',
    'The extension "todo" is still starting after 30 seconds. Try again shortly.',
    "Extensions are still starting after 30 seconds. Try again shortly.",
    'The extension "Tasks" is not ready on this device: The extension is turned off',
    '"topic" is required',
    "Not a valid extension source: bad source",
    'This device cannot do it: The extension "kept" is not ready: It is starting',
    "https://sync.example answered 502. Try again shortly, or check the server.",
  ];
  for (const sample of samples) {
    const out = translateError(sample, tr);
    expect(out, sample).not.toBe(sample);
    expect(out, sample).toMatch(/[\u4e00-\u9fff]/);
  }
});

test("uses one word for conversations in English and Chinese UI text", () => {
  expect(Object.keys(zh).filter((key) => /\bsessions?\b/i.test(key))).toEqual([]);
  expect(Object.entries(zh).filter(([, value]) => /会话|Agent 对话/.test(value))).toEqual([]);
  const texts = JSON.parse(
    fs.readFileSync(
      join(import.meta.dirname, "../../../extensions/agent-sessions/zh.json"),
      "utf8",
    ),
  ) as Record<string, string>;
  expect(Object.entries(texts).filter(([, value]) => /会话|Agent 对话/.test(value))).toEqual([]);
});

test("uses one word per concept across app and built-in extensions", () => {
  expect("Pause all" in zh).toBe(false);
  expect("Seen" in zh).toBe(false);
  expect("Open" in zh).toBe(false);
  expect(zh.Show).toBe("查看");
  expect(zh["Turn off"]).toBe("停用");
  expect(zh["Mute {kind}"]).not.toContain("关闭");
  expect(Object.entries(zh).filter(([, v]) => /采集|导入|智能体|全部暂停/.test(v))).toEqual([]);
  // Background work, reminders, mirror mode, folder name, and errors each use one word.
  const backgroundAliases = /自动处理|自动继续|后台运行|后台工作|后台处理|自动接手/;
  const reminderAliases =
    /发给你的消息|手机消息|电脑通知|测试消息|发过消息|往那里发消息|通知服务|也通知|发出通知|通知已暂停|消息设置|消息显示|消息里的数字|确认的消息|未接收消息/;
  const otherAliases = /镜像|上下文目录|内容目录|出问题|遇到问题/;
  expect(
    Object.entries(zh).filter(([, v]) => backgroundAliases.test(v)),
    "background aliases in zh.ts",
  ).toEqual([]);
  expect(
    Object.entries(zh).filter(([, v]) => reminderAliases.test(v)),
    "reminder aliases in zh.ts",
  ).toEqual([]);
  expect(
    Object.entries(zh).filter(([, v]) => otherAliases.test(v)),
    "mirror/folder/problem aliases in zh.ts",
  ).toEqual([]);
  expect(Object.keys(zh).filter((k) => /\bonly mirrors\b/i.test(k))).toEqual([]);
  // First-ten-minutes screens use everyday wording instead of programmer jargon.
  expect("Context directory" in zh).toBe(false);
  expect("Mirror" in zh).toBe(false);
  expect("Read RULES.md first." in zh).toBe(false);
  expect(zh["Through a server of your own that only sees encrypted content."]).not.toContain(
    "密文",
  );
  expect(
    Object.entries(zh).filter(([, v]) =>
      /[\u4e00-\u9fff]\{(?:time|duration|n|seconds)\}|\{(?:time|duration|n|seconds)\}[\u4e00-\u9fff]/.test(
        v,
      ),
    ),
    "missing space around time or number in zh.ts",
  ).toEqual([]);
  expect(zh["Sowuu folder"]).toBe("Sowuu 文件夹");
  expect(zh["Read-only copy"]).toBe("只读副本");
  expect(zh["Messages to you"]).toBe("提醒");
  expect(zh["Desktop reminder"]).toBe("电脑提醒");
  const extensions = join(import.meta.dirname, "../../../extensions");
  for (const name of fs.readdirSync(extensions)) {
    const texts = JSON.parse(fs.readFileSync(join(extensions, name, "zh.json"), "utf8")) as Record<
      string,
      string
    >;
    expect(
      Object.entries(texts).filter(([, v]) => /采集|导入|智能体|没有 agent/.test(v)),
      name,
    ).toEqual([]);
    expect(
      Object.entries(texts).filter(
        ([, v]) => backgroundAliases.test(v) || reminderAliases.test(v) || otherAliases.test(v),
      ),
      name,
    ).toEqual([]);
    if (name === "agent-sessions") {
      expect(texts.Folders).toBe("文件夹");
      expect("Projects" in texts).toBe(false);
    }
    if (name === "ntfy") {
      expect(texts["Messages to your phone"]).toBe("手机提醒");
    }
  }
});

test("syncProblem distinguishes server and access errors from unreachable network failures", () => {
  expect(syncProblem({ state: "idle", error: null })).toBeNull();
  expect(syncProblem({ state: "offline", error: "ECONNREFUSED" })).toBeNull();
  expect(syncProblem({ state: "offline", error: "Could not reach the server" })).toBeNull();
  expect(syncProblem({ state: "offline", error: "The connection closed unexpectedly" })).toBeNull();
  expect(syncProblem({ state: "offline", error: "The server did not answer in time" })).toBeNull();
  expect(
    syncProblem({ state: "offline", error: "No server answers at this address: fetch failed" }),
  ).toBeNull();
  expect(syncProblem({ state: "offline", error: "The connection went silent" })).toBeNull();
  for (const status of [429, 502, 503, 504]) {
    expect(
      syncProblem({
        state: "offline",
        error: `https://sync.example answered ${status}. Try again shortly, or check the server.`,
      }),
    ).toBeNull();
  }
  expect(
    syncProblem({
      state: "offline",
      error: "https://sync.example answered 507. Try again shortly, or check the server.",
    }),
  ).toBe("https://sync.example answered 507. Try again shortly, or check the server.");
  expect(syncProblem({ state: "offline", error: "The server disk is full" })).toBe(
    "The server disk is full",
  );
  expect(syncProblem({ state: "offline", error: "This device has no access" })).toBe(
    "This device has no access",
  );
});
