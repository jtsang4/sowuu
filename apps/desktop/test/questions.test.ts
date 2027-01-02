import * as fs from "node:fs";
import { join } from "node:path";
import type { ElectronApplication, Locator, Page } from "playwright";
import { afterAll, beforeAll, expect, test, vi } from "vite-plus/test";
import { Demo, lineOf, opened } from "./demo.ts";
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

const enable = "Let my agent go on from answers";
const list = () => page.evaluate(() => window.sowuu.call("listSubscriptions"));
/** Lets the window believe that somebody goes on from answers, so that what a click leaves behind stays to be seen. */
async function pretendRunning(): Promise<void> {
  const { devices } = await page.evaluate(() => window.sowuu.call("status"));
  const here = devices.find((device) => device.here)!;
  await pretend(app, "listSubscriptions", [
    {
      id: "sub-go-on",
      extension: "questions",
      source: "go-on",
      params: {},
      enabled: true,
      collectors: [{ id: here.id, name: here.name, here: true, stopped: null, away: null }],
    },
  ]);
  await page.reload();
}

const LINES = Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of the letter.`);
let post: string;
let time: string;
let letter: string;
beforeAll(async () => {
  post = join(demo.dir, process.platform === "win32" ? "post.cmd" : "post");
  fs.writeFileSync(post, process.platform === "win32" ? "@echo ok\r\n" : "#!/bin/sh\necho ok\n", {
    mode: 0o755,
  });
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
    "step-with": post,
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
    await main().getByRole("button", { name: "Dismiss" }).click();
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
  await main().getByRole("link", { name: "Friday post" }).waitFor();
  expect(await main().getByText("About", { exact: true }).count()).toBe(0);
  // Nobody would do it yet, so the page offers to change that first.
  await main()
    .getByText("“Do it” appears here once your agent may go on from answers. See below.")
    .waitFor();
  await main().getByRole("button", { name: enable }).waitFor();
  expect(await main().getByRole("button", { name: "Do it" }).count()).toBe(0);
  await pretendRunning();
  await main()
    .getByText(/once with post(?:\.cmd)?\. It gets full access/)
    .waitFor();
  expect(await main().getByRole("button", { name: enable }).count()).toBe(0);
  await main().getByRole("button", { name: "Do it" }).click();
  await main().getByText("You agreed to this").waitFor();
  await main().getByText("This computer will pick this up automatically.").waitFor();
  await stopPretending(app);
  await page.reload();
  await main().getByRole("button", { name: "Let my agent go on from answers" }).waitFor();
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
  await main().getByRole("button", { name: "Dismiss" }).click();
  await eventually(async () => expect(await state(letter)).toMatchObject({ status: "withdrawn" }));
});

test("a ten-line draft and its only approval button fit together before other answers", async () => {
  const title = "May I email Jo about the new time for our meeting?";
  await ask({
    title,
    otherwise: "Jo might arrive too early.",
    text: "The group moved the meeting to six. Jo still has the first invitation. The last time we met, Jo asked for a reminder before leaving home. I suggest sending a note today so there is time to change the train ticket.",
    instead: "I’ll tell Jo myself,Write a shorter note",
    about: join(demo.root("laptop"), "personal/note/post"),
    "step-with": post,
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
  await pretendRunning();
  const shown = card(title);
  const button = shown.getByRole("button", { name: `Do it ${title}`, exact: true });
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
  await shown.getByRole("button", { name: "Dismiss" }).click();
  await shown.waitFor({ state: "hidden" });
  await stopPretending(app);
});

test("a question with photos is answered without scrolling, and not if one of them is missing", async () => {
  const photo = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1200"><rect width="1600" height="1200" fill="teal"/></svg>`;
  const title = "May we lift the lid?";
  const path = await ask({
    title,
    text: "The owner found a chip.\n\n![Keys](keys.svg)\n\n[![Plate](plate.svg)](plate.svg)",
    otherwise: "It stays closed.",
    instead: "Leave it closed,Ask the owner",
    "step-words": "Lift the lid",
    "step-with": post,
  });
  fs.writeFileSync(join(path, "keys.svg"), photo);
  await demo.cli("laptop", "scan");
  await sidebar(/^Overview/).click();
  await pretendRunning();
  const lid = card(title);
  const openPage = async () => {
    await lid.getByRole("button", { name: title, exact: true }).click();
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

  await stopPretending(app);
  await page.reload();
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
  await main().getByRole("button", { name: "Dismiss" }).click();
  await eventually(async () => expect(await state(path)).toMatchObject({ status: "withdrawn" }));
});

test("the card on the Overview agrees to what it shows, and to nothing that changed meanwhile", async () => {
  const draft = { otherwise: "Nothing is sent.", "step-words": "Write to Jo", "step-with": post };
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
  await pretendRunning();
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
  const settled = await opened(page, "May Jo come at six?");
  await settled.getByRole("button", { name: "Dismiss" }).click();
  await settled.waitFor({ state: "hidden" });
  await shown.getByRole("button", { name: "Dismiss" }).click();
  await shown.waitFor({ state: "hidden" });
});

