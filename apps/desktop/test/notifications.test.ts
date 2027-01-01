import * as fs from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { ElectronApplication, Page } from "playwright";
import { afterAll, beforeAll, expect, test, vi } from "vite-plus/test";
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
/** The background process takes it for that much later. */
const later = (minutes: number) => fs.writeFileSync(clock, String(minutes * MINUTE));
const ask = (id: string, title: string, hours: number) => {
  const until = new Date(Date.now() + hours * 60 * MINUTE).toISOString();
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
  const shim = join(demo.dir, "clock.mjs");
  fs.writeFileSync(
    shim,
    `import { readFileSync } from "node:fs";
const now = Date.now;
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
    expect(first?.body).toMatch(/^Until \d\d:\d\d( tomorrow)?\nIt is 180 €\.$/);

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
      .getByText(/^Notified today/)
      .waitFor();
    expect(await card("Which towels?").getByText("Notified").count()).toBe(0);
    await app.evaluate(() => (globalThis as Global).said[1]!.fail("Not allowed"));
    await card("Can the plumber come?").getByText("Not allowed").waitFor();

    await card("Can the plumber come?").getByRole("button", { name: "Not for Requests" }).click();
    await page.getByText("No more notifications about Requests").waitFor();
    expect(await demo.cli("desk", "notify")).toContain("Not for request");
    await button("Settings").click();
    await page.getByText("Not for Requests").waitFor();
    await demo.cli("desk", "pause");
    await page.getByText("Nobody is notified while automatic runs are paused.").waitFor();
    await demo.cli("desk", "resume");
    await button("Undo").click();
    await page.getByText("Not for Requests").waitFor({ state: "detached" });
  },
);
