import * as fs from "node:fs";
import { join } from "node:path";
import type { ElectronApplication, Page } from "playwright";
import { afterAll, beforeAll, expect, test, vi } from "vite-plus/test";
import { Demo } from "./demo.ts";
import { pretend, stopPretending } from "./guesthouse.ts";

// What agents ask, answered in the real window.
const demo = new Demo();
const errors: string[] = [];
let app: ElectronApplication;
let page: Page;

const eventually = (check: () => void | Promise<void>) =>
  vi.waitFor(check, { timeout: process.env.CI ? 60_000 : 20_000, interval: 100 });
const ask = async (draft: Record<string, string>): Promise<string> => {
  const script = join(demo.root("laptop"), "skills/questions/scripts/ask.ts");
  const options = Object.entries(draft).map(([name, value]) => `--${name}=${value}`);
  return (await demo.cli("laptop", "run", script, ...options)).split("\n")[0]!;
};
const state = async (path: string) => {
  const { meta } = JSON.parse(await demo.cli("laptop", "--json", "read", path)) as {
    meta: Record<string, unknown>;
  };
  return meta;
};
const open = (title: string) => page.getByRole("option", { name: title }).click();
const main = () => page.getByRole("main");
const sidebar = (name: RegExp) => page.getByRole("navigation").getByRole("button", { name });
const card = (title: string) => page.getByRole("article").filter({ hasText: title });

