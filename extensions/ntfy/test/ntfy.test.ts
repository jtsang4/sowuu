import { execFile } from "node:child_process";
import * as fs from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { removeDir } from "../../../packages/core/test/remove-dir.ts";

// The real command and the real background process. Only ntfy is not the real one.
const CLI = join(import.meta.dirname, "../../../packages/cli/dist/main.mjs");
const MINUTE = 60_000;

interface Message {
  topic: string;
  title: string;
  message: string;
}
async function service() {
  const got: Message[] = [];
  const state = { status: 200, redirect: "" };
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (part) => (body += part));
    request.on("end", () => {
      if (state.redirect) return response.writeHead(307, { location: state.redirect }).end();
      if (state.status === 200) got.push(JSON.parse(body) as Message);
      response.writeHead(state.status).end("{}");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => void server.close());
  return { got, state, host: `127.0.0.1:${(server.address() as AddressInfo).port}` };
}

function device(language = "en_US.UTF-8") {
  const dir = fs.mkdtempSync(join(tmpdir(), "sowuu-ntfy-"));
  const clock = join(dir, "clock");
  const shim = join(dir, "clock.mjs");
  const start = new Date().setHours(10, 0, 0, 0);
  const shift = start - Date.now();
  fs.writeFileSync(
    shim,
    `import { readFileSync } from "node:fs";
const now = Date.now;
Date.now = () => { try { return now() + Number(readFileSync(${JSON.stringify(clock)}, "utf8")); } catch { return now(); } };
// A minute is over sooner.
const every = setInterval;
globalThis.setInterval = (run, time, ...rest) => every(run, time === 60_000 ? 200 : time, ...rest);`,
  );
  const env = {
    PATH: process.env.PATH,
    LANG: language,
    SystemRoot: process.env.SystemRoot,
    HOME: dir,
    USERPROFILE: dir,
    SOWUU_HOME: join(dir, "home"),
    NODE_OPTIONS: `--import=${pathToFileURL(shim).href}`,
  };
  const sowuu = async (...args: string[]) =>
    (await promisify(execFile)(process.execPath, [CLI, ...args], { env })).stdout.trim();
  onTestFinished(async () => {
    await sowuu("daemon", "stop").catch(() => {});
    removeDir(dir);
  });
  const later = (minutes: number) => fs.writeFileSync(clock, String(shift + minutes * MINUTE));
  later(0);
  return { root: join(dir, "context"), sowuu, later, start };
}
const soon = (check: () => Promise<void> | void) =>
  vi.waitFor(check, { timeout: 20_000, interval: 100 });