test("a step is offered only once the person lets somebody do it, and is then done once", async () => {
  const title = "Add a reminder for the keys?";
  const path = await ask({
    title,
    otherwise: "You might forget the keys.",
    "step-script": "todo/scripts/add.ts",
    "step-input": JSON.stringify({ title: "Take the keys" }),
  });
  const shown = card(title);
  const agree = shown.getByRole("button", { name: "Do it" });
  await shown.getByText("Nobody will pick this up automatically.").waitFor();
  expect(await agree.count()).toBe(0);
  await main().getByRole("heading", { level: 1, name: "One thing is waiting for you" }).waitFor();
  await sidebar(/^Overview\s*1$/).waitFor();
  const start = shown.getByRole("button", { name: enable });
  await start.evaluate((button) => (button as HTMLButtonElement).click());
  expect(await list()).toHaveLength(0);
  await start.click();
  // Turning it on agrees to nothing.
  await agree.waitFor();
  await start.waitFor({ state: "hidden" });
  expect(await state(path)).toMatchObject({ status: "open", consent: "asked" });
  expect(await demo.cli("laptop", "status")).toContain(title);
  await agree.click();
  await shown.waitFor({ state: "hidden", timeout: 30_000 });
  await eventually(async () => expect(await state(path)).toMatchObject({ status: "done" }));
  expect(await demo.cli("laptop", "status")).not.toContain(title);
  expect((await demo.cli("laptop", "ls", "todo")).match(/Take the keys/g)).toHaveLength(1);
  const [subscription] = await list();
  expect(subscription?.devices).toEqual([subscription?.collectors[0]?.id]);
});

test("what only the person can do has the text to copy and “Done”, and nothing that an agent would do", async () => {
  const title = "何雯在等你的回复，要现在发微信给她吗？";
  const text = "何雯，伴奏带周四带给你。";
  const path = await ask({
    title,
    otherwise: "她周四会白跑一趟。",
    instead: "周四当面说",
    "step-words": "微信回复何雯",
    "step-text": text,
  });
  const shown = card(title);
  await shown.getByText("For you to do").waitFor();
  expect(await shown.getByRole("button", { name: "Do it" }).count()).toBe(0);
  await shown.getByRole("button", { name: "Copy" }).click();
  await shown.getByRole("button", { name: "Copied" }).waitFor();
  expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe(text);
  expect(await state(path)).toMatchObject({ status: "open", consent: "" });
  await shown.getByRole("button", { name: "周四当面说" }).waitFor();
  await shown.getByRole("button", { name: `Done ${title}`, exact: true }).click();
  await shown.waitFor({ state: "hidden" });
  expect(await state(path)).toMatchObject({ status: "done", consent: "" });
});

test("while its program is gone, a card is for the person, and then offers the step again", async () => {
  const title = "Shall Mara hear of the parcel?";
  const program = join(demo.dir, process.platform === "win32" ? "pigeon.exe" : "pigeon");
  const install = () => fs.writeFileSync(program, "", { mode: 0o755 });
  install();
  const path = await ask({
    title,
    otherwise: "Mara waits for it.",
    "step-words": "Message to Mara",
    "step-text": "Your parcel is here.",
    "step-with": program,
  });
  // The source does the same a little later.
  const look = () =>
    demo.cli(
      "laptop",
      "run",
      join(demo.root("laptop"), "skills/questions/scripts/go-on.ts"),
      `--question=${path}`,
    );
  const shown = card(title);
  await shown.getByRole("button", { name: "Do it" }).waitFor();
  // Whatever it is called, the person sees what would run.
  await shown.getByText(program, { exact: true }).waitFor();
  fs.unlinkSync(program);
  await look();
  await shown.getByText(/^Your agent can’t do this now: pigeon/).waitFor();
  expect(await shown.getByRole("button", { name: "Do it" }).count()).toBe(0);
  await shown.getByRole("button", { name: `Done ${title}`, exact: true }).waitFor();
  install();
  await look();
  await shown.getByRole("button", { name: "Do it" }).waitFor();
  const dismiss = shown.getByRole("button", { name: "Dismiss" });
  await eventually(async () => expect(await dismiss.isEnabled()).toBe(true));
  await dismiss.click();
  await shown.waitFor({ state: "hidden" });
});

