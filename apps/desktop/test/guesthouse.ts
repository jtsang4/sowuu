import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { join } from "node:path";
import type { ElectronApplication } from "playwright";

/** An extension that the app has never heard of. Returns what `sowuu ext add` takes. */
export function writeGuesthouse(dir: string, letters = 0): { source: string; logOut: () => void } {
  const repo = join(dir, "guesthouse");
  const login = join(dir, "guesthouse-login");
  fs.writeFileSync(login, "");
  const files: Record<string, string> = {
    "package.json": JSON.stringify({
      name: "guesthouse",
      version: "1.0.0",
      type: "module",
      sowuu: {
        title: "Guesthouse",
        description: "Guests, and what they ask for.",
        api: 1,
        types: "types.ts",
        collector: "collector.ts",
        ui: "ui.ts",
        owns: ["request", "guest", "letter", "offer", "chore"],
        translations: { zh: "zh.json" },
      },
    }),
    "types.ts": `import { defineTypes } from "@sowuu/sdk";
export default defineTypes((ctx) => {
  const when = { stage: ["asked"] };
  const create = { input: { title: { type: "string", required: true } }, run: ({ input }) => ({ title: input.title, body: "" }) };
  ctx.type({
    id: "request", title: "Request", plural: "Requests", date: { field: "until" }, overview: when, create,
    actions: {
      yes: { title: "Yes", when, run: () => ({ set: { stage: "yes" }, message: "Yes, they will be told" }) },
      no: { title: "No", when, run: () => ({ set: { stage: "no" }, message: "No, they will be told" }) },
      answer: {
        title: "Answer", when,
        input: { text: { type: "text", label: "Your answer", required: true } },
        run({ resource, input }) {
          if (input.text === "?") throw new Error("That is no answer");
          return { set: { stage: "answered" }, body: resource.body + "\\n\\n" + input.text, message: "They will be told" };
        },
      },
      move: {
        title: "Another day", when,
        input: { day: { type: "string", label: "Day", required: true }, reason: { type: "text", label: "Reason" } },
        run: ({ input }) => ({ set: { stage: "moved", day: input.day } }),
      },
    },
  });
  ctx.type({
    id: "offer", title: "Offer", plural: "Offers", date: { field: "until", overdue: when }, overview: when, create,
    actions: { accept: { title: "Accept", when, run({ resource, seen }) {
      if (seen !== resource.revision) throw new Error("No price was shown");
      return { set: { stage: "yes" } };
    } } },
  });
  ctx.type({ id: "offer/parcel", title: "Parcel", overview: { ready: [true] },
    actions: { collect: { title: "Collect", run: () => ({ set: { ready: false } }) } },
  });
  ctx.type({ id: "chore", title: "Chore", plural: "Chores", date: { field: "by", overdue: { done: [false] } }, create });
  ctx.type({ id: "guest", title: "Guest", plural: "Guests", create });
  ctx.type({ id: "letter", title: "Letter", plural: "Letters", create });
});`,
    // The price is only in what it draws, not in the text.
    "ui.ts": `import { defineUi } from "@sowuu/sdk/ui";
export default defineUi((ctx) => { ctx.viewer({
  type: "offer",
  mount(target, { resource, host }) {
    if (resource.meta.price === undefined) throw new Error("There is no price");
    target.textContent = resource.body + " Price: " + resource.meta.price;
    if (resource.meta.button) {
      const button = document.createElement("button");
      button.textContent = "Book at this price";
      button.onclick = () => host.act(resource.uri, "accept").catch(e => host.toast(e.message));
      target.append(button);
    }
    return { destroy() { target.textContent = ""; } };
  },
});
ctx.viewer({ type: "offer/parcel", mount(target, { resource }) {
  target.textContent = "Locker " + resource.meta.locker;
  return { destroy() { target.textContent = ""; } };
} });
});`,
    "collector.ts": `import { existsSync } from "node:fs";
import { defineCollector, Unavailable } from "@sowuu/sdk";
export default defineCollector((ctx) => ctx.source({
  id: "mail", title: "Booking mail", interval: 3600, relation: "own", writes: "letter",
  async changes() {
    if (!existsSync(${JSON.stringify(login)})) throw new Unavailable("Nobody is logged in. Newer letters are missing here");
    return { items: Array.from({ length: ${letters} }, (_, n) => ({ id: "l" + n, version: "1" })) };
  },
  async fetch({ id }) { return { title: "Letter " + id.slice(1), body: "Dear host,", meta: { date: new Date().toISOString() } }; },
}));`,
    "zh.json": JSON.stringify({
      Guesthouse: "民宿",
      Request: "请求",
      Requests: "请求",
      Guest: "客人",
      Guests: "客人",
      Offer: "报价",
      Offers: "报价",
      Accept: "接受",
      Letter: "来信",
      Letters: "来信",
      Yes: "可以",
      No: "不行",
      Answer: "回答",
      "Your answer": "你的回答",
      "Another day": "改天",
      Day: "日期",
      Reason: "原因",
      "Booking mail": "订房邮箱",
      "Nobody is logged in. Newer letters are missing here": "没有登录，收不到新的来信",
      "They will be told": "会转告他们",
      "Yes, they will be told": "可以，会转告他们",
      "No, they will be told": "不行，会转告他们",
    }),
  };
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(repo, { recursive: true });
    fs.writeFileSync(join(repo, name), text);
  }
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "one");
  return { source: `git:file://${repo}`, logOut: () => fs.rmSync(login) };
}

