import * as fs from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { ElectronApplication, Page } from "playwright";
import { afterAll, beforeAll, expect, onTestFinished, test, vi } from "vite-plus/test";
import { Demo } from "./demo.ts";
import { writeGuesthouse } from "./guesthouse.ts";

// Everything up to the system, which never shows anything here.
const demo = new Demo();
const errors: string[] = [];
const MINUTE = 60_000;
let app: ElectronApplication;
let page: Page;

const eventually = <T>(check: () => T | Promise<T>) =>
  vi.waitFor(check, { timeout: process.env.CI ? 20_000 : 8000, interval: 100 });
const card = (name: string) => page.getByRole("article", { name });
const button = (name: string | RegExp) => page.getByRole("button", { name, exact: true });
const clock = join(demo.dir, "clock");
const start = new Date().setHours(24 + 10, 0, 0, 0);
const shift = start - Date.now();
/** The background process takes it for that much later. */
const later = (minutes: number) => fs.writeFileSync(clock, String(shift + minutes * MINUTE));
const ask = (id: string, title: string, hours: number) => {
  const until = new Date(start + hours * 60 * MINUTE).toISOString();
  const index = `---\ntitle: ${title}\nstage: asked\nuntil: ${until}\n---\nIt is 180 €.\n`;
  demo.write("desk", `personal/request/${id}/index.md`, index);
};

interface Said {
  title: string;
  body: string;
  closed: boolean;
}
type Global = typeof globalThis & {
  said: (Said & { click(): void; fail(error: string): void })[];
};
const said = (): Promise<Said[]> =>
  app.evaluate(() =>
    (globalThis as Global).said.map(({ title, body, closed }) => ({ title, body, closed })),
  );

beforeAll(async () => {
  later(0);
  const shim = join(demo.dir, "clock.mjs");
  fs.writeFileSync(
    shim,
    `import { readFileSync } from "node:fs";
const now = Date.now;
const every = setInterval;
// A minute is over sooner.
globalThis.setInterval = (run, time, ...rest) => every(run, time === 60_000 ? 200 : time, ...rest);
Date.now = () => { try { return now() + Number(readFileSync(${JSON.stringify(clock)}, "utf8")); } catch { return now(); } };`,
  );
  const { source } = writeGuesthouse(demo.dir);
  process.env.NODE_OPTIONS = `--import=${pathToFileURL(shim).href}`;
  await demo.cli("desk", "init", "--root", demo.root("desk"), "--name", "Desk");
  delete process.env.NODE_OPTIONS;
  await demo.cli("desk", "ext", "add", source, "--yes");
  ({ app, page } = await demo.open("desk"));
  page.setDefaultTimeout(process.env.CI ? 20_000 : 6000);
  page.on("pageerror", (error) => errors.push(error.message));
  await app.evaluate(({ app, powerMonitor }) => {
    const all: Global["said"] = [];
    (globalThis as Global).said = all;
    powerMonitor.getSystemIdleState = () => "active";
    (app as NodeJS.EventEmitter).on("sowuu-notification", (message, on, signal: AbortSignal) => {
      const entry = { ...message, closed: false, click: on.onclick, fail: on.onfailure };
      signal.addEventListener("abort", () => (entry.closed = true));
      all.push(entry);
    });
  });
}, 60_000);
afterAll(async () => {
  await demo.close();
  expect(errors).toEqual([]);
});

// A packaged app would reach the system.
test.skipIf(process.env.SOWUU_APP)(
  "says what ends soon, a click shows it, and an answer takes it away",
  async () => {
    await button(/^Everything/).click();
    ask("deposit", "Give the deposit back?", 3);
    await page.getByRole("option", { name: "Give the deposit back?" }).waitFor();
    expect(await said()).toEqual([]);
    later(2);
    await demo.cli("desk", "notify", "on", "request");
    await eventually(async () => expect(await said()).toHaveLength(1));
    const [first] = await said();
    expect(first?.title).toBe("Give the deposit back?");
    expect(first?.body).toMatch(/^Due (today|tomorrow) at \d\d:\d\d\nIt is 180 €\.$/);

    await app.evaluate(() => (globalThis as Global).said[0]!.click());
    await page.getByRole("heading", { name: "Give the deposit back?", level: 1 }).waitFor();
    await button("Yes").click();
    await eventually(async () => expect((await said())[0]?.closed).toBe(true));
  },
);