test("somebody connects their phone, and hears there of what ends soon", async () => {
  const { got, state, host } = await service();
  const { root, sowuu, later, start } = device();
  await sowuu("init", "--root", root, "--name", "shelf");
  expect(await sowuu("auto")).toContain("On each computer where the Sowuu app runs");
  expect(await sowuu("auto")).toContain("sowuu auto add ntfy/phone topic=… server=… shows=…");
  expect(await sowuu("auto")).not.toContain("auto confirm");
  expect(await sowuu("auto", "sources")).toContain("ntfy/phone  (sends you messages)");
  const params = ["topic=kiln-4f7a91c2", `server=http://${host}`, "shows=all"];
  expect(await sowuu("auto", "add", "ntfy/phone", ...params)).toContain(
    `${host} can read your reminders.`,
  );
  expect(got).toEqual([
    {
      topic: "kiln-4f7a91c2",
      title: "Sowuu · Test reminder · Can the plumber come on Friday?",
      message: expect.stringContaining(`${host} can read these reminders.`),
    },
  ]);
  expect(await sowuu("auto")).toContain("Waiting for confirmation");
  expect(await sowuu("auto")).toContain("sowuu auto confirm <number>");
  // Restarting the daemon keeps the pending confirmation code.
  await sowuu("daemon", "stop");
  await expect(sowuu("auto", "confirm", "12")).rejects.toThrow("not the number");
  const number = /\d{4}$/.exec(got[0]!.message)![0];
  expect(await sowuu("auto", "confirm", number)).toMatch(
    /^Phone \(ntfy\) is on: [\w-]+, sent by shelf/,
  );
  const overview = await sowuu("auto");
  expect(overview).toContain("shows=all");
  expect(overview).toMatch(/sowuu auto set notify-\w+ topic=… server=… shows=…/);
  expect(overview).not.toContain("auto confirm");
  expect(overview).not.toContain("Waiting for confirmation");
  expect(await sowuu("auto")).not.toContain("kiln-4f7a91c2");

  // A type of the person's own, without any other extension that would know of messages.
  const extension = join(root, "../repairs");
  fs.mkdirSync(extension);
  const manifest = { title: "Repairs", api: 1, owns: ["repair"], types: "types.ts" };
  fs.writeFileSync(
    join(extension, "package.json"),
    JSON.stringify({ name: "repairs", version: "1.0.0", type: "module", sowuu: manifest }),
  );
  fs.writeFileSync(
    join(extension, "types.ts"),
    `export default (ctx) => ctx.type({ id: "repair", title: "Repair", date: { field: "by" }, overview: { stage: ["asked"] }, create: { run: () => ({ title: "Repair", body: "" }) } });`,
  );
  await sowuu("ext", "add", extension, "--yes");
  const ask = async (id: string, title: string, text: string) => {
    const by = new Date(start + 200 * MINUTE).toISOString();
    fs.mkdirSync(join(root, "personal/repair", id), { recursive: true });
    fs.writeFileSync(
      join(root, "personal/repair", id, "index.md"),
      `---\ntitle: ${title}\nstage: asked\nby: ${by}\n---\n${text}\n`,
    );
    await sowuu("scan");
  };
  await ask("kiln", "窑门关不上了", "门".repeat(3000));
  state.status = 503;
  later(11);
  await soon(async () => expect(await sowuu("status", "--json")).toContain("HTTP 503"));
  for (const args of [
    ["auto", "--json"],
    ["sub", "ls"],
    ["sub", "ls", "--json"],
    ["status", "--json"],
  ])
    expect(await sowuu(...args)).not.toContain("kiln-4f7a91c2");
  state.status = 200;
  later(22);
  await soon(() => expect(got).toHaveLength(2));
  expect(got[1]).toMatchObject({ topic: "kiln-4f7a91c2", title: "Sowuu · 窑门关不上了" });
  expect(got[1]!.message).toMatch(/^Due (today|tomorrow) at \d\d:\d\d\n门+…$/);
  expect(Buffer.byteLength(got[1]!.message)).toBeLessThanOrEqual(4096);

  await ask("shelf", "The shelf is loose", "It holds the glazes.");
  await sowuu("auto", "mute", join(root, "personal/repair/shelf"));
  later(120);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  expect(got).toHaveLength(2);
  await sowuu("auto", "unmute", "repair/shelf");
  await soon(() => expect(got[2]?.title).toBe("Sowuu · The shelf is loose"));

  // `auto set <id> shows=nothing` re-confirms and atomically replaces the notifier.
  const [first] = JSON.parse(await sowuu("auto", "ls", "--json")) as { id: string }[];
  expect(await sowuu("auto", "set", first!.id, "shows=nothing")).toContain("auto confirm");
  const nextCode = /\d{4}$/.exec(got.at(-1)!.message)![0];
  const replaced = await sowuu("auto", "confirm", nextCode);
  expect(replaced).toContain(`It replaces ${first!.id}, which is gone.`);
  const [now] = JSON.parse(await sowuu("auto", "ls", "--json")) as { id: string }[];
  expect(replaced).toContain(`is on: ${now!.id}, `);
  expect(await sowuu("auto")).toContain("shows=nothing");
});

test("a confirmation stays on the chosen server, even when it redirects the post", async () => {
  const chosen = await service();
  const other = await service();
  chosen.state.redirect = "http://" + other.host;
  const { root, sowuu } = device();
  await sowuu("init", "--root", root, "--name", "desk");
  const add = (...values: string[]) => sowuu("auto", "add", "ntfy/phone", ...values);
  const server = "server=http://" + chosen.host;
  await expect(add("topic=one,two", server)).rejects.toThrow("one subscription");
  await expect(add("topic=one", server + "/elsewhere")).rejects.toThrow("HTTPS");
  await expect(add("topic=one", server)).rejects.toThrow();
  expect(other.got).toEqual([]);
  chosen.state.redirect = "";
  await sowuu("auto", "pause");
  await expect(add("topic=one", server)).rejects.toThrow(/paused/);
  expect(chosen.got).toEqual([]);
});

// Windows takes the language from the system, never from `LANG`.
test.skipIf(process.platform === "win32")(
  "the test message and the command explain what is shared in Chinese",
  async () => {
    const { host, got } = await service();
    const { root, sowuu } = device("zh_CN.UTF-8");
    await sowuu("init", "--root", root, "--name", "desk");
    expect(await sowuu("auto", "add", "--help")).toContain("征得同意后再发测试提醒");
    const output = await sowuu(
      "auto",
      "add",
      "ntfy/phone",
      "topic=made-up-name",
      "server=http://" + host,
      "shows=nothing",
    );
    expect(output).toContain("填入提醒里的数字");
    expect(got[0]?.title).toBe("Sowuu · 测试提醒 · 有事项即将截止");
    expect(got[0]?.message).toContain("今天 18:00 截止");
    expect(got[0]?.message).not.toMatch(/水管|停水/);
  },
);