const LINES = Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of the letter.`);
let time: string;
let letter: string;
beforeAll(async () => {
  await demo.cli("laptop", "init", "--root", demo.root("laptop"), "--name", "laptop");
  demo.write("laptop", "personal/note/post/index.md", "# Friday post\n");
  await demo.cli("laptop", "scan");
  time = await ask({
    title: "Which time should Jo get?",
    choices: "18:00,19:00",
    otherwise: "Jo is told nothing.",
  });
  letter = await ask({
    title: "Shall I send Jo this letter?",
    about: join(demo.root("laptop"), "personal/note/post"),
    otherwise: "Nothing is sent.",
    "step-words": "Send a letter to Jo",
    "step-text": LINES.join("\n"),
  });
  ({ app, page } = await demo.open("laptop"));
  page.setDefaultTimeout(process.env.CI ? 45_000 : 6000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.getByRole("navigation").getByRole("button", { name: "Questions" }).click();
}, 120_000);
afterAll(async () => {
  await demo.close();
  expect(errors).toEqual([]);
});

test("a step that is about saved content links it by title instead of repeating it", async () => {
  demo.write("laptop", "personal/note/合唱团/index.md", "# Look after the choir\n\nRemind me.\n");
  await demo.cli("laptop", "scan");
  await ask({
    title: "Shall an agent look after the choir?",
    otherwise: "Nobody does.",
    "step-words": "Set it up",
    "step-script": "routines/scripts/add.ts",
    "step-input": JSON.stringify({
      wish: join(demo.root("laptop"), "personal/note/合唱团"),
      at: "19:00",
    }),
  });
  await open("Shall an agent look after the choir?");
  await main().getByText("19:00", { exact: true }).waitFor();
  expect(await main().getByText("note/合唱团").count()).toBe(0);
  await main().getByRole("link", { name: "Look after the choir" }).click();
  await main().getByText("Remind me.").waitFor();
  await page.getByRole("navigation").getByRole("button", { name: "Questions" }).click();
  // So does a short address. What the step uses is noted with another spelling, because links encode such names.
  await ask({
    title: "Shall an agent look after the choir weekly?",
    otherwise: "Nobody does.",
    "step-words": "Set it up",
    "step-script": "routines/scripts/add.ts",
    "step-input": JSON.stringify({
      wish: "note/合唱团",
      at: "19:00",
    }),
  });
  await open("Shall an agent look after the choir weekly?");
  await main().getByRole("link", { name: "Look after the choir" }).waitFor();
  expect(await main().getByText("note/合唱团").count()).toBe(0);
  for (const title of [
    "Shall an agent look after the choir weekly?",
    "Shall an agent look after the choir?",
  ]) {
    await open(title);
    await main().getByRole("heading", { level: 1, name: title }).waitFor();
    await main().getByRole("button", { name: "No longer needed" }).click();
    await main().getByText("Nobody has to answer this any more.").waitFor();
  }
});

test("one click answers, and the page says what happens then", async () => {
  await open("Which time should Jo get?");
  await main().getByText("Without an answer: Jo is told nothing.").waitFor();
  await main().getByRole("button", { name: "19:00" }).click();
  await main().getByText("Your answer").waitFor();
  await main().getByText("19:00", { exact: true }).waitFor();
  expect(await state(time)).toMatchObject({ status: "done", consent: "" });
});

test("all of a step is on the page, and one click agrees to exactly that", async () => {
  await open("Shall I send Jo this letter?");
  const last = main().getByText("Line 60 of the letter.");
  await last.waitFor();
  // Nothing around it cuts it off or scrolls inside the page, so whoever scrolls down has seen all of it.
  const hidden = await last.evaluate((element) => {
    const around: string[] = [];
    for (let e = element; e.tagName !== "MAIN" && e.parentElement; e = e.parentElement) {
      const isCut = getComputedStyle(e).overflowY !== "visible" && e.closest("section") !== null;
      if (isCut || (e.closest("section") && e.scrollHeight > e.clientHeight + 1)) {
        around.push(e.tagName);
      }
    }
    return around;
  });
  expect(hidden).toEqual([]);
  await main()
    .getByText(/full access/)
    .waitFor();
  expect(await main().getByRole("link", { name: "Friday post" }).count()).toBe(1);
  expect(await main().getByText("About", { exact: true }).count()).toBe(0);
  await main().getByRole("button", { name: "Do it" }).click();
  await main().getByText("You agreed to this").waitFor();
  await main()
    .getByRole("button", { name: "Let my agent go on from answers on this computer" })
    .waitFor();
  expect(
    await main()
      .getByText(/^(agreed|given)$/)
      .count(),
  ).toBe(0);
  await eventually(async () => {
    expect(await state(letter)).toMatchObject({
      status: "agreed",
    });
  });
  await main().getByRole("button", { name: "No longer needed" }).click();
  await eventually(async () => expect(await state(letter)).toMatchObject({ status: "withdrawn" }));
});

test("a ten-line draft and its only approval button fit together before other answers", async () => {
  const title = "May I email Jo about the new time for our meeting?";
  await ask({
    title,
    otherwise: "Jo might arrive too early.",
    text: "The group moved the meeting to six. Jo still has the first invitation. The last time we met, Jo asked for a reminder before leaving home. I suggest sending a note today so there is time to change the train ticket.",
    choices: "I’ll tell Jo myself,Write a shorter note",
    about: join(demo.root("laptop"), "personal/note/post"),
    "step-words":
      "Send Jo a mail about the new time with the subject “Change of plans for Saturday”. Use post with the exact message below. Leave the tickets as they are and let me handle any reply.",
    "step-text": LINES.slice(0, 10)
      .map((line, i) =>
        i === 2 || i === 4
          ? line +
            " Please call if you would like me to meet you at the station before the rehearsal."
          : line,
      )
      .join("\n"),
  });
  await sidebar(/^Overview/).click();
  const shown = card(title);
  const button = shown.getByRole("button", { name: "Do it", exact: true });
  await button.waitFor();
  await eventually(async () => {
    const bounds = await button.boundingBox();
    const other = await shown.getByRole("button", { name: "Write a shorter note" }).boundingBox();
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(800);
    expect(bounds!.y).toBeLessThan(other!.y);
    expect(await button.isEnabled()).toBe(true);
    expect(await shown.getByText("Show all of it").count()).toBe(0);
  });
  expect(
    await shown
      .locator("section")
      .filter({ hasText: LINES[9] })
      .getByRole("button", { name: "Do it" })
      .count(),
  ).toBe(1);
  await shown.getByRole("button", { name: "No longer needed" }).click();
  await shown.waitFor({ state: "hidden" });
});

test("a question with photos is answered without scrolling, and not if one of them is missing", async () => {
  const photo = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1200"><rect width="1600" height="1200" fill="teal"/></svg>`;
  const title = "May we lift the lid?";
  const path = await ask({
    title,
    text: "The owner found a chip.\n\n![Keys](keys.svg)\n\n[![Plate](plate.svg)](plate.svg)",
    otherwise: "It stays closed.",
    choices: "Leave it closed,Ask the owner",
    "step-words": "Lift the lid",
  });
  fs.writeFileSync(join(path, "keys.svg"), photo);
  await demo.cli("laptop", "scan");
  await sidebar(/^Overview/).click();
  const lid = card(title);
  const openPage = async () => {
    await lid.getByRole("button", { name: title }).click();
    await main().getByRole("heading", { level: 1, name: title }).waitFor();
  };
  await lid.getByText("Some details couldn’t be shown. Actions are unavailable.").waitFor();
  expect(await lid.getByRole("button", { name: "Do it" }).count()).toBe(0);
  expect(await lid.getByRole("button", { name: "Ask the owner" }).count()).toBe(0);

  await openPage();
  await main().getByText("Some details couldn’t be shown. Actions are unavailable.").waitFor();
  expect(await main().getByRole("button", { name: "Do it" }).count()).toBe(0);
  expect(await main().getByRole("button", { name: "Ask the owner" }).count()).toBe(0);
  await sidebar(/^Overview/).click();
  const button = lid.getByRole("button", { name: "Do it" });

  // Hold the linked picture open while the other one finishes loading.
  const release = await app.evaluateHandle(({ net }) => {
    const fetch = net.fetch.bind(net);
    const { promise, resolve } = Promise.withResolvers<void>();
    net.fetch = async (url, options) => {
      if (typeof url === "string" && url.endsWith("/plate.svg")) await promise;
      return fetch(url, options);
    };
    return () => {
      net.fetch = fetch;
      resolve();
    };
  });
  try {
    fs.writeFileSync(join(path, "plate.svg"), photo);
    await demo.cli("laptop", "scan");
    const plate = lid.locator('img[alt="Plate"]');
    await eventually(async () =>
      expect(await plate.evaluate((i: HTMLImageElement) => i.complete)).toBe(false),
    );
    expect(await button.count()).toBe(0);
    await openPage();
    await main().locator('img[alt="Plate"]').waitFor({ state: "attached" });
    expect(await main().getByRole("button", { name: "Do it" }).count()).toBe(0);
    expect(await main().getByRole("button", { name: "Ask the owner" }).count()).toBe(0);
    await sidebar(/^Overview/).click();
  } finally {
    await release.evaluate((finish) => finish());
  }
  await button.waitFor();
  const plate = lid.getByRole("img", { name: "Plate" });
  await plate.waitFor();

  // The address stays the same when the owner replaces the picture.
  fs.writeFileSync(join(path, "plate.svg"), photo.replaceAll("1600", "1200"));
  await demo.cli("laptop", "scan");
  await eventually(async () =>
    expect(await plate.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(1200),
  );
  await lid.getByRole("button", { name: "Ask the owner" }).waitFor();
  const box = (await lid.boundingBox())!;
  const { y, height } = (await button.boundingBox())!;
  expect(y + height - box.y).toBeLessThan(560);
  await button.click();
  await eventually(async () => expect(await state(path)).toMatchObject({ status: "agreed" }));

  await lid.getByRole("button", { name: enable }).waitFor();
  fs.unlinkSync(join(path, "plate.svg"));
  await demo.cli("laptop", "scan");
  await lid.getByText("Some details couldn’t be shown. Actions are unavailable.").waitFor();
  expect(await lid.getByRole("button", { name: enable }).count()).toBe(0);
  await openPage();
  await main().getByText("Some details couldn’t be shown. Actions are unavailable.").waitFor();
  expect(await main().getByRole("button", { name: enable }).count()).toBe(0);
  expect(await main().getByText("Consent", { exact: true }).count()).toBe(0);
  expect(
    await main()
      .getByText(/^(agreed|given)$/)
      .count(),
  ).toBe(0);
  fs.writeFileSync(join(path, "plate.svg"), photo);
  await demo.cli("laptop", "scan");
  await main().getByRole("button", { name: enable }).waitFor();
  await main().getByRole("button", { name: "No longer needed" }).click();
  await eventually(async () => expect(await state(path)).toMatchObject({ status: "withdrawn" }));
});

