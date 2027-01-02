/**
 * Keyboard-only daily workflow, screen-reader accessible names and announcements,
 * and 200% zoom dark-mode layout at 900x700.
 */
import * as fs from "node:fs";
import { join } from "node:path";
import type { ElectronApplication, Page } from "playwright";
import { afterAll, beforeAll, expect, test, vi } from "vite-plus/test";
import { writeBees } from "./bees.ts";
import { Demo, lineOf, opened } from "./demo.ts";

const demo = new Demo();
const errors: string[] = [];
let app: ElectronApplication;
let page: Page;
let mailer: string;

const eventually = (check: () => void | Promise<void>) =>
  vi.waitFor(check, { timeout: process.env.CI ? 25_000 : 10_000, interval: 100 });

const cli = (...args: string[]) => demo.cli("MacBook", ...args);
const ask = async (draft: Record<string, string>) => {
  const script = join(demo.root("MacBook"), "skills/questions/scripts/ask.ts");
  const args = Object.entries(draft).map(([k, v]) => `--${k}=${v}`);
  return (await cli("run", script, ...args)).split("\n")[0]!;
};

beforeAll(async () => {
  const { url, token } = await demo.startServer();
  ({ app, page } = await demo.open("MacBook", { language: "en", dark: true }));
  page.setDefaultTimeout(process.env.CI ? 25_000 : 8000);
  page.on("pageerror", (error) => errors.push(error.message));

  // Complete Welcome with keyboard alone: switch tabs with ArrowRight/ArrowLeft, fill and submit.
  const startTab = page.getByRole("tablist", { name: "Setup method" }).getByRole("tab").first();
  await startTab.waitFor();
  await startTab.focus();
  await page.keyboard.press("ArrowRight");
  await page.getByRole("tab", { name: "Join my other devices", selected: true }).waitFor();
  await page.keyboard.press("ArrowLeft");
  await page.getByRole("tab", { name: "Start here", selected: true }).waitFor();
  await page.getByLabel("Sowuu folder").fill(demo.root("MacBook"));
  await page.getByLabel("Name of this device").fill("MacBook");
  await page.getByLabel("Name of this device").press("Enter");
  await page.getByRole("navigation", { name: "Navigation" }).waitFor();

  await cli("connect", url, "--token", token);
  const { invite } = JSON.parse(await cli("--json", "invite")) as { invite: string };
  await demo.cli("devbox", "join", invite, "--root", demo.root("devbox"), "--name", "Dev Box");

  // Create a note with both history and a sync conflict.
  demo.write(
    "MacBook",
    "personal/note/design/index.md",
    "# Sync design\n\nThe server stores only ciphertext.\n",
  );
  await cli("scan");
  const arrived = join(demo.root("devbox"), "personal/note/design/index.md");
  await eventually(() => expect(fs.existsSync(arrived)).toBe(true));
  await demo.cli("devbox", "daemon", "stop");
  demo.write(
    "MacBook",
    "personal/note/design/index.md",
    "# Sync design (revised)\n\nThe server stores only ciphertext and merges offline edits.\n",
  );
  await cli("scan");
  await cli("sync");
  demo.write(
    "devbox",
    "personal/note/design/index.md",
    "# Sync between devices\n\nEdited on Dev Box.\n",
  );
  await demo.cli("devbox", "sync");
  await cli("sync");

  // Program for approval cards; pre-approve one so subsequent cards have folded Details.
  mailer = join(demo.dir, process.platform === "win32" ? "send-mail.cmd" : "send-mail");
  fs.writeFileSync(
    mailer,
    process.platform === "win32" ? "@echo sent\r\n" : "#!/bin/sh\necho sent\n",
    { mode: 0o755 },
  );
  await cli("auto", "add", "questions/go-on");
  const prior = await ask({
    title: "Send earlier notice?",
    otherwise: "Nothing sent.",
    "step-words": "Notify Lin",
    "step-with": mailer,
    "step-text": "Received.",
  });
  const priorFile = join(prior, "index.md");
  fs.writeFileSync(
    priorFile,
    fs
      .readFileSync(priorFile, "utf8")
      .replace("status: open", "status: done")
      .replace("consent: asked", "consent: given"),
  );

  // Failing source + unapproved routine so Overview has multiple distinct troubles.
  const bees = writeBees(demo.dir, false);
  await cli("ext", "add", bees.source, "--yes");
  await cli("sub", "add", "bees/scale");
  bees.weight(null);
  await cli("auto", "run").catch(() => {});
  await cli("auto", "run").catch(() => {});

  demo.write("MacBook", "personal/note/wish/index.md", "# Morning check\n\nReview open items.\n");
  await cli("scan");
  await cli("auto", "add", "routines/routine", "wish=sowuu://personal/note/wish", "at=08:00");
  await cli("auto", "run").catch(() => {});
}, 120_000);

