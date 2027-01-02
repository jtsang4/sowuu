import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { dirname, join } from "node:path";

const TASKS: [english: string, chinese: string][] = [
  ["Fix the race when two devices upload the same chunk", "修复两台设备同时上传同一分块的竞态"],
  ["Make the import resume after a network failure", "导入在断网后能够继续"],
  ["Explain how the invoice totals are rounded", "解释发票合计的取整方式"],
  ["Move the settings page to the new form components", "把设置页迁移到新的表单组件"],
  ["Find out why the nightly backup takes four hours", "查明夜间备份为什么要四个小时"],
  ["Write a migration for the renamed customer column", "为改名的客户字段写数据迁移"],
  ["Review the retry policy of the payment client", "评审支付客户端的重试策略"],
  ["Plan a week in Lisbon with two rainy days", "规划里斯本一周行程，其中两天下雨"],
  ["Reduce the size of the Linux container image", "缩小 Linux 容器镜像"],
  ["Draft the announcement for the 2.0 release", "起草 2.0 版本的发布公告"],
  ["Compare three ways to store search indexes", "比较三种保存搜索索引的方式"],
  ["Translate the onboarding emails", "翻译新用户引导邮件"],
  ["Stop the flaky checkout test from failing", "解决结账测试时好时坏的问题"],
  ["Summarise what changed in the tax rules", "总结税务规则的变化"],
  ["Show the order history on the account page", "在账户页显示历史订单"],
  ["Replace the deprecated image library", "替换已弃用的图片处理库"],
  ["Check the heat pump quotes against each other", "对比几份热泵报价"],
  ["Make the date picker work with the keyboard", "让日期选择器支持键盘操作"],
  ["Explain the memory growth in the worker", "解释工作进程内存增长的原因"],
  ["Write release notes from the merged changes", "根据已合并的改动写发布说明"],
  ["Add a dark mode to the documentation site", "给文档站加上深色模式"],
  ["Split the billing module in two", "把计费模块拆成两部分"],
  ["Prepare questions for the architecture review", "准备架构评审的问题"],
  ["Set up a certificate that renews itself", "配置能自动续期的证书"],
  ["Clean up the feature flags nobody uses", "清理没人使用的功能开关"],
  ["Outline a talk about local-first software", "列出本地优先软件演讲的提纲"],
];
/** What some of the sessions gave to other agents. */
const AGENTS: [role: string, english: string, chinese: string][] = [
  ["Explore", "Find every place that writes a chunk", "找出所有写入分块的地方"],
  ["general-purpose", "Reproduce the race in a test", "用测试重现竞态"],
  ["code-reviewer", "Review the fix", "评审修复"],
];
const PROJECTS = ["storefront", "sowuu", "home-server", "billing-api", "writing"];
const TOOLS = ["Bash", "Read", "Edit", "Grep", "Write"];
const DAY = 86_400_000;

/** A year of agent sessions, as Claude Code would have left them. The same on every run. */
export function writeSessions(dir: string, chinese: boolean, today = Date.now()): number {
  let seed = 7;
  const random = () => ((seed = (seed * 48271) % 2147483647) - 1) / 2147483646;
  const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)] as T;
  let written = 0;
  for (let ago = 340; ago >= 0; ago--) {
    const day = today - ago * DAY;
    const weekend = [0, 6].includes(new Date(day).getDay());
    // Some weeks are busy and some are holidays.
    const holiday = ago > 180 && ago < 196;
    const mood = holiday ? 0 : 0.85 + 0.45 * Math.sin(ago / 17) + 0.3 * Math.sin(ago / 5);
    const sessions = Math.floor(Math.max(0, mood) * random() * (weekend ? 2 : 6));
    for (let n = 0; n < sessions; n++) {
      const [english, translated] = TASKS[(written * 11) % TASKS.length] as [string, string];
      const project = pick(PROJECTS);
      const start = day - Math.floor(random() * 6 * 3_600_000) - 3_600_000;
      const lines: object[] = [];
      const say = (type: "user" | "assistant", content: object[]) =>
        lines.push({
          type,
          timestamp: new Date(start + lines.length * 60_000).toISOString(),
          cwd: `/home/me/code/${project}`,
          message: { role: type, content, ...(type === "assistant" && { model: "claude-opus" }) },
        });
      const text = (value: string) => ({ type: "text", text: value });
      say("user", [
        text(
          chinese
            ? `${translated}。先找到原因，再动手改。`
            : `${english}. Find the cause before you change anything.`,
        ),
      ]);
      say("assistant", [
        text(
          chinese
            ? "我先看一下现有的实现和最近的改动。"
            : "I will look at the present code and its recent changes first.",
        ),
        ...Array.from({ length: 2 + Math.floor(random() * 7) }, () => ({
          type: "tool_use",
          name: pick(TOOLS),
          input: { path: `src/${pick(["upload", "queue", "client", "index"])}.ts` },
        })),
        text(
          chinese
            ? "原因找到了：两处写入共用同一个临时文件名，后完成的会覆盖先完成的。\n\n1. 临时文件名加入随机后缀\n2. 写完后再原子改名\n\n```ts\nconst temporary = `${target}.${randomUUID()}`;\nawait writeFile(temporary, bytes);\nawait rename(temporary, target);\n```"
            : "The cause: two writers share one temporary file name, so the slower one overwrites the faster one.\n\n1. Give every temporary file a random suffix\n2. Rename it only when it is complete\n\n```ts\nconst temporary = `${target}.${randomUUID()}`;\nawait writeFile(temporary, bytes);\nawait rename(temporary, target);\n```",
        ),
      ]);
      say("user", [text(chinese ? "可以，再补一个测试。" : "Good. Add a test for it too.")]);
      say("assistant", [
        { type: "tool_use", name: "Write", input: { path: "test/upload.test.ts" } },
        { type: "tool_use", name: "Bash", input: { command: "pnpm test" } },
        text(
          chinese
            ? "测试先失败、修复后通过，共 **41** 项全部通过。"
            : "The test failed before the fix and passes now. All **41** tests pass.",
        ),
      ]);
      const target = join(dir, project);
      fs.mkdirSync(target, { recursive: true });
      const title = { aiTitle: chinese ? translated : english };
      const id = randomUUID();
      const time = new Date(start + lines.length * 60_000);
      const write = (name: string, records: object[]) => {
        const file = join(target, name);
        fs.mkdirSync(dirname(file), { recursive: true });
        fs.writeFileSync(file, records.map((record) => JSON.stringify(record)).join("\n"));
        fs.utimesSync(file, time, time);
      };
      write(`${id}.jsonl`, [title, ...lines]);
      if (english === TASKS[0]![0]) {
        for (const [i, [role, task, chineseTask]] of AGENTS.entries()) {
          const name = `${id}/subagents/agent-a${i}`;
          const of = { isSidechain: true, agentId: `a${i}` };
          const what = chinese ? chineseTask : task;
          write(`${name}.meta.json`, [{ agentType: role, description: what }]);
          write(`${name}.jsonl`, [
            { ...lines[0], ...of, message: { role: "user", content: `${what}.` } },
            { ...lines[1], ...of },
          ]);
        }
      }
      written++;
    }
  }
  return written;
}