test("the card on the Overview agrees to what it shows, and to nothing that changed meanwhile", async () => {
  const draft = { otherwise: "Nothing is sent.", "step-words": "Write to Jo" };
  const first = await ask({
    ...draft,
    title: "May Jo come at six?",
    "step-text": "Come at 18:00.",
  });
  const second = await ask({
    ...draft,
    title: "May Jo bring chairs?",
    "step-text": "Bring 2 chairs.",
  });
  await sidebar(/^Overview/).click();
  await card("May Jo come at six?").getByText("Come at 18:00.").waitFor();
  await card("May Jo come at six?").getByRole("button", { name: "Do it" }).click();
  await eventually(async () => expect(await state(first)).toMatchObject({ status: "agreed" }));

  // The window still shows the old text, as in the moment before it hears of a change.
  const shown = card("May Jo bring chairs?");
  await shown.getByText("Bring 2 chairs.").waitFor();
  await pretend(app, "overview", await page.evaluate(() => window.sowuu.call("overview")));
  demo.write("laptop", "personal/note/other/index.md", "# Other\n");
  const file = join(second, "index.md");
  fs.writeFileSync(
    file,
    fs.readFileSync(file, "utf8").replaceAll("Bring 2 chairs.", "Bring 200 chairs."),
  );
  await demo.cli("laptop", "scan");
  await shown.getByText("Bring 2 chairs.").waitFor();
  await shown.getByRole("button", { name: "Do it" }).click();
  await page.getByText("The latest version is not what you saw.").waitFor();
  await stopPretending(app);
  await page.reload();
  expect(await state(second)).toMatchObject({ status: "open", consent: "asked" });
  await card("May Jo come at six?").getByRole("button", { name: "No longer needed" }).click();
  await card("May Jo come at six?").waitFor({ state: "hidden" });
  await shown.getByRole("button", { name: "No longer needed" }).click();
  await shown.waitFor({ state: "hidden" });
});