afterAll(async () => {
  await demo.close();
  expect(errors).toEqual([]);
});

test("asserts accessible names of all cards, rows, headings, and live announcements on one overview", async () => {
  const marta = "Approve and send €480.00 invoice email to Marta?";
  const ben = "Send venue confirmation to Ben?";
  const room = "Which room for the workshop?";

  const martaPath = await ask({
    title: marta,
    text: "Marta sent the final invoice (€480.00).\n\n![Invoice scan](receipt.svg)",
    about: join(demo.root("MacBook"), "personal/note/design"),
    otherwise: "Payment waits until next week.",
    instead: "Check line items first,Pay next week",
    "step-words": "Send Marta payment confirmation for €480.00",
    "step-with": mailer,
    "step-text": "Hi Marta, invoice #204 for €480.00 is approved.",
    until: "2027-01-03 18:00",
  });
  fs.writeFileSync(
    join(martaPath, "receipt.svg"),
    `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"><rect width="600" height="400" fill="#17694c"/></svg>`,
  );
  await ask({
    title: ben,
    text: "Ben needs the final headcount today.",
    otherwise: "Ben is not notified.",
    "step-words": "Email Ben confirming 18 guests",
    "step-with": mailer,
    "step-text": "Hi Ben, 18 guests confirmed.",
    until: "2027-01-04 12:00",
  });
  await ask({
    title: room,
    text: "Garden room has daylight; Studio is quieter.",
    choices: "Garden room,Studio",
    otherwise: "No room booked.",
    until: "2027-01-05 18:00",
  });
  await cli("scan");

  const card = page.getByRole("article", { name: `Question ${marta}` });
  await card.waitFor();

  // Every control inside the open card carries BOTH its action and its matter title.
  await card.getByRole("button", { name: `Do it ${marta}`, exact: true }).waitFor();
  await card.getByRole("button", { name: `Copy ${marta}`, exact: true }).waitFor();
  await card
    .getByRole("button", { name: `Check line items first ${marta}`, exact: true })
    .waitFor();
  await card.getByRole("button", { name: `Pay next week ${marta}`, exact: true }).waitFor();
  await card.getByRole("button", { name: `Details · 1 ${marta}`, exact: true }).waitFor();
  await card.getByRole("textbox", { name: `Answer ${marta}`, exact: true }).waitFor();
  await card.getByRole("button", { name: `Dismiss ${marta}`, exact: true }).waitFor();

  // Collapsed lines name their type, title, and deadline.
  await lineOf(page, `Question ${ben}`).waitFor();
  await lineOf(page, `Question ${room}`).waitFor();

  // Every trouble row action names its specific matter — never bare "Show" or "Approve…".
  const main = page.getByRole("main");
  await main.getByRole("button", { name: "Show Hive scale", exact: true }).waitFor();
  // Routines do not run on Windows, so nothing is there to approve.
  if (process.platform !== "win32") {
    await main
      .getByRole("button", { name: "Approve… Routine · Morning check · 08:00", exact: true })
      .waitFor();
  }
  await main.getByRole("button", { name: "Compare Sync design (revised)", exact: true }).waitFor();

  // Clean heading outline (one h1, nothing above it) and all decorative SVGs hidden.
  const structure = await page.evaluate(() => {
    const headings = [...document.querySelectorAll("h1,h2,h3,h4")]
      .filter((h) => getComputedStyle(h).display !== "none" && h.getBoundingClientRect().width > 0)
      .map((h) => Number(h.tagName.slice(1)));
    const unhiddenSvgs = [...document.querySelectorAll("svg")].filter(
      (s) =>
        s.getBoundingClientRect().width > 0 &&
        s.getAttribute("aria-hidden") !== "true" &&
        !s.getAttribute("aria-label"),
    ).length;
    return { headings, unhiddenSvgs };
  });
  expect(structure.headings[0]).toBe(1);
  expect(structure.headings.filter((l) => l === 1)).toHaveLength(1);
  expect(structure.unhiddenSvgs).toBe(0);

  // A newly arriving card is announced in a polite status region.
  const arrivedTitle = "Order spare cables for the projector?";
  await ask({ title: arrivedTitle, choices: "Yes,No", otherwise: "None ordered." });
  await cli("scan");
  await eventually(async () => {
    const statuses = await page.getByRole("status").allTextContents();
    expect(statuses.join("\n")).toContain(`New waiting item: ${arrivedTitle}`);
  });

  // Settings has h1, named tablists, and every switch & More actions button names its row.
  await page.keyboard.press("ControlOrMeta+,");
  await page.getByRole("heading", { level: 1, name: "Settings" }).waitFor();
  await page.getByRole("tablist", { name: "Settings" }).waitFor();
  await page.getByRole("switch", { name: "Turned on Hive scale", exact: true }).waitFor();
  await page.getByRole("button", { name: "More actions Hive scale", exact: true }).waitFor();
  await page.getByRole("switch", { name: "Turned on On this computer", exact: true }).waitFor();
  await page.getByRole("button", { name: "Add… Messages to you", exact: true }).waitFor();

  // Return to Overview for the next test.
  await page
    .getByRole("navigation")
    .getByRole("button", { name: /^Overview/ })
    .click();
  await card.waitFor();
});

