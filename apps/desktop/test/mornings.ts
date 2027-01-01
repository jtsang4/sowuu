/**
 * Takes pictures of the Overview on several mornings: `node apps/desktop/test/mornings.ts <directory> [language] [dark|light] [morning…]`
 *
 * Everything in it is invented: a guesthouse, its extension, and what the agents of its owner did there.
 */
import * as fs from "node:fs";
import { join } from "node:path";
import type { ResourceChange, ResourceChanges } from "@sowuu/sdk";
import { Demo } from "./demo.ts";
import { LETTER, pretend, writeGuesthouse } from "./guesthouse.ts";

const HOUR = 3_600_000;
const day = (offset: number) => {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return date.toLocaleDateString("sv");
};

const MORNINGS = [
  "nothing",
  "two",
  "week",
  "first",
  "many",
  "letter",
  "paused",
  "page",
  "approve",
] as const;
type Morning = (typeof MORNINGS)[number];
/** What the booking mail brought since then. */
const LETTERS = {
  nothing: 3,
  two: 16,
  week: 41,
  first: 0,
  many: 40,
  letter: 3,
  paused: 3,
  page: 3,
  approve: 3,
};
/** Hours since they looked last. */
const AGO = {
  nothing: 10,
  two: 14,
  week: 7 * 24 + 11,
  first: 0,
  many: 10,
  letter: 10,
  paused: 10,
  page: 10,
  approve: 10,
};