const LETTER_EN = `May I send this to the Hendriks family?

> Dear Mrs and Mr Hendriks,
>
> Thank you for writing so openly. We are sorry to hear that your son is in hospital, and we hope that he will be well again soon.
>
> You cancelled two days after the free period had ended. The booking site would keep the deposit in this case. We do not want that, so we will send the 180 € back to your account this week. You do not have to do anything for it.
>
> If you would like to come later in the year, the room with the garden door is free from 12 to 19 April and again after 3 May. I can keep it for you until the end of January without a deposit.
>
> Breakfast is still from seven to ten, and the small bed for your daughter is in the room already.
>
> The road from the station is closed until the end of March. Please take the one along the river, and leave the car in front of the barn. The key is in the small box beside the door, and I will send you the number on the day before you arrive. If you come after nine in the evening, please ring the bell at the back, because we do not hear the one in front.
>
> With kind regards, and all the best for your son,
>
> The guesthouse at the mill

Without an answer, nothing is sent and the booking site keeps the deposit.`;
const LETTER_ZH = `可以把这封信发给韩家吗？

> 韩先生、韩太太：
>
> 谢谢你们坦诚地告诉我们。听说孩子住院了，我们也很难过，希望他早日康复。
>
> 你们取消的时候，免费取消的期限已经过了两天，按规定订房网站会扣下押金。我们不想这样，所以这周会把 1200 元退回你们的账户，你们不用做任何事。
>
> 如果今年晚些时候还想来，带花园门的那间房 4 月 12 日到 19 日空着，5 月 3 日以后也空着。一月底以前我都可以替你们留着，不用押金。
>
> 早餐还是七点到十点，给女儿准备的小床已经放在房间里了。
>
> 从车站过来的路要封到三月底，请走河边那条，车停在谷仓前面就行。钥匙在门边的小盒子里，密码我会在你们到的前一天发过来。晚上九点以后到的话，请按后门的铃，前门的铃我们听不见。
>
> 附近的集市每周三和周六上午开，新鲜的面包和奶酪很好，孩子们喜欢那里的小马。从我们这里走路过去大约一刻钟，路上有一座旧桥，桥边夏天可以下水。
>
> 如果孩子出院以后有什么不能吃的，或者需要安静一点的房间，提前告诉我就好。
>
> 祝好，也祝孩子一切顺利。
>
> 磨坊民宿

不回答的话，什么都不会发出去，订房网站会扣下押金。`;
/** A question with an ordinary letter of about fifteen lines. */
export const LETTER = { en: LETTER_EN, zh: LETTER_ZH };

/** Lets the window hear an invented answer to one question, and the real one to all others. `askedFor` says what it asked. Questions
 * that contain `unknown` are refused. */
export const pretend = (
  app: ElectronApplication,
  method: string,
  value: unknown,
  unknown?: string,
) =>
  app.evaluate(
    ({ ipcMain }, { method, value, unknown }) => {
      type Handler = (event: unknown, ...args: unknown[]) => unknown;
      const real = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
        ._invokeHandlers;
      const call = real.get("call")!;
      (globalThis as { realCall?: Handler }).realCall ??= call;
      real.set("call", (event, name, ...rest) => {
        if (name !== method) return call(event, name, ...rest);
        Object.assign(globalThis, { askedFor: rest[0] });
        const isRefused = unknown && JSON.stringify(rest[0]).includes(unknown);
        return isRefused ? { error: "Unknown mark" } : { value };
      });
    },
    { method, value, unknown },
  );

export const stopPretending = (app: ElectronApplication) =>
  app.evaluate(({ ipcMain }) => {
    const real = (ipcMain as unknown as { _invokeHandlers: Map<string, unknown> })._invokeHandlers;
    real.set("call", (globalThis as { realCall?: unknown }).realCall);
  });

export const askedFor = (app: ElectronApplication): Promise<unknown> =>
  app.evaluate(() => (globalThis as { askedFor?: unknown }).askedFor);