const enable = "Let my agent go on from answers on this computer";
const list = () => page.evaluate(() => window.sowuu.call("listSubscriptions"));

test("work stays on the card until the person lets it run here, once", async () => {
  const title = "Add a reminder for the keys?";
  const path = await ask({
    title,
    otherwise: "You might forget the keys.",
    "step-script": "todo/scripts/add.ts",
    "step-input": JSON.stringify({ title: "Take the keys" }),
  });
  const shown = card(title);
  await shown.getByRole("button", { name: "Do it" }).click();
  await shown.getByText("Nobody will pick this up automatically.").waitFor();
  // Nobody goes on, so it still needs the person.
  await main().getByRole("heading", { level: 1, name: "One thing is waiting for you" }).waitFor();
  await sidebar(/^Overview\s*1$/).waitFor();
  const start = shown.getByRole("button", { name: enable });
  await start.evaluate((button) => (button as HTMLButtonElement).click());
  expect(await list()).toHaveLength(0);
  expect(await state(path)).toMatchObject({ status: "agreed" });
  expect(await demo.cli("laptop", "status")).toContain(title);
  await start.click();
  await shown.waitFor({ state: "hidden", timeout: 30_000 });
  expect(await state(path)).toMatchObject({ status: "done" });
  expect(await demo.cli("laptop", "status")).not.toContain(title);
  expect((await demo.cli("laptop", "ls", "todo")).match(/Take the keys/g)).toHaveLength(1);
  const [subscription] = await list();
  expect(subscription?.devices).toEqual([subscription?.collectors[0]?.id]);
});

test("an answer with work left can resume its source, show a failure and be withdrawn", async () => {
  const [subscription] = await list();
  await demo.cli("laptop", "sub", "set", subscription!.id, "--pause");
  await demo.cli(
    "laptop",
    "ext",
    "set",
    "agent-providers",
    "agent=codex",
    "program=" + join(demo.dir, "missing-agent"),
  );
  const title = "When should the rehearsal begin?";
  const path = await ask({
    title,
    choices: "At six,At seven",
    otherwise: "The time stays open.",
    next: "Write the time in the calendar.",
    until: "2999-01-01",
  });
  const shown = card(title);
  await shown.getByRole("button", { name: "At six" }).click();
  await shown.getByText("The source is paused").waitFor();
  expect((await state(path)).until).toBeUndefined();
  expect((await state(path)).status).toBe("answered");
  await shown.getByRole("button", { name: enable }).click();
  await shown.getByText("Automatic work failed on laptop.").waitFor({ timeout: 30_000 });
  const reason = main().getByText(/missing-agent|Codex:/);
  await reason.waitFor();
  expect(await reason.count()).toBe(1);
  await shown.getByRole("button", { name: title }).click();
  await reason.waitFor();
  await sidebar(/^Overview/).click();
  expect(await list()).toHaveLength(1);
  await shown.getByRole("button", { name: "No longer needed" }).click();
  await shown.waitFor({ state: "hidden" });
  expect((await state(path)).status).toBe("withdrawn");
});