test("what could not be done says on its line that it needs the person again", async () => {
  const missing = `program=${join(demo.dir, "missing-agent")}`;
  await demo.cli("laptop", "ext", "set", "agent-providers", "agent=codex", missing);
  const title = "Shall Ben hear of the keys?";
  const other = "Who waters the plants?";
  await ask({
    title,
    otherwise: "Nothing is sent.",
    "step-words": "Message to Ben",
    "step-with": post,
  });
  await ask({ title: other, choices: "Ben,Mara", otherwise: "Nobody does." });
  await lineOf(page, other).waitFor();
  await card(title).getByRole("button", { name: "Do it" }).click();
  await card(other).waitFor();
  await lineOf(page, title).getByText("Needs you again").waitFor({ timeout: 30_000 });
  await card(other).getByRole("button", { name: "Mara" }).click();
  await card(title)
    .getByText(/^This was begun, and nobody knows/)
    .waitFor();
  await card(title).getByRole("button", { name: "Dismiss" }).click();
  await card(title).waitFor({ state: "hidden" });
});

test("what nobody went on from says on its line since when, and what would help", async () => {
  const since = Date.now() - 3 * 86_400_000;
  const draft = { choices: "Yes,No", otherwise: "Nothing changes.", next: "Write it down." };
  for (const title of ["Shall we wax the floor?", "Shall we air the cellar?"])
    await ask({ ...draft, title });
  await lineOf(page, "Shall we air the cellar?").waitFor();
  const overview = await page.evaluate(() => window.sowuu.call("overview"));
  const left = { since, isLate: true, by: null, why: "away", device: "Studio" } as const;
  overview.open.items.at(-1)!.left = left;
  await pretend(app, "overview", overview);
  await page.reload();
  const line = lineOf(page, "Shall we air the cellar?");
  const words = async (of: Locator) => (await of.textContent())!.replace(/\s+/g, " ");
  await eventually(async () =>
    expect(await words(line)).toMatch(
      /Nobody has gone on since .+ Studio can’t be reached\. You can also ask an agent to go on/,
    ),
  );
  await line.click();
  await card("Shall we air the cellar?").getByText("Nobody has gone on since").waitFor();
  Object.assign(overview.open.items.at(-1)!, { left: { ...left, by: "Kiln", isLate: false } });
  await pretend(app, "overview", overview);
  await page.reload();
  await line.getByText("Waiting for Kiln").waitFor();
  await stopPretending(app);
  await page.reload();
  for (const title of ["Shall we wax the floor?", "Shall we air the cellar?"]) {
    await (await opened(page, title)).getByRole("button", { name: "Dismiss" }).click();
    await card(title).waitFor({ state: "hidden" });
  }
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
  // The change of an earlier card says the same on its line.
  const reason = main()
    .getByText(/missing-agent|Codex:/)
    .and(page.locator(":not(button *)"));
  await reason.waitFor();
  expect(await reason.count()).toBe(1);
  await shown.getByRole("button", { name: title, exact: true }).click();
  // The page of the card is an article with this title too, so the card only seems to go for a moment.
  await main().getByRole("heading", { level: 1, name: title }).waitFor();
  await reason.waitFor();
  await sidebar(/^Overview/).click();
  expect(await list()).toHaveLength(1);
  await shown.getByRole("button", { name: "Dismiss" }).click();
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
    const oneWorking = main().getByRole("button", { name: "1 in progress" });
    await oneWorking.waitFor({ timeout: 30_000 });
    expect(await lineOf(page, gate).count()).toBe(0);
    // Unfold, let the in-progress list empty while another card stays open, then fill again: it starts folded.
    await oneWorking.click();
    expect(await oneWorking.getAttribute("aria-expanded")).toBe("true");
    const [subscription] = await list();
    await demo.cli("laptop", "sub", "set", subscription!.id, "--pause");
    await oneWorking.waitFor({ state: "detached" });
    await demo.cli("laptop", "sub", "set", subscription!.id, "--resume");
    await oneWorking.waitFor();
    expect(await oneWorking.getAttribute("aria-expanded")).toBe("false");
    // The next one is open by now.
    await card(meadow).getByRole("button", { name: "Yes" }).click();
    const working = main().getByRole("button", { name: "2 in progress" });
    await working.waitFor();
    expect(await working.getAttribute("aria-expanded")).toBe("false");
    await working.click();
    expect(await working.getAttribute("aria-expanded")).toBe("true");
    await lineOf(page, gate).getByText("In progress").waitFor();
    await lineOf(page, meadow).getByText("In progress").waitFor();
    // They stay in view while something else arrives and goes.
    const path = "Shall we weed the path?";
    await ask({ ...draft, title: path });
    await (await opened(page, path)).getByRole("button", { name: "Dismiss" }).click();
    await card(path).waitFor({ state: "hidden" });
    expect(await working.getAttribute("aria-expanded")).toBe("true");
    await card(shed).waitFor();
    await (await opened(page, gate)).getByText("An agent goes on from here now.").waitFor();
    await (
      await opened(page, meadow)
    )
      .getByText("This computer will pick this up automatically.")
      .waitFor();
    await main().getByRole("heading", { level: 1, name: "One thing is waiting for you" }).waitFor();
    await sidebar(/^Overview\s*1$/).waitFor();
    expect(await main().locator("article, [aria-expanded=false]").first().textContent()).toContain(
      shed,
    );
    expect(
      await card(meadow)
        .getByText(/saved|pending|waiting/)
        .count(),
    ).toBe(0);
    const said = await demo.cli("laptop", "status");
    expect(said).toMatch(new RegExp(`In progress: .*${meadow.replace("?", "\\?")}`));

    await demo.cli("laptop", "sub", "set", subscription!.id, "--pause");
    await card(meadow).getByText("The source is paused").waitFor();
    await (await opened(page, gate)).getByRole("button", { name: "Dismiss" }).click();
    await lineOf(page, meadow).getByText("Waiting for an agent").waitFor();
    await main().getByRole("heading", { level: 1, name: "One thing is waiting for you" }).waitFor();
    await sidebar(/^Overview\s*1$/).waitFor();
    for (const title of [meadow, shed]) {
      await (await opened(page, title)).getByRole("button", { name: "Dismiss" }).click();
      await card(title).waitFor({ state: "hidden" });
    }
    await use(join(demo.dir, "missing-agent"));
  },
);