test("goes through the daily five minutes with keys alone without losing focus or double-triggering", async () => {
  const marta = "Approve and send €480.00 invoice email to Marta?";
  const room = "Which room for the workshop?";
  const ben = "Send venue confirmation to Ben?";

  // 1. Expand folded Details with Enter on the open approval card.
  const details = page.getByRole("button", { name: `Details · 1 ${marta}`, exact: true });
  const isExpanded = (is: string) =>
    eventually(async () => expect(await details.getAttribute("aria-expanded")).toBe(is));
  await isExpanded("false");
  // Wait past the 1s moving cooldown after coming back to the Overview.
  await page.waitForTimeout(1100);
  await details.focus();
  await page.keyboard.press("Enter");
  await isExpanded("true");
  await page.keyboard.press("Enter");
  await isExpanded("false");

  // 2. Open the workshop question line with Enter, reply in words with Enter, verify focus & status.
  const roomLine = lineOf(page, `Question ${room}`);
  await roomLine.focus();
  await page.keyboard.press("Enter");
  await eventually(async () =>
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("ARTICLE"),
  );
  const reply = page.getByRole("textbox", { name: `Answer ${room}`, exact: true });
  await reply.focus();
  await page.keyboard.type("Book the Garden room");
  // Wait past the 1s moving cooldown after opening the card before submitting with Enter.
  await page.waitForTimeout(1100);
  await page.keyboard.press("Enter");
  await eventually(async () => {
    const statuses = await page.getByRole("status").allTextContents();
    expect(statuses.join("\n")).toContain("Answered");
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("ARTICLE");
  });

  // 3. Double-Enter (tremor) on "Do it" approves Ben's card once without approving Marta's next card.
  const benCard = await opened(page, `Question ${ben}`);
  const doIt = benCard.getByRole("button", { name: `Do it ${ben}`, exact: true });
  await eventually(async () => expect(await doIt.isEnabled()).toBe(true));
  // Wait past the 1s moving cooldown after opening.
  await page.waitForTimeout(1100);
  await doIt.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  // The next card moves into view (never auto-triggered by the second Enter), and Marta is still unapproved.
  await eventually(async () => expect(await benCard.count()).toBe(0));
  const martaCard = await opened(page, `Question ${marta}`);
  await martaCard.getByRole("button", { name: `Do it ${marta}`, exact: true }).waitFor();

  // 4. Pause automatic runs and Resume with Enter — focus never drops to BODY.
  const pauseBtn = page.getByRole("button", { name: "Pause automatic runs", exact: true });
  await pauseBtn.focus();
  await page.keyboard.press("Enter");
  await eventually(async () => {
    const active = await page.evaluate(() => document.activeElement?.tagName);
    expect(active).toBe("SECTION");
  });
  const resumeBtn = page.getByRole("button", { name: "Resume", exact: true });
  await eventually(async () => expect(await resumeBtn.isEnabled()).toBe(true));
  await resumeBtn.focus();
  await page.keyboard.press("Enter");
  await eventually(async () => {
    const active = await page.evaluate(() => ({
      tag: document.activeElement?.tagName,
      text: document.activeElement?.textContent?.trim(),
    }));
    expect(active).toEqual({ tag: "BUTTON", text: "Pause automatic runs" });
  });

  // 5. Open ⌘K, type, Escape — focus returns to Pause automatic runs (not BODY).
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("dialog", { name: "Search" }).waitFor();
  await page.keyboard.type("sync");
  await page.keyboard.press("Escape");
  await page.getByRole("dialog", { name: "Search" }).waitFor({ state: "detached" });
  await eventually(async () => {
    const active = await page.evaluate(() => document.activeElement?.textContent?.trim());
    expect(active).toBe("Pause automatic runs");
  });

  // 6. Open Sync design via ⌘K, open More -> Versions -> Escape (focus returns to More), then Delete -> Cmd+Z Undo!
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("Sync design");
  await page
    .getByRole("option", { name: /Sync design/ })
    .first()
    .waitFor();
  await page.keyboard.press("Enter");
  await page.getByRole("heading", { level: 1, name: "Sync design (revised)" }).waitFor();

  const more = page.getByRole("button", { name: "More", exact: true });
  await more.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: "Versions" }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("dialog", { name: "Versions" }).waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog", { name: "Versions" }).waitFor({ state: "detached" });
  await eventually(async () => {
    const active = await page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
    expect(active).toBe("More");
  });

  // Delete via More menu, then Undo immediately with ControlOrMeta+z!
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: "Delete" }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("status").getByText("Deleted").waitFor();
  await page.keyboard.press("ControlOrMeta+z");
  await page.getByRole("heading", { level: 1, name: "Sync design (revised)" }).waitFor();

  // 7. Settings via ⌘,, navigate tabs with keyboard, and confirm Remove dialog defaults focus to Cancel.
  await page.keyboard.press("ControlOrMeta+,");
  const autoTab = page.getByRole("tab", { name: "Automatic", selected: true });
  await autoTab.waitFor();
  await autoTab.focus();
  await page.keyboard.press("End");
  await page.getByRole("tab", { name: "General", selected: true }).waitFor();
  await page.keyboard.press("Home");
  await page.getByRole("tab", { name: "Automatic", selected: true }).waitFor();

  const moreScale = page.getByRole("button", { name: "More actions Hive scale", exact: true });
  await moreScale.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: "Remove" }).focus();
  await page.keyboard.press("Enter");
  const removeDlg = page.getByRole("dialog", { name: /Remove Hive scale/ });
  await removeDlg.waitFor();
  // Safe default: Cancel has focus so an accidental Enter cancels without removing.
  await eventually(async () => {
    const focused = await page.evaluate(() => document.activeElement?.textContent?.trim());
    expect(focused).toBe("Cancel");
  });
  await page.keyboard.press("Enter");
  await removeDlg.waitFor({ state: "detached" });
  // Focus returns to More actions Hive scale, and Hive scale is still there!
  await moreScale.waitFor();
  await eventually(async () => {
    const active = await page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
    expect(active).toBe("More actions");
  });
});