// The agent is a shell script.
test.skipIf(process.platform === "win32")(
  "what was answered and goes on by itself does not count, stands last, and says so in one line",
  async () => {
    // It takes one answer after the other, and never comes to an end with the first.
    const agent = join(demo.dir, "slow-agent");
    fs.writeFileSync(
      agent,
      `#!/bin/sh
case "$*" in
  "features list") echo "shell_tool  stable  true" ;;
  app-server) echo '{"id":2,"result":{"config":{}}}'; cat > /dev/null ;;
  *--help|*status) ;;
  *) exec sleep 600 ;;
esac
`,
      { mode: 0o755 },
    );
    const use = (program: string) =>
      demo.cli("laptop", "ext", "set", "agent-providers", "agent=codex", `program=${program}`);
    await use(agent);
    const draft = { choices: "Yes,No", otherwise: "Nothing changes.", next: "Write it down." };
    const titles = [
      "Shall we oil the gate?",
      "Shall we mow the meadow?",
      "Shall we paint the shed?",
    ];
    const [gate, meadow, shed] = titles as [string, string, string];
    for (const title of titles) await ask({ ...draft, title });
    await card(gate).getByRole("button", { name: "Yes" }).click();
    await card(gate).getByText("An agent goes on from here now.").waitFor({ timeout: 30_000 });
    await card(meadow).getByRole("button", { name: "Yes" }).click();
    await card(meadow).getByText("This computer will pick this up automatically.").waitFor();
    await main().getByRole("heading", { level: 1, name: "One thing is waiting for you" }).waitFor();
    await sidebar(/^Overview\s*1$/).waitFor();
    expect(await main().getByRole("article").first().textContent()).toContain(shed);
    expect(
      await card(meadow)
        .getByText(/saved|pending|waiting/)
        .count(),
    ).toBe(0);
    const said = await demo.cli("laptop", "status");
    expect(said).toMatch(new RegExp(`In progress: .*${meadow.replace("?", "\\?")}`));

    const [subscription] = await list();
    await demo.cli("laptop", "sub", "set", subscription!.id, "--pause");
    await card(meadow).getByText("The source is paused").waitFor();
    await card(gate).getByRole("button", { name: "No longer needed" }).click();
    await main().getByRole("heading", { level: 1, name: "2 things are waiting for you" }).waitFor();
    await sidebar(/^Overview\s*2$/).waitFor();
    for (const title of [meadow, shed]) {
      await card(title).getByRole("button", { name: "No longer needed" }).click();
      await card(title).waitFor({ state: "hidden" });
    }
    await use(join(demo.dir, "missing-agent"));
  },
);

test("only the device that can do the work offers to turn it on", async () => {
  const title = "Which room should I reserve?";
  const path = await ask({
    title,
    choices: "The study,The hall",
    otherwise: "No room reserved.",
    next: "Make a draft.",
  });
  const file = join(path, "index.md");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("device: laptop", "device: studio"));
  await demo.cli("laptop", "scan");
  const shown = card(title);
  await shown.getByRole("button", { name: "The hall" }).click();
  await shown.getByText("Open Sowuu on studio to turn this on there.").waitFor();
  expect(await shown.getByRole("button", { name: enable }).count()).toBe(0);
  await shown.getByRole("button", { name: "No longer needed" }).click();
  await shown.waitFor({ state: "hidden" });
});