test("the number falls with each answer, also when nobody goes on by itself", async () => {
  const [subscription] = await list();
  if (subscription?.enabled) await demo.cli("laptop", "sub", "set", subscription.id, "--pause");
  const draft = { choices: "Yes,No", otherwise: "Nothing changes.", next: "Write it down." };
  const titles = ["Shall we oil the gate?", "Shall we mow the meadow?", "Shall we paint the shed?"];
  const [gate, meadow, shed] = titles as [string, string, string];
  for (const title of titles) await ask({ ...draft, title });
  const expectWaiting = async (headline: string, n: number) => {
    await main().getByRole("heading", { level: 1, name: headline }).waitFor();
    await sidebar(new RegExp(`^Overview\\s*${n}$`)).waitFor();
    const said = (await demo.cli("laptop", "status")).split("\n");
    expect(said.filter((line) => line.startsWith("Waiting: "))).toHaveLength(n);
    expect(said.filter((line) => line.startsWith("Waiting for an agent: "))).toHaveLength(3 - n);
  };
  const order = async () => {
    const all = await main().locator("article, [aria-expanded=false]").allTextContents();
    return all.map((text) => titles.find((title) => text.includes(title)));
  };
  await expectWaiting("3 things are waiting for you", 3);
  expect(await order()).toEqual([gate, meadow, shed]);

  await (await opened(page, gate)).getByRole("button", { name: "Yes" }).click();
  await lineOf(page, gate).getByText("Waiting for an agent").waitFor();
  await expectWaiting("2 things are waiting for you", 2);
  expect(await order()).toEqual([meadow, shed, gate]);
  expect(await demo.cli("laptop", "status", "--limit", "1")).toMatch(
    /^Waiting: 1 more\. .+\nIn progress or waiting for others: 1 more\. /m,
  );

  await (await opened(page, meadow)).getByRole("button", { name: "Yes" }).click();
  await expectWaiting("One thing is waiting for you", 1);
  await card(shed).getByRole("button", { name: "Yes" }).click();
  // Nothing needs the person, and nothing is hidden: the first one is open and says what would help.
  await main()
    .getByRole("heading", { level: 1, name: /waiting for you/ })
    .waitFor({ state: "hidden" });
  await sidebar(/^Overview$/).waitFor();
  await card(gate).getByRole("button", { name: enable }).waitFor();
  expect(await demo.cli("laptop", "status")).toContain("Nothing known waits for the user");
  for (const title of titles) {
    await (await opened(page, title)).getByRole("button", { name: "Dismiss" }).click();
    await card(title).waitFor({ state: "hidden" });
  }
});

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
  await shown.getByText("On studio, run this command to turn it on:").waitFor();
  await shown.getByText("sowuu auto add questions/go-on").waitFor();
  expect(await shown.getByRole("button", { name: enable }).count()).toBe(0);
  await shown.getByRole("button", { name: "Dismiss" }).click();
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
    "step-with": post,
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
  const working = main().getByRole("button", { name: "1 in progress" });
  await working.waitFor();
  await working.click();
  const shown = await opened(page, title);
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

  // Opening its page shows the answered line, not pending work or a source offer.
  await sidebar(/^Questions/).click();
  await open(title);
  await main().getByRole("heading", { level: 1, name: title }).waitFor();
  await main()
    .getByText("Answered. An agent sees it the next time it works.", { exact: true })
    .waitFor();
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
  await shown.getByText("On studio, run this command to turn it on:").waitFor();
  await shown.getByText("sowuu auto add questions/go-on").waitFor();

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
    await card(title).getByRole("button", { name: "Dismiss" }).click();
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
  const sources = card(title).getByRole("button", { name: "Details · 1" });
  await sources.waitFor();
  expect(await sources.getAttribute("aria-expanded")).toBe("false");
  await sources.click();
  expect(await sources.getAttribute("aria-expanded")).toBe("true");
  await card(title).getByRole("link", { name: "妈妈 › 吃药 #1" }).click();
  await main().getByText("早上两片。").waitFor();
  await sidebar(/^Overview/).click();
  await card(title).getByRole("button", { name: "Dismiss" }).click();
  await card(title).waitFor({ state: "hidden" });
});

