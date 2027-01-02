import type { Page } from "playwright";
import { afterAll, beforeAll, expect, test } from "vite-plus/test";
import { Demo } from "./demo.ts";

const demo = new Demo();
const errors: string[] = [];
let laptop: Page;
let home: Page;

const notes = [
  ["roof", "Roof estimate", "The roofer can come next Tuesday morning."],
  ["seeds", "Spring seeds", "Order tomato and basil seeds before March."],
  ["ferry", "Ferry timetable", "The Friday evening crossing leaves at 19:20."],
  ["stove", "Stove gasket", "Measure the door seal before ordering a replacement."],
  ["choir", "Choir rehearsal", "Moved from Wednesday to Thursday at seven."],
  ["paint", "Hallway paint", "Sample tin of warm grey is in the shed."],
] as const;

const headline = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name, exact: true });

beforeAll(async () => {
  const { url, token } = await demo.startServer();
  await demo.cli("laptop", "init", "--root", demo.root("laptop"), "--name", "Laptop");
  await demo.cli("laptop", "connect", url, "--token", token);
  const { invite } = JSON.parse(await demo.cli("laptop", "--json", "invite")) as { invite: string };
  await demo.cli("home", "join", invite, "--root", demo.root("home"), "--name", "Home");
  for (const [id, title, body] of notes) {
    demo.write("laptop", `personal/note/${id}/index.md`, `# ${title}\n\n${body}\n`);
  }
  await demo.cli("laptop", "sync");
  await demo.cli("home", "sync");
  ({ page: laptop } = await demo.open("laptop"));
  ({ page: home } = await demo.open("home"));
  for (const page of [laptop, home]) {
    page.setDefaultTimeout(process.env.CI ? 20_000 : 12_000);
    page.on("pageerror", (error) => errors.push(error.message));
  }
}, 60_000);

afterAll(async () => {
  await demo.close();
  expect(errors).toEqual([]);
});

test("changes seen on one computer are no longer new on the other, and later changes stay new", async () => {
  await headline(laptop, "6 changes").waitFor();
  await headline(home, "6 changes").waitFor();
  const homeChanges = home.getByRole("region", { name: "Changes" });
  await homeChanges.getByText("Roof estimate").waitFor();

  // Interacting with the Overview on the laptop records a visit and shares it through its report.
  await headline(laptop, "6 changes").click();
  await headline(home, "No changes").waitFor({ timeout: 20_000 });
  const period = homeChanges.getByRole("combobox");
  expect(await period.locator("option:checked").textContent()).toContain("Since your last visit");

  // Reloading keeps the shared last visit on the second computer, while Past 7 days still lists all 6.
  await home.reload();
  await headline(home, "No changes").waitFor();
  await period.selectOption({ label: "Past 7 days" });
  await headline(home, "6 changes").waitFor();
  await period.selectOption({ index: 0 });
  await headline(home, "No changes").waitFor();

  // On the laptop itself, the current session still keeps what was new when it opened.
  await laptop.reload();
  await headline(laptop, "6 changes").waitFor();

  // Something written after the laptop visit stays new on the home computer.
  demo.write(
    "laptop",
    "personal/note/boiler/index.md",
    "# Boiler service\n\nAnnual inspection confirmed for Friday.\n",
  );
  await headline(home, "One change").waitFor({ timeout: 20_000 });
  await homeChanges.getByText("Boiler service").waitFor();
  expect(await homeChanges.getByText("Roof estimate").count()).toBe(0);
}, 60_000);