test("a step being carried out stays visible without counting as waiting until it stalls", async () => {
  const [subscription] = await list();
  if (subscription?.enabled) {
    await demo.cli("laptop", "sub", "set", subscription.id, "--pause");
  }
  const title = "Send the parcel slip to Mara?";
  const path = await ask({
    title,
    otherwise: "Mara waits for the slip.",
    "step-words": "Send Mara the parcel slip.",
    "step-text": "Hi Mara, your parcel is on its way.",
  });
  const file = join(path, "index.md");
  const until = new Date(Date.now() + 20 * 60_000).toISOString();
  const started = new Date().toISOString();
  fs.writeFileSync(
    file,
    fs
      .readFileSync(file, "utf8")
      .replace(
        "status: open",
        `status: doing\nworkingUntil: ${until}\nworking:\n  id: step1234\n  kind: step\n  by: questions\n  device: laptop\n  time: ${started}\n  answers: []`,
      ),
  );
  await demo.cli("laptop", "scan");
  const shown = card(title);
  await shown.getByText("It is being done now.").waitFor();
  await eventually(async () => {
    const heading = (await main().getByRole("heading", { level: 1 }).textContent())!.trim();
    expect(heading).not.toMatch(/waiting for you/);
    expect((await sidebar(/^Overview/).textContent())!.trim()).toBe("Overview");
  });
  expect(await demo.cli("laptop", "status")).toContain("In progress:");
  expect(await demo.cli("laptop", "status")).toContain("Nothing known waits for the user");

  // Once the step stalls past its timeout, it waits again and is counted.
  const old = new Date(Date.now() - 40 * 60_000).toISOString();
  const expired = new Date(Date.now() - 10 * 60_000).toISOString();
  fs.writeFileSync(
    file,
    fs.readFileSync(file, "utf8").replace(started, old).replace(until, expired),
  );
  await demo.cli("laptop", "scan");
  await shown.getByText("This has been running for too long and may have stopped.").waitFor();
  await main().getByRole("heading", { level: 1, name: "One thing is waiting for you" }).waitFor();
  await sidebar(/^Overview\s*1$/).waitFor();

  // Clean up: mark done so later tests start quiet.
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("status: doing", "status: done"));
  await demo.cli("laptop", "scan");
  await shown.waitFor({ state: "hidden" });
});

test("older-device answers without follow-up work do not stick on the Overview or offer go-on", async () => {
  const title = "Which bench should we paint first?";
  const path = await ask({
    title,
    choices: "North bench,South bench",
    otherwise: "Neither is painted.",
  });
  // Simulate an answer written by an older version before status: done existed.
  const file = join(path, "index.md");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("status: open", "status: answered"));
  await demo.cli("laptop", "scan");
  await card(title).waitFor({ state: "hidden" });
  expect(await demo.cli("laptop", "status")).not.toContain(title);

  // Opening its page shows "Answered.", not pending work or a source offer.
  await sidebar(/^Questions/).click();
  await open(title);
  await main().getByRole("heading", { level: 1, name: title }).waitFor();
  await main().getByText("Answered.", { exact: true }).waitFor();
  expect(await main().getByText("Work is still pending.").count()).toBe(0);
  expect(await main().getByRole("button", { name: enable }).count()).toBe(0);

  // A question file without a status field does not trigger the source offer either.
  fs.writeFileSync(file, "---\ntitle: Manual note\n---\nJust text.\n");
  await demo.cli("laptop", "scan");
  await main().getByRole("heading", { level: 1, name: "Manual note" }).waitFor();
  expect(await main().getByText("Could not check whether this runs automatically.").count()).toBe(
    0,
  );
  await sidebar(/^Overview/).click();
});