test("after a step finishes, the Overview change line shows the result instead of the question", async () => {
  const title = "Email Nessa about the ferry recording?";
  const path = await ask({
    title,
    text: "On 28 December Nessa asked to check before broadcast.",
    otherwise: "No email goes out.",
    "step-words": "Email nessa@ferry.example.",
    "step-with": post,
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

test("long program names wrap cleanly, expired cards hide the source offer, and keyboard controls work", async () => {
  const longName = "nordic-wheelhouse-automatic-order-submission-program-without-spaces-2027";
  const longProgram = join(demo.dir, process.platform === "win32" ? `${longName}.cmd` : longName);
  fs.writeFileSync(
    longProgram,
    process.platform === "win32" ? "@echo ok\r\n" : "#!/bin/sh\necho ok\n",
    {
      mode: 0o755,
    },
  );
  const longChoice = "Tell Pekka we will pick up the crates ourselves on Friday";
  const title = "Place the long-named order for Mikko’s hub?";
  const path = await ask({
    title,
    otherwise: "Mikko waits.",
    instead: longChoice,
    "step-words": "Order pawl springs",
    "step-text": "nw-pawl-3s x1",
    "step-with": longProgram,
  });
  const [subscription] = await list();
  if (subscription?.enabled) await demo.cli("laptop", "sub", "set", subscription.id, "--pause");
  await sidebar(/^Overview/).click();
  const shown = card(title);
  // Keyboard Enter activates the source offer (trusted event).
  const resume = shown.getByRole("button", { name: enable });
  await resume.waitFor();
  // Right after a card has opened, a key does nothing.
  // It goes away once the key has worked, which a slow machine can show later than the wait below.
  await eventually(async () => {
    if (await resume.isVisible()) await resume.press("Enter", { timeout: 500 });
    await shown
      .getByRole("button", { name: `Do it ${title}`, exact: true })
      .waitFor({ timeout: 1000 });
  });

  // Long program names and long choices stay inside the card without horizontal overflow.
  const overflow = await shown.evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  expect(await shown.getByRole("button", { name: "Copy" }).isVisible()).toBe(true);

  // Keyboard Enter on "Dismiss" works after the brief cooldown.
  const dismiss = shown.getByRole("button", { name: "Dismiss" });
  await eventually(async () => expect(await dismiss.isEnabled()).toBe(true));
  await dismiss.focus();
  await page.keyboard.press("Enter");
  await shown.waitFor({ state: "hidden" });
  expect(await state(path)).toMatchObject({ status: "withdrawn" });

  // An expired open card does not offer to turn on go-on on its resource page.
  const [subNow] = await list();
  if (subNow?.enabled) await demo.cli("laptop", "sub", "set", subNow.id, "--pause");
  const expiredTitle = "Send the expired notice to Jo?";
  const expiredPath = await ask({
    title: expiredTitle,
    otherwise: "Jo missed it.",
    "step-words": "Send notice",
    "step-with": post,
  });
  const expiredFile = join(expiredPath, "index.md");
  fs.writeFileSync(
    expiredFile,
    fs.readFileSync(expiredFile, "utf8").replace("status: open", "status: open\nuntil: 2020-01-01"),
  );
  await demo.cli("laptop", "scan");
  await sidebar(/^Questions/).click();
  await open(expiredTitle);
  await main().getByText("It is too late for an answer. Nothing was done.").waitFor();
  expect(await main().getByRole("button", { name: enable }).count()).toBe(0);
  await main().getByRole("button", { name: "Dismiss" }).click();
  await main().getByText("Nobody has to answer this any more.").waitFor();
});

test("the text of a card that was just opened is there for a screen reader, and a fast second click does nothing", async () => {
  const titles = ["Shall we learn the first song?", "Shall we learn the second song?"];
  for (const title of titles) await ask({ title, choices: "Yes,No", otherwise: "Nothing." });
  await sidebar(/^Overview/).click();
  await lineOf(page, "Question Shall we learn the second song?").focus();
  await page.keyboard.press("Enter");
  const second = page.getByRole("article", { name: "Question Shall we learn the second song?" });
  await second.getByRole("button", { expanded: true }).waitFor();
  await second.getByText("Without an answer: Nothing.").waitFor();
  const choice = second.getByRole("button", { name: "Yes" });
  // That is a second long.
  await vi.waitFor(
    async () =>
      expect(await second.locator("[inert], [aria-hidden=true]:not(svg)").count()).toBe(0),
    { timeout: 700, interval: 50 },
  );
  await choice.evaluate((button: HTMLElement) => button.click());
  expect(await second.count()).toBe(1);
  for (const title of titles) {
    await (await opened(page, title)).getByRole("button", { name: "Dismiss" }).click();
    await card(title).waitFor({ state: "hidden" });
  }
});

test("typing on a step card offers 'Do it with this change', shows progress then what was sent, and names script updates", async () => {
  const title = "Ask KB Audiology to move Alistair’s review?";
  const path = await ask({
    title,
    otherwise: "The appointment stands.",
    "step-words": "Mail to KB Audiology",
    "step-text": "Hi, could we move Alistair’s 10 March review?",
    "step-with": post,
  });
  await sidebar(/^Overview/).click();
  await pretendRunning();
  try {
    const shown = card(title);
    const box = shown.getByRole("textbox", { name: "Answer" });
    await box.waitFor();
    expect(await shown.getByRole("button", { name: "Do it with this change" }).count()).toBe(0);
    await box.fill("Say any morning after the 13th, not 15th or 16th.");
    const changeBtn = shown.getByRole("button", { name: "Do it with this change" });
    await changeBtn.waitFor();
    await eventually(async () =>
      expect(await shown.getByRole("button", { name: "Dismiss" }).isEnabled()).toBe(true),
    );
    // Enter neither agrees nor files these words as a mere answer. It asks which of the two they are.
    expect(await shown.getByRole("alert").count()).toBe(0);
    await box.press("Enter");
    await shown.getByRole("alert").getByText("Do it with this change, or only answer?").waitFor();
    expect(await state(path)).toMatchObject({ status: "open", consent: "asked" });
    // Other words are not asked about before Enter.
    await box.fill("Say any morning after the 13th.");
    expect(await shown.getByRole("alert").count()).toBe(0);
    await box.fill("Say any morning after the 13th, not 15th or 16th.");
    await changeBtn.click();
    await eventually(async () => expect((await state(path)).status).toBe("agreed"));
    expect((await state(path)).agreed).toMatchObject({
      change: "Say any morning after the 13th, not 15th or 16th.",
    });

    // While in progress, shows "In progress" and "Original proposal".
    await sidebar(/^Questions/).click();
    await open(title);
    await main().getByText("In progress", { exact: true }).waitFor();
    await main().getByText("Original proposal", { exact: true }).waitFor();

    // Once sent, shows their words above what was sent and hides the old proposal.
    fs.mkdirSync(join(path, "results"), { recursive: true });
    fs.writeFileSync(
      join(path, "results/2027-03-01T204300-abcd.md"),
      '---\nauthor: "questions"\ntime: 2027-03-01T20:43:00.000Z\n---\nMail to KB Audiology\n\n> Could we move Alistair’s review to any morning after 13 March?\n\nSent.\n',
    );
    const indexFile = join(path, "index.md");
    fs.writeFileSync(
      indexFile,
      fs.readFileSync(indexFile, "utf8").replace("status: agreed", "status: done"),
    );
    await demo.cli("laptop", "scan");
    await main()
      .getByText("Could we move Alistair’s review to any morning after 13 March?")
      .waitFor();
    expect(await main().getByText("Original proposal").count()).toBe(0);
    expect(await main().getByText("Hi, could we move Alistair’s 10 March review?").count()).toBe(0);

    // A reopened card from a script update says the program updated and what it sends is the same.
    const updTitle = "Confirm Sharon’s visit?";
    const updPath = await ask({
      title: updTitle,
      otherwise: "Sharon does not hear back.",
      "step-words": "Mail to Sharon",
      "step-text": "Hi Sharon, thanks for looking in on Dad.",
      "step-with": post,
    });
    const updFile = join(updPath, "index.md");
    fs.writeFileSync(
      updFile,
      fs
        .readFileSync(updFile, "utf8")
        .replace("status: open", "status: open\ntrouble:\n  kind: changed\n  what: script"),
    );
    await demo.cli("laptop", "scan");
    await sidebar(/^Questions/).click();
    await open(updTitle);
    await main()
      .getByText(
        "Not done, because the program that does this was updated. What it sends is the same.",
      )
      .waitFor();
    await main().getByRole("button", { name: "Do it", exact: true }).waitFor();
    await main().getByRole("button", { name: "Dismiss" }).click();
    await main().getByText("Nobody has to answer this any more.").waitFor();
  } finally {
    await stopPretending(app);
  }
});

test("overview cards omit Without an answer when there is text, and fold familiar programs behind Details", async () => {
  const note = "personal/note/lynne-quote/index.md";
  demo.write("laptop", note, "# Lynne quote\n\n$48 a head.\n");
  await demo.cli("laptop", "scan");
  const about = join(demo.root("laptop"), note);

  const first = "Ask Lynne to hold $48?";
  const firstPath = await ask({
    title: first,
    text: "Lynne raised the price to $55.",
    about,
    otherwise: "Dinner is billed at $55.",
    "step-words": "Update dinner note",
    "step-script": "todo/scripts/edit.ts",
    "step-input": JSON.stringify({
      to: "lynne@example.com",
      subject: "Price",
      text: "Please hold $48.",
      "reply-to": "m6",
    }),
  });
  await sidebar(/^Overview/).click();
  await pretendRunning();
  try {
    const c1 = await opened(page, first);
    await c1.getByText("with edit.ts of todo").waitFor();
    // First-time program: not folded, shows full path, all values, and rights note; Without an answer folded behind Details.
    await c1.getByText("todo/scripts/edit.ts").waitFor();
    await c1.getByText("m6").waitFor();
    await c1.getByText("Run this script once with these exact values.").waitFor();
    expect(await c1.getByText(/Without an answer/).count()).toBe(0);
    // Still shown directly on the card's own page.
    await c1.getByRole("button", { name: first, exact: true }).click();
    await main().getByText("Without an answer: Dinner is billed at $55.").waitFor();
    await sidebar(/^Overview/).click();

    // Record prior consent to todo/scripts/edit.ts and settle first card.
    fs.writeFileSync(
      join(firstPath, "index.md"),
      fs
        .readFileSync(join(firstPath, "index.md"), "utf8")
        .replace("status: open", "status: done")
        .replace("consent: asked", "consent: given"),
    );
    await demo.cli("laptop", "scan");
    await card(first).waitFor({ state: "hidden" });

    // Second card using the same familiar program folds path, rights, Without an answer, and sources behind Details (keeping all values visible).
    const second = "Confirm Sue is on the dinner list?";
    await ask({
      title: second,
      text: "Sue asked whether she and Jim are on Bev's list.",
      about,
      otherwise: "Sue does not know.",
      "step-words": "Update Sue note",
      "step-script": "todo/scripts/edit.ts",
      "step-input": JSON.stringify({
        to: "sue@example.com",
        subject: "Dinner",
        text: "Yes, you and Jim are on the list.",
        "reply-to": "m9",
      }),
    });
    const c2 = await opened(page, second);
    await c2.getByText("with edit.ts of todo").waitFor();
    await c2.getByText("sue@example.com").waitFor();
    await c2.getByText("Yes, you and Jim are on the list.").waitFor();
    await c2.getByText("m9").waitFor();
    const details = c2.getByRole("button", { name: "Details · 1" });
    await details.waitFor();
    expect(await details.getAttribute("aria-expanded")).toBe("false");
    expect(await c2.getByText("todo/scripts/edit.ts").count()).toBe(0);
    expect(await c2.getByText("Run this script once with these exact values.").count()).toBe(0);
    expect(await c2.getByText(/Without an answer/).count()).toBe(0);
    expect(await c2.getByRole("link", { name: "Lynne quote" }).count()).toBe(0);

    // Expanding Details reveals full path, rights note, Without an answer, and source link in place.
    await details.click();
    expect(await details.getAttribute("aria-expanded")).toBe("true");
    await c2.getByText("todo/scripts/edit.ts").waitFor();
    await c2.getByText("Run this script once with these exact values.").waitFor();
    await c2.getByText("Without an answer: Sue does not know.").waitFor();
    await c2.getByRole("link", { name: "Lynne quote" }).waitFor();

    await c2.getByRole("button", { name: "Dismiss" }).click();
    await c2.waitFor({ state: "hidden" });

    // Trouble (e.g. changed after consent) is NOT folded even for a familiar program.
    const third = "Resend updated mail to Sue?";
    const thirdPath = await ask({
      title: third,
      text: "The script changed since you agreed.",
      otherwise: "Nothing goes out.",
      "step-words": "Update Sue note",
      "step-script": "todo/scripts/edit.ts",
      "step-input": JSON.stringify({ to: "sue@example.com", text: "Updated.", "reply-to": "m10" }),
    });
    fs.writeFileSync(
      join(thirdPath, "index.md"),
      fs
        .readFileSync(join(thirdPath, "index.md"), "utf8")
        .replace("status: open", "status: open\ntrouble:\n  kind: changed\n  what: script"),
    );
    await demo.cli("laptop", "scan");
    const c3 = await opened(page, third);
    await c3.getByText("todo/scripts/edit.ts").waitFor();
    await c3.getByText("Run this script once with these exact values.").waitFor();
    await c3.getByRole("button", { name: "Dismiss" }).click();
    await c3.waitFor({ state: "hidden" });
  } finally {
    await stopPretending(app);
  }
});

test("cards say when nobody goes on automatically, only where true, before and after answering", async () => {
  const stays = "Your answer stays here. An agent sees it the next time it works.";
  const answered = "Answered. An agent sees it the next time it works.";
  const [subscription] = await list();
  if (subscription?.enabled) await demo.cli("laptop", "sub", "set", subscription.id, "--pause");

  // 1. Open with next and go-on off: shows quiet line below reply, no offer before answer; after answer stays open with line + offer.
  const withNext = "Send the revised quote to Lin?";
  await ask({
    title: withNext,
    choices: "Send it,Wait until Monday",
    otherwise: "Lin waits.",
    next: "Follow up based on the answer.",
  });
  await sidebar(/^Overview/).click();
  const cNext = await opened(page, withNext);
  await cNext.getByText(stays, { exact: true }).waitFor();
  expect(await cNext.getByRole("button", { name: enable }).count()).toBe(0);
  // Placed below the reply form so answer buttons do not shift.
  const replyBox = await cNext.locator("form.reply").boundingBox();
  const noteBox = await cNext.getByText(stays, { exact: true }).boundingBox();
  expect(noteBox!.y).toBeGreaterThanOrEqual(replyBox!.y + replyBox!.height - 1);

  await cNext.getByRole("button", { name: "Wait until Monday" }).click();
  await cNext.getByText(answered, { exact: true }).waitFor();
  await cNext.getByRole("button", { name: enable }).waitFor();
  expect(await cNext.getByText(stays).count()).toBe(0);
  await cNext.getByRole("button", { name: "Dismiss" }).click();
  await cNext.waitFor({ state: "hidden" });

  // 2. Open with next and go-on on: says nothing new.
  const withNextOn = "Book the rehearsal hall for Thursday?";
  await ask({
    title: withNextOn,
    choices: "Yes,Skip this week",
    otherwise: "No hall booked.",
    next: "Reserve the hall.",
  });
  await pretendRunning();
  try {
    const cOn = await opened(page, withNextOn);
    await cOn.getByRole("button", { name: "Yes" }).waitFor();
    expect(await cOn.getByText(stays).count()).toBe(0);
    await cOn.getByRole("button", { name: "Dismiss" }).click();
    await cOn.waitFor({ state: "hidden" });

    // 3. Open without next or step, even while go-on is on: still shows the line before and after answering.
    const noNext = "Keep the green cover or the blue one?";
    await ask({
      title: noNext,
      choices: "Green,Blue",
      otherwise: "Stays green.",
    });
    const cNoNext = await opened(page, noNext);
    await cNoNext.getByText(stays, { exact: true }).waitFor();
    await cNoNext.getByRole("button", { name: `Blue ${noNext}`, exact: true }).click();
    // Without follow-up work, answering removes the card from Overview immediately.
    await cNoNext.waitFor({ state: "hidden" });
    await sidebar(/^Questions/).click();
    await open(noNext);
    await main().getByText(answered, { exact: true }).waitFor();
    expect(await main().getByRole("button", { name: enable }).count()).toBe(0);
    await sidebar(/^Overview/).click();
  } finally {
    await stopPretending(app);
  }

  // 4. "Yours" without next: neither open nor answered shows the agent-sees-it sentence.
  const yoursOnly = "Call Mr. Zhou about the beam drawings?";
  await ask({
    title: yoursOnly,
    otherwise: "Drawings stay late.",
    "step-words": "Call Mr. Zhou",
    "step-text": "Hi Mr. Zhou, please send the stamped beam drawings today.",
  });
  const cYours = await opened(page, yoursOnly);
  await cYours.getByRole("button", { name: "Copy" }).waitFor();
  expect(await cYours.getByText(stays).count()).toBe(0);
  await cYours.getByRole("button", { name: "Done" }).click();
  await cYours.waitFor({ state: "hidden" });
  await sidebar(/^Questions/).click();
  await open(yoursOnly);
  await main().getByText("Answered.", { exact: true }).waitFor();
  expect(await main().getByText(answered).count()).toBe(0);
  await sidebar(/^Overview/).click();

  // 5. "Yours" WITH next and go-on off: shows the line.
  const yoursWithNext = "Text Mr. Zhou about the lighting add-on?";
  await ask({
    title: yoursWithNext,
    otherwise: "Lighting add-on waits.",
    "step-words": "Message Mr. Zhou",
    "step-text": "Please confirm the 32 spotlights add-on.",
    next: "Update the budget once sent.",
  });
  const cYoursNext = await opened(page, yoursWithNext);
  await cYoursNext.getByText(stays, { exact: true }).waitFor();
  await cYoursNext.getByRole("button", { name: "Dismiss" }).click();
  await cYoursNext.waitFor({ state: "hidden" });

  // 6. Approved step with go-on off: Step.svelte already has its line, so no duplicate line below reply.
  const stepOff = "Mail the final floor plan to Lin?";
  await ask({
    title: stepOff,
    otherwise: "Lin waits.",
    "step-words": "Mail floor plan",
    "step-with": post,
    "step-text": "Attached is the final floor plan.",
  });
  const cStep = await opened(page, stepOff);
  await cStep
    .getByText("“Do it” appears here once your agent may go on from answers. See below.")
    .waitFor();
  expect(await cStep.getByText(stays).count()).toBe(0);
  await cStep.getByRole("button", { name: "Dismiss" }).click();
  await cStep.waitFor({ state: "hidden" });
});