test("remains legible without sideways scroll or clipped controls at 900x700 and 200% zoom in dark mode", async () => {
  await page.keyboard.press("ControlOrMeta+,");
  await page.getByRole("tablist", { name: "Settings" }).waitFor();
  const win = await app.browserWindow(page);
  const bounds = await win.evaluate((w) => w.getBounds());
  try {
    await win.evaluate((w) => {
      w.setSize(900, 700);
      w.webContents.setZoomFactor(2);
    });
    await page.waitForTimeout(300);

    // Settings Automatic + General at 200% zoom: zero horizontal overflow and zero clipped tabs/buttons.
    for (const tabName of ["Automatic", "General"]) {
      await page.getByRole("tab", { name: tabName, exact: true }).click();
      await page.waitForTimeout(200);
      const metrics = await page.evaluate(() => {
        const main = document.querySelector("main")!;
        const clipped = [...main.querySelectorAll("button, [role=tab], [role=switch]")]
          .filter((el) => el.getBoundingClientRect().width > 0)
          .filter((el) => el.getBoundingClientRect().right > innerWidth + 2)
          .map((el) => el.textContent?.trim() || el.getAttribute("aria-label"));
        return { overflow: main.scrollWidth - main.clientWidth, clipped };
      });
      expect(metrics.overflow, tabName).toBeLessThanOrEqual(2);
      expect(metrics.clipped, tabName).toEqual([]);
    }

    // Navigation drawer opens with keyboard, Escape closes it and restores focus to the toggle.
    const navToggle = page.getByRole("button", { name: "Navigation", exact: true });
    await navToggle.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("navigation", { name: "Navigation" }).waitFor();
    await page.keyboard.press("Escape");
    await eventually(async () => {
      const label = await page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
      expect(label).toBe("Navigation");
    });

    // Navigate to Overview via Navigation drawer and verify no overflow.
    await navToggle.click();
    await page
      .getByRole("navigation")
      .getByRole("button", { name: /^Overview/ })
      .click();
    await page.waitForTimeout(300);
    const overviewOverflow = await page.evaluate(() => {
      const main = document.querySelector("main")!;
      return main.scrollWidth - main.clientWidth;
    });
    expect(overviewOverflow).toBeLessThanOrEqual(2);
  } finally {
    await win.evaluate((w, b) => {
      w.webContents.setZoomFactor(1);
      w.setBounds(b);
    }, bounds);
  }
});