test("the card explains offline and older-version remote devices in plain sentences", async () => {
  const title = "Send the choir schedule to Studio?";
  const path = await ask({
    title,
    choices: "Wait,Send later",
    otherwise: "Nothing changes.",
    next: "Update the choir calendar.",
  });
  const file = join(path, "index.md");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("device: laptop", "device: studio"));
  await demo.cli("laptop", "scan");
  const shown = card(title);
  await shown.getByRole("button", { name: "Wait" }).click();
  await shown.getByText("Open Sowuu on studio to turn this on there.").waitFor();

  const baseStatus = await page.evaluate(() => window.sowuu.call("status"));
  const remoteDevice = { id: "dev-studio", name: "Studio", slug: "studio", here: false };
  const baseSub = {
    id: "sub-go-on",
    extension: "questions",
    source: "go-on",
    params: {},
    devices: ["dev-studio"],
    except: [],
    leaving: [],
    interval: 300,
    relation: "own",
    enabled: true,
    twins: [],
    title: enable,
    here: false,
    blocked: null,
    state: {
      running: false,
      lastRun: null,
      lastSuccess: null,
      lastChange: null,
      stored: 0,
      error: null,
      unavailable: false,
      failures: 0,
    },
    values: [],
    collectors: [
      {
        ...remoteDevice,
        leaving: false,
        params: {},
        values: [],
        trouble: null,
        stopped: null as { kind: string; lastSeen?: number } | null,
        away: null as number | null,
      },
    ],
  };

  try {
    await pretend(app, "status", {
      ...baseStatus,
      devices: [...baseStatus.devices, remoteDevice],
    });
    await pretend(app, "listSubscriptions", [baseSub]);
    await page.reload();
    await card(title).getByText("This runs automatically on Studio when it is online.").waitFor();

    // It is asleep since a while. Nothing is old because of that, but nobody goes on either.
    await pretend(app, "listSubscriptions", [
      {
        ...baseSub,
        collectors: [{ ...baseSub.collectors[0], away: Date.now() - 20 * 60_000 }],
      },
    ]);
    await page.reload();
    await card(title)
      .getByText(/^Studio was last seen .+\. It will pick this up when it is back online\.$/)
      .waitFor();
    await main().getByRole("heading", { level: 1, name: "One thing is waiting for you" }).waitFor();

    // Remote computer has been offline for over a day.
    await pretend(app, "listSubscriptions", [
      {
        ...baseSub,
        collectors: [
          {
            ...baseSub.collectors[0],
            stopped: { kind: "unseen", lastSeen: Date.now() - 48 * 3_600_000 },
          },
        ],
      },
    ]);
    await page.reload();
    await card(title)
      .getByText(/^Studio was last seen .+\. It will pick this up when it is back online\.$/)
      .waitFor();

    // Automatic runs paused while the remote device runs an older version that ignores pauses.
    await pretend(app, "status", {
      ...baseStatus,
      devices: [...baseStatus.devices, remoteDevice],
      automaticPause: {
        device: "laptop",
        since: Date.now() - 60_000,
        stopping: false,
        sending: false,
        confirmed: 0,
        pending: [],
        older: ["Studio"],
      },
    });
    await pretend(app, "listSubscriptions", [baseSub]);
    await page.reload();
    await card(title)
      .getByText(
        "Studio runs an older version that keeps running while paused. Update Sowuu there.",
      )
      .waitFor();
  } finally {
    await stopPretending(app);
    await page.reload();
    await card(title).getByRole("button", { name: "No longer needed" }).click();
    await card(title).waitFor({ state: "hidden" });
  }
});

test("card file links open files whose folder and name have other scripts, spaces, or #", async () => {
  const dir = "personal/家人/妈妈 #2";
  const file = `${dir}/吃药 #1.md`;
  demo.write("laptop", `${dir}/index.md`, "# 妈妈\n");
  demo.write("laptop", file, "早上两片。\n");
  await demo.cli("laptop", "scan");

  const title = "要按新单子备药吗？";
  await ask({
    title,
    text: "请先看一下药单。",
    about: join(demo.root("laptop"), file),
    otherwise: "按旧单子。",
  });
  await card(title).getByRole("link", { name: "妈妈 › 吃药 #1" }).click();
  await main().getByText("早上两片。").waitFor();
  await sidebar(/^Overview/).click();
  await card(title).getByRole("button", { name: "No longer needed" }).click();
  await card(title).waitFor({ state: "hidden" });
});

test("after a step finishes, the Overview change line shows the result instead of the question", async () => {
  const title = "Email Nessa about the ferry recording?";
  const path = await ask({
    title,
    text: "On 28 December Nessa asked to check before broadcast.",
    otherwise: "No email goes out.",
    "step-words": "Email nessa@ferry.example.",
    "step-text": "Hi Nessa, may we air your story?",
  });
  const file = join(path, "index.md");
  fs.mkdirSync(join(path, "results"), { recursive: true });
  fs.writeFileSync(
    join(path, "results/2027-01-01T120000-abcd.md"),
    "---\nauthor: questions\ntime: 2027-01-01T12:00:00.000Z\n---\nI sent the email to Nessa.\n",
  );
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("status: open", "status: done"));
  await demo.cli("laptop", "scan");
  await card(title).waitFor({ state: "hidden" });
  const row = main().getByRole("button", { name: new RegExp(title) });
  await row.getByText("I sent the email to Nessa.").waitFor();
  expect(await row.getByText(/On 28 December/).count()).toBe(0);
});