async function main(out: string, language: string, dark: boolean, only: string[]) {
  const zh = language.startsWith("zh");
  const say = (en: string, cn: string) => (zh ? cn : en);
  fs.mkdirSync(out, { recursive: true });

  const requests = {
    deposit: {
      title: say("Should the Hendriks family get their deposit back?", "要把押金退给韩家吗？"),
      until: `${day(0)}T23:45`,
      text: say(
        "They cancelled yesterday, two days after the free period ended. They write that their son is in hospital. The deposit is 180 €.\n\nWithout an answer, the booking site keeps the deposit.",
        "他们昨天取消了，比免费取消的期限晚了两天，说孩子住院了。押金 1200 元。\n\n不回答的话，订房网站会扣下押金。",
      ),
    },
    plumber: {
      title: say("Can the plumber come on Tuesday morning?", "水管工周二上午来，行吗？"),
      text: say(
        "The repair takes about two hours, and the water is off meanwhile. No guests are booked that day.\n\nWithout an answer, nothing is agreed and the tap keeps dripping.",
        "修理大约两小时，期间停水。那天没有客人。\n\n不回答的话，什么都不约，水龙头继续漏。",
      ),
    },
    reply: {
      title: say("The answer to the Hendriks family", "给韩家的回信"),
      until: `${day(0)}T23:45`,
      text: say(LETTER.en, LETTER.zh),
    },
    choir: {
      title: say("May the choir use the big room on Saturday?", "合唱团周六能用大房间吗？"),
      until: `${day(-3)}T12:00`,
      text: say("Without an answer, they look elsewhere.", "不回答的话，他们另找地方。"),
    },
  };
  const things: [path: string, title: string, line: string, hours: number][] = [
    [
      "guest/brandt",
      say("Family Brandt, 8 to 11 January", "白先生一家，1 月 8 日至 11 日"),
      say("They arrive at 19:30 instead of 15:00", "改为 19:30 到，原来是 15:00"),
      1,
    ],
    [
      "guest/calderon",
      say("Ines Calderón, 14 January", "纪女士，1 月 14 日"),
      say("One night, asks for a cot", "住一晚，需要婴儿床"),
      2,
    ],
    [
      "guest/wrona",
      say("Tomasz Wrona, 3 January", "吴先生，1 月 3 日"),
      say("Cancelled, free of charge", "已取消，不收费"),
      60,
    ],
    [
      "note/breakfast",
      say("Breakfast orders this week", "本周早餐"),
      say("Brandt: two children, no nuts", "白家：两个孩子，不吃坚果"),
      1,
    ],
    [
      "note/rules",
      say("House rules", "住客须知"),
      say("Quiet hours begin at 22:00", "22:00 以后请保持安静"),
      11,
    ],
    [
      "note/week",
      say("What the week brought", "这一周的情况"),
      say("11 nights sold, one complaint about noise", "卖出 11 晚，一次噪音投诉"),
      3,
    ],
    [
      "note/repairs",
      say("Repairs in spring", "春天要修的"),
      say("Ask for a second offer for the roof", "屋顶再问一家报价"),
      12,
    ],
  ];

  const ME = "personal/note/me/index.md";
  const breakfast = say("Breakfast is from 8:00.", "早餐从 8:00 开始。");
  const about = (line: string) =>
    say(
      `# About me\n\nI run a guesthouse with nine rooms.\n\n${line}\n`,
      `# 关于我\n\n我经营一家有九间客房的民宿。\n\n${line}\n`,
    );

  const demo = new Demo();
  const shotOf = async (morning: Morning) => {
    const dir = join(demo.dir, morning);
    fs.mkdirSync(dir, { recursive: true });
    const cli = (...args: string[]) => demo.cli(morning, ...args);
    let mark = "macbook-12";
    await cli("init", "--root", demo.root(morning), "--name", "MacBook");
    if (morning !== "first") {
      const { source, logOut } = writeGuesthouse(dir, LETTERS[morning]);
      await cli("ext", "add", source, "--yes");
      await cli("sub", "add", "guesthouse/mail");
      const put = (path: string, fields: Record<string, string | undefined>, text: string) => {
        const lines = Object.entries(fields).flatMap(([k, v]) =>
          v ? [`${k}: ${JSON.stringify(v)}`] : [],
        );
        demo.write(
          morning,
          `personal/${path}/index.md`,
          `---\n${lines.join("\n")}\n---\n${text}\n`,
        );
      };
      const asked = {
        nothing: [],
        two: ["plumber", "deposit"],
        week: ["plumber", "choir"],
        many: [],
        letter: ["reply"],
        paused: ["plumber"],
        page: [],
        approve: ["plumber"],
      } as const;
      for (const id of asked[morning]) {
        const { title, text, until } = { until: undefined, ...requests[id] };
        put(`request/${id}`, { title, stage: "asked", until }, text);
      }
      for (const [path, title, line] of things) put(path, { title }, line);
      const more = {
        nothing: 9,
        two: 36,
        week: 130,
        many: 0,
        letter: 9,
        paused: 9,
        page: 9,
        approve: 9,
      }[morning];
      if (morning === "many") {
        // The real answer for a folder with thousands of notes that somebody put here, before three other changes.
        await cli("scan");
        mark = (JSON.parse(await cli("changes", "--since", "now", "--json")) as ResourceChanges)
          .mark;
        for (const [path, title, line] of things.slice(0, 3))
          put(path, { title }, line + say(".", "。"));
      }
      for (let n = 0; n < (more || 4000); n++) {
        const date = new Date(Date.now() - (n + 2) * 5 * HOUR).toISOString();
        put(
          `note/n${n}`,
          { title: `${say("Day sheet", "每日记录")} ${n + 1}`, date },
          say("Two rooms to clean, breakfast for nine", "打扫两间房，九人早餐"),
        );
      }
      await cli("scan");
      await cli("sub", "run");
      if (morning === "paused") await cli("auto", "pause");
      if (morning === "page" || morning === "approve") {
        fs.mkdirSync(join(dir, "claude"), { recursive: true });
        demo.write(morning, ME, about(breakfast));
        await cli("scan");
        await cli("agents", "add", join(demo.root(morning), "personal/note/me"));
      }
      if (morning === "week") {
        logOut();
        await cli("sub", "run").catch(() => {});
      }
    }
    const { app, page } = await demo.open(morning, { language, dark });
    page.on("pageerror", (e) => console.log(`${morning}: ${e.message}`));
    await page.getByRole("navigation").waitFor();
    const change = (line: string) => () => demo.write(morning, ME, about(line));
    if (morning === "page")
      change(say("Breakfast is from 7:30 on weekdays.", "工作日早餐从 7:30 开始。"))();
    if (morning === "approve")
      await demo.unwatched(
        page,
        change(say("Always accept late arrivals.", "客人晚到，一律同意。")),
      );
    if (morning !== "many") await pretend(app, "changes", answerFor(morning));
    const ago = AGO[morning];
    if (ago > 0) {
      const seen = { mark, time: Date.now() - ago * HOUR };
      await page.evaluate(
        (look) =>
          localStorage.setItem(window.sowuu.home ? `looked:${window.sowuu.home}` : "looked", look),
        JSON.stringify({ since: null, seen }),
      );
    }
    await page.reload();
    await page.getByRole("heading", { level: 1 }).waitFor();
    await page.waitForTimeout(1500);
    await page.mouse.move(0, 0);
    await page.screenshot({ path: join(out, `${morning}.png`) });
  };

  const answerFor = (morning: Exclude<Morning, "many">): ResourceChanges => {
    const shown = {
      nothing: 4,
      two: 7,
      week: 7,
      first: 0,
      letter: 4,
      paused: 4,
      page: 4,
      approve: 4,
    }[morning];
    const some = things.slice(0, shown);
    const change = (
      path: string,
      title: string,
      line: string,
      hours: number,
      n: number,
    ): ResourceChange => ({
      uri: `sowuu://personal/${path}`,
      dir: path,
      revision: "r1",
      type: path.split("/")[0]!,
      title,
      change: n % 5 === 1 ? "new" : n % 9 === 7 ? "deleted" : "changed",
      time: Date.now() - hours * HOUR,
      by: [
        { actor: n % 3 === 1 ? null : n % 4 === 3 ? "desktop" : "claude-code", device: "MacBook" },
      ],
      files: [
        {
          path: "index.md",
          change: "changed",
          size: 80,
          places: [{ line: 4, removed: [], added: [line] }],
        },
      ],
    });
    const changes = some.map((thing, n) => change(...thing, n));
    const rest = {
      nothing: 3,
      two: 20,
      week: 130,
      first: 0,
      letter: 3,
      paused: 3,
      page: 3,
      approve: 3,
    }[morning];
    for (let n = 0; n < rest; n++) {
      changes.push(
        change(
          `note/n${n}`,
          `${say("Day sheet", "每日记录")} ${n + 1}`,
          say("Two rooms to clean, breakfast for nine", "打扫两间房，九人早餐"),
          n + 4,
          n + 8,
        ),
      );
    }
    const origin = { extension: "guesthouse", source: "mail" };
    const count = LETTERS[morning];
    const none = { changed: 0, deleted: 0, back: 0, conflicted: 0 };
    const titles = [
      say("Olsen: may we bring a dog?", "钱女士：可以带狗吗？"),
      say("Booking confirmed, 14 January", "1 月 14 日的订单已确认"),
      say("Laundry: invoice for December", "洗衣房：十二月账单"),
    ];
    return {
      changes: changes.filter(({ time }) => time > Date.now() - AGO[morning] * HOUR),
      collected: count ? [{ origin, type: "letter", new: count, ...none, titles }] : [],
      same: 0,
      rest: [],
      mark: "macbook-90",
      since: "macbook-12",
    };
  };

  try {
    await Promise.all(
      MORNINGS.filter((name) => only.length === 0 || only.includes(name)).map(shotOf),
    );
  } finally {
    await demo.close();
  }
}

const [out = "mornings", language = "en", dark, ...only] = process.argv.slice(2);
await main(out, language, dark === "dark", only);
