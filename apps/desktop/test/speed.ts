/** Measures how the app feels with much content: `node apps/desktop/test/speed.ts [sessions]` */
import * as fs from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { Demo } from "./demo.ts";
import { writeSessions } from "./sessions.ts";

const demo = new Demo();
const wanted = Number(process.argv[2] ?? 3000);
const report: Record<string, number | string> = {};
try {
  const dir = demo.sessions("laptop");
  let written = 0;
  while (written < wanted) written += writeSessions(dir, false);
  // One very long conversation of about 3 MB.
  const line = (type: string, text: string) =>
    JSON.stringify({
      type,
      timestamp: new Date().toISOString(),
      cwd: "/home/me/long",
      message: { role: type, content: [{ type: "text", text }] },
    });
  const answer = `Some **text** with \`code\`, and [a link](https://example.com).\n\n\`\`\`ts\nconst x = "y"; // z\n\`\`\`\n\n${"More words that explain it. ".repeat(60)}`;
  const long = [JSON.stringify({ aiTitle: "The very long one" })];
  for (let i = 0; i < 1500; i++) {
    long.push(line("user", `Question ${i}`), line("assistant", answer));
  }
  fs.writeFileSync(
    join(dir, "storefront/00000000-0000-4000-8000-000000000000.jsonl"),
    long.join("\n"),
  );
  written++;

  await demo.cli("laptop", "init", "--root", demo.root("laptop"), "--name", "laptop");
  let started = Date.now();
  await demo.cli("laptop", "sub", "add", "agent-sessions/claude-code", "keepOriginal=false");
  for (;;) {
    const [group] = JSON.parse(await demo.cli("laptop", "--json", "ls")) as { count: number }[];
    const imported = group?.count ?? 0;
    if (imported >= written) break;
    if (Date.now() - started > 25_000) {
      const state = await demo.cli("laptop", "sub", "ls");
      throw new Error(`Only ${imported} of ${written} were imported. ${state}`);
    }
    await setTimeout(200);
  }
  report.sessions = written;
  report["import, ms"] = Date.now() - started;

  started = Date.now();
  const { page } = await demo.open("laptop");
  await page.getByRole("heading", { level: 1 }).filter({ hasNotText: "Checking…" }).waitFor();
  await page
    .getByRole("region", { name: "Changes" })
    .getByText(/\d[\d,]* new/)
    .waitFor();
  report["start until the overview is complete, ms"] = Date.now() - started;

  /** From a click until the next picture that contains the result. */
  const time = (selector: string, result: string) =>
    page.evaluate(
      async ([from, to]) => {
        const begin = performance.now();
        document.querySelector<HTMLElement>(from!)!.click();
        while (!document.querySelector(to!)) await new Promise(requestAnimationFrame);
        await new Promise(requestAnimationFrame);
        return Math.round(performance.now() - begin);
      },
      [selector, result],
    );
  /** Slowest frames while scrolling fast through an element. */
  const scroll = (selector: string) =>
    page.evaluate(async (from) => {
      const element = document.querySelector(from)!;
      const frames: number[] = [];
      let last = await new Promise(requestAnimationFrame);
      for (let i = 0; i < 180; i++) {
        element.scrollTop += 160;
        const now = await new Promise(requestAnimationFrame);
        frames.push(now - last);
        last = now;
      }
      frames.sort((a, b) => a - b);
      return `${frames[90]!.toFixed(1)} / ${frames[171]!.toFixed(1)} / ${frames[179]!.toFixed(1)}`;
    }, selector);

  await page.waitForTimeout(500);
  report["open the list, ms"] = await time("nav h2 ~ button", "[role=option]");
  report["scroll the list, median / p95 / worst frame, ms"] =
    await scroll("section [role=listbox]");
  await page.locator("[role=listbox]").evaluate((e) => (e.scrollTop = 0));
  report["open a session, ms"] = await time("[role=option]:nth-of-type(3)", "article section h2");
  await page.getByLabel("Search in Everything").fill("very long one");
  await page.getByRole("option", { name: "The very long one" }).waitFor();
  const other = await page.locator("article h1").textContent();
  started = Date.now();
  await page.getByRole("option", { name: "The very long one" }).first().click();
  await page.locator("article h1", { hasNotText: other! }).waitFor();
  await page.locator("[data-turn]").first().waitFor();
  report["open a session of 3 MB, ms"] = Date.now() - started;
  report["scroll it, median / p95 / worst frame, ms"] = await scroll("main");
  const memory = await page.evaluate(() => {
    const { usedJSHeapSize } = (performance as unknown as { memory: { usedJSHeapSize: number } })
      .memory;
    return Math.round(usedJSHeapSize / 1e6);
  });
  report["memory of the page, MB"] = memory;
  console.table(report);
} finally {
  await demo.close();
}
