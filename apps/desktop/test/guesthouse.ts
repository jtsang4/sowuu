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
        owns: ["request", "guest", "letter"],
        translations: { zh: "zh.json" },
      },
    }),
    "types.ts": `import { defineTypes } from "@sowuu/sdk";
export default defineTypes((ctx) => {
  const when = { stage: ["asked"] };
  const create = { input: { title: { type: "string", required: true } }, run: ({ input }) => ({ title: input.title, body: "" }) };
  ctx.type({
    id: "request", title: "Request", plural: "Requests", overview: when, create,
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
  ctx.type({ id: "guest", title: "Guest", plural: "Guests", create });
  ctx.type({ id: "letter", title: "Letter", plural: "Letters", create });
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
      real.set("call", (event, name, ...rest) => {
        if (name !== method) return call(event, name, ...rest);
        Object.assign(globalThis, { askedFor: rest[0] });
        const isRefused = unknown && JSON.stringify(rest[0]).includes(unknown);
        return isRefused ? { error: "Unknown mark" } : { value };
      });
    },
    { method, value, unknown },
  );

export const askedFor = (app: ElectronApplication): Promise<unknown> =>
  app.evaluate(() => (globalThis as { askedFor?: unknown }).askedFor);