test.skipIf(process.env.SOWUU_APP)(
  "says nothing of a card that somebody has in front of them, and stops for a kind at one click",
  async () => {
    await button(/^Overview/).click();
    ask("towels", "Which towels?", 3);
    await card("Which towels?").waitFor();
    await page.mouse.move(300, 300);
    await page.mouse.move(310, 300);
    await eventually(async () => {
      const { overview } = JSON.parse(await demo.cli("desk", "--json", "status"));
      expect(overview.open.count).toBe(1);
    });
    await button(/^Everything/).click();
    ask("plumber", "Can the plumber come?", 3.5);
    await page.getByRole("option", { name: "Can the plumber come?" }).waitFor();
    // An hour after the first one, another one may come.
    later(65);
    await demo.cli("desk", "notify", "on", "request");
    await eventually(async () =>
      expect((await said()).map(({ title }) => title)).toEqual([
        "Give the deposit back?",
        "Can the plumber come?",
      ]),
    );
    await button(/^Overview/).click();
    await card("Can the plumber come?")
      .getByText(/^Desktop reminder (today|tomorrow)/)
      .waitFor();
    expect(await card("Which towels?").getByText("Desktop reminder").count()).toBe(0);
    await app.evaluate(() => (globalThis as Global).said[1]!.fail("Not allowed"));
    await card("Can the plumber come?")
      .getByText(/Check notification permissions/)
      .waitFor();

    await card("Can the plumber come?").getByRole("button", { name: "Mute Requests" }).click();
    await page.getByText("Notifications muted for Requests").waitFor();
    expect(await demo.cli("desk", "notify")).toContain("Muted: request");
    await button("Settings").click();
    await page.getByText("Muted · Requests").waitFor();
    await page.getByText(/at 20:00 to avoid waking you/).waitFor();
    await demo.cli("desk", "pause");
    await page.getByText("Notifications are paused with automatic runs.").waitFor();
    await demo.cli("desk", "resume");
    await button("Undo").click();
    await page.getByText("Muted · Requests").waitFor({ state: "detached" });
  },
);

test("says on the card what was sent to a phone, and lets people choose who sends it", async () => {
  const got: { title: string; message: string }[] = [];
  const ntfy = createServer((request, response) => {
    let body = "";
    request.on("data", (part) => (body += part));
    request.on("end", () => {
      got.push(JSON.parse(body) as (typeof got)[number]);
      response.end("{}");
    });
  });
  await new Promise<void>((resolve) => ntfy.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => void ntfy.close());
  const host = `127.0.0.1:${(ntfy.address() as AddressInfo).port}`;

  const topic = ["topic=guests-51ce80d2", `server=http://${host}`];
  await demo.cli("desk", "notify", "add", "ntfy/phone", ...topic);
  await demo.cli("desk", "notify", "confirm", /\d{4}$/.exec(got[0]!.message)![0]);
  await page.getByText("Phone (ntfy)").waitFor();
  await page.getByText(/Title and deadline/).waitFor();
  const { ways } = JSON.parse(await demo.cli("desk", "notify", "--json"));
  await demo.cli("desk", "sub", "set", ways[0].id, "--pause");
  await page.getByText("Paused", { exact: true }).waitFor();
  await demo.cli("desk", "sub", "set", ways[0].id, "--resume");
  await page.getByText(/Title and deadline/).waitFor();
  await page.getByRole("tab", { name: "Sources" }).click();
  const row = `Phone (ntfy) · ${ways[0].id.slice(-6)}`;
  await page.getByText(row, { exact: true }).waitFor();
  await page.getByText(/No message yet/).waitFor();
  // It brings nothing in, and the command asks for the number.
  expect(await button("Check now").count()).toBe(0);
  expect(await page.getByText("Messages in the app ntfy").count()).toBe(0);

  await button(/^Everything/).click();
  ask("boiler", "May the boiler be off?", 5);
  await page.getByRole("option", { name: "May the boiler be off?" }).waitFor();
  later(65 + 130);
  await eventually(() => expect(got[1]?.title).toBe("Sowuu · May the boiler be off?"));
  await button(/^Overview/).click();
  await card("May the boiler be off?")
    .getByText(/^Sent to Phone \(ntfy\) (today|tomorrow)/)
    .waitFor();
  expect(await page.getByText(/sources have been checked|was last checked/).count()).toBe(0);
});