/** In the order of time: how many days ago, who surely wrote it, and each message in both languages. */
const WORDS: [
  days: number,
  by: "user" | "unknown",
  ...messages: [english: string, chinese: string][],
][] = [
  [
    34,
    "user",
    [
      "Compare {page} with {link} and tell me what we still lack.",
      "对比 {page} 和 {link}，告诉我还缺什么。",
    ],
    [
      "Leave out everything about accounts. There will be none.",
      "不要写任何跟账号有关的内容，以后也不会有账号。",
    ],
  ],
  [
    12,
    "user",
    [
      "Shorten {page}. Somebody who never saw the code should understand it.",
      "把 {page} 改短，没看过代码的人也要能看懂。",
    ],
  ],
  [6, "unknown", ["Check whether {page} still fits the code.", "检查 {page} 是否仍然和代码一致。"]],
  [
    4,
    "user",
    ["Draw the flow for {page} as a picture.", "为 {page} 画一张流程图。"],
    ["Fewer colours. Two are enough.", "颜色少一点，两种就够了。"],
  ],
  [
    1,
    "user",
    ["Read {page} and list the open questions.", "读一下 {page}，列出还没解决的问题。"],
    [
      "No clocks, please. We decided against them, because they are wrong on half of the devices.",
      "不要用时钟。我们已经决定不用了，因为一半设备的时间都不准。",
    ],
    ["Good. Put the rest into tasks.", "好，剩下的记成任务。"],
  ],
];
export const WORDS_LINK = "https://papers.example/sync-without-clocks";

/** Conversations about one page. The first is gone from Claude Code, which still has what was typed there. */
export function writeWords(dir: string, page: string, chinese = false, today = Date.now()): number {
  const history: object[] = [];
  for (const [n, [days, by, ...messages]] of WORDS.entries()) {
    const sessionId = randomUUID();
    const start = today - days * DAY - 3_600_000;
    const cwd = "/home/me/code/sowuu";
    const lines = messages.flatMap(([english, translated], i) => {
      const content = (chinese ? translated : english)
        .replace("{page}", page)
        .replace("{link}", WORDS_LINK);
      const time = start + i * 300_000;
      const timestamp = new Date(time).toISOString();
      if (by === "user")
        history.push({
          display: content,
          pastedContents: {},
          timestamp: time,
          project: cwd,
          sessionId,
        });
      const origin = { kind: "human" };
      const promptSource = by === "user" ? "typed" : "sdk";
      const reply = { role: "assistant", content: chinese ? "好的。" : "Done." };
      return [
        { type: "user", timestamp, cwd, origin, promptSource, message: { role: "user", content } },
        { type: "assistant", timestamp, cwd, message: reply },
      ];
    });
    if (n === 0) continue;
    const file = join(dir, "sowuu", `${sessionId}.jsonl`);
    fs.mkdirSync(dirname(file), { recursive: true });
    fs.writeFileSync(file, lines.map((line) => JSON.stringify(line)).join("\n"));
    fs.utimesSync(file, new Date(start), new Date(start));
  }
  fs.writeFileSync(
    join(dir, "../history.jsonl"),
    history.map((line) => `${JSON.stringify(line)}\n`).join(""),
  );
  return WORDS.length;
}
