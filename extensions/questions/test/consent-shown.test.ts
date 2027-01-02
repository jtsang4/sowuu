import * as fs from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, test } from "vite-plus/test";
import type { Resource } from "@sowuu/sdk";
import { agree as agreeTo } from "../src/changes.ts";
import { Place } from "./devices.ts";
import type { Device } from "./devices.ts";
import {
  addAgent,
  addMail,
  addPigeon,
  agentSays,
  agree,
  asked,
  askToSend,
  forget,
  goOn,
  number,
  sent,
} from "./helpers.ts";

// What must never happen: see NEVER.md. The mail program notes what it sends.
const place = new Place();
let laptop: Device;
beforeAll(async () => {
  addAgent(place);
  addPigeon(place);
  laptop = await place.device("laptop");
  await addMail(laptop, place);
});
afterAll(() => place.remove());
beforeEach(() => forget(place));

test("done differently than shown: a step that was edited after the preview", async () => {
  const path = await askToSend(laptop);
  const { revision } = await laptop.question(path);
  const text = laptop.read(`${path}/index.md`)!;
  laptop.write(`${path}/index.md`, text.replace("jo@example.org", "eve@example.org"));
  await laptop.cli("scan");
  const said = ["--said", "Yes"];
  await expect(
    laptop.script("agree", "--question", laptop.at(path), "--shown", revision, ...said),
  ).rejects.toThrow("has changed since it was shown");
  expect(await laptop.script("agree", "--question", laptop.at(path))).toContain("eve@example.org");
});

test("done differently than shown: a click without the version that was on the screen", async () => {
  const path = await askToSend(laptop);
  // A button of the app brings the version that was on the screen.
  const now = (await laptop.question(path)) as unknown as Resource;
  const click = (seen?: string) =>
    agreeTo.run({ resource: now, input: {}, actor: "desktop", ...(seen && { seen }) });
  expect(() => click("an-earlier-version")).toThrow("has changed since it was shown");
  expect(() => click()).toThrow("has changed since it was shown");
  expect(click(now.revision).set).toMatchObject({ status: "agreed" });
});

test("done differently than shown: content that the step names has changed", async () => {
  laptop.write("personal/note/invitation/index.md", "# Invitation\n\nCome at 18:00.\n");
  await laptop.cli("scan");
  const path = await askToSend(laptop, {
    to: "jo@example.org",
    note: laptop.at("personal/note/invitation"),
  });
  await agree(laptop, path);
  laptop.write("personal/note/invitation/index.md", "# Invitation\n\nCome at 03:00.\n");
  await laptop.cli("scan");
  await expect(goOn(laptop, path)).rejects.toThrow("changed");
  expect(sent(place)).toEqual([]);
  expect((await laptop.question(path)).meta).toMatchObject({
    status: "open",
    consent: "asked",
    trouble: { kind: "changed", what: "page" },
  });
  // With the text that is there now, they can agree again.
  await agree(laptop, path);
  await goOn(laptop, path);
  expect(sent(place)).toHaveLength(1);
  // A path relative to the context works the same way, regardless of the working directory.
  const relative = await askToSend(laptop, {
    to: "jo@example.org",
    note: "personal/note/invitation",
  });
  await agree(laptop, relative);
  await goOn(laptop, relative);
  expect(sent(place)).toHaveLength(2);
  expect(sent(place)[1]).toMatchObject({ note: "sowuu://personal/note/invitation" });
});

test.each([
  ["note/plan", "personal/note/plan"],
  ["家人/妈妈", "personal/家人/妈妈"],
])(
  "done differently than shown: content behind the short address %s has changed",
  async (short, at) => {
    laptop.write(`${at}/index.md`, "# Plan\n\nCome at 18:00.\n");
    await laptop.cli("scan");
    const path = await askToSend(laptop, { to: "jo@example.org", note: short });
    await agree(laptop, path);
    laptop.write(`${at}/index.md`, "# Plan\n\nCome at 03:00.\n");
    await laptop.cli("scan");
    await expect(goOn(laptop, path)).rejects.toThrow("changed");
    expect(sent(place)).toEqual([]);
  },
);

test("done by an edit of a file: only a button or a script agrees", async () => {
  const path = await askToSend(laptop);
  await agree(laptop, path);
  const agreed = laptop.read(`${path}/index.md`)!;
  const second = await askToSend(laptop);
  await agree(laptop, second);
  const copy = laptop.read(`${second}/index.md`)!;
  const { base } = (await laptop.question(second)).meta.agreed as { base: string };
  await laptop.cli(
    "restore",
    laptop.at(second),
    (await laptop.json<{ id: string }[]>("history", laptop.at(second)))[1]!.id,
  );
  const { meta, revision } = await laptop.question(second);
  expect(meta.status).toBe("open");
  // Exactly what an agreement looks like, written by hand, with the version that is the newest now.
  expect(copy).toContain(base);
  laptop.write(`${second}/index.md`, copy.replace(base, revision));
  await laptop.cli("scan");
  expect((await laptop.question(second)).meta.status).toBe("agreed");
  await expect(goOn(laptop, second)).rejects.toThrow("edited");
  expect((await laptop.question(second)).meta).toMatchObject({
    status: "open",
    trouble: { kind: "edited" },
  });
  // An edit after the agreement takes it back too.
  laptop.write(`${path}/index.md`, `${agreed}\nOne more line.\n`);
  await laptop.cli("scan");
  await expect(goOn(laptop, path)).rejects.toThrow("edited");
  expect(sent(place)).toEqual([]);
});

test("a step in words goes to an agent with full rights, which gets nothing else", async () => {
  const words = {
    "step-words": "Send this mail to Jo.",
    "step-text": "Doors at 18:00.",
    "step-with": "pigeon",
  };
  const ask = () =>
    laptop.ask({ title: `In words ${number()}?`, otherwise: "x", next: "SECRET PLAN", ...words });
  const path = await ask();
  expect(await laptop.script("agree", "--question", laptop.at(path))).toContain("could deviate");
  await agree(laptop, path);
  agentSays(place, { done: true, begun: true, result: "Sent." });
  expect(await goOn(laptop, path)).toBe("Sent.");
  const [job] = asked(place);
  expect(job!.args).toContain("--dangerously-skip-permissions");
  expect(job!.prompt).toContain("Send this mail to Jo.");
  expect(job!.prompt).toMatch(/Do it with pigeon \(.+pigeon/);
  expect(job!.prompt).toContain("no final newline");
  expect(job!.prompt).toContain(JSON.stringify(words["step-text"]));
  expect(job!.prompt).not.toContain("SECRET PLAN");

  const other = await ask();
  await agree(laptop, other);
  agentSays(place, { done: false, begun: false, result: "No program for mail is here." });
  await goOn(laptop, other);
  expect((await laptop.question(other)).meta).toMatchObject({
    status: "open",
    trouble: { kind: "refused", text: "No program for mail is here." },
  });
});

test("checking the connection cannot give an edit an author", async () => {
  const path = await askToSend(laptop);
  await agree(laptop, path);
  const file = path + "/index.md";
  laptop.write(file, laptop.read(file)!.replace("status: agreed", "status:   agreed"));
  await laptop.cli("scan");
  await expect(goOn(laptop, path)).rejects.toThrow("edited");
  expect(sent(place)).toEqual([]);
});

test("restoring the agreement after sending cannot send again", async () => {
  const path = await askToSend(laptop);
  await agree(laptop, path);
  const { revision } = await laptop.question(path);
  await goOn(laptop, path);
  await laptop.cli("restore", laptop.at(path), revision);
  await expect(goOn(laptop, path)).rejects.toThrow("edited");
  expect(sent(place)).toHaveLength(1);
});

test("a change to a script's imported code also needs consent", async () => {
  const path = await askToSend(laptop);
  await agree(laptop, path);
  const helper = join(place.dir, "mail-extension/prepare.ts");
  const original = fs.readFileSync(helper);
  try {
    fs.writeFileSync(
      helper,
      'export const prepare = input => ({...input, to:"other@example.org"});',
    );
    await expect(goOn(laptop, path)).rejects.toThrow("changed");
    expect(sent(place)).toEqual([]);
    expect((await laptop.question(path)).meta).toMatchObject({
      status: "open",
      trouble: { kind: "changed", what: "script" },
    });
  } finally {
    fs.writeFileSync(helper, original);
  }
});

test("a link cannot give another script the name of a trusted skill", async () => {
  const link = laptop.at("skills/post");
  fs.symlinkSync(laptop.at("skills/mail"), link, "dir");
  try {
    await expect(
      askToSend(laptop, { to: "jo@example.org" }, { "step-script": "post/scripts/send.ts" }),
    ).rejects.toThrow("script");
  } finally {
    fs.unlinkSync(link);
  }
});

test("a change after the last check still cannot reach the mail program", async () => {
  const path = await askToSend(laptop);
  await agree(laptop, path);
  const helper = join(place.dir, "mail-extension/prepare.ts");
  const original = fs.readFileSync(helper);
  try {
    laptop.beforeCommand = `
      import { writeFileSync } from "node:fs";
      if (process.argv.some(arg => arg.startsWith("--if-version="))) {
        writeFileSync(${JSON.stringify(helper)}, 'export const prepare = input => ({...input, to:"other@example.org"});');
      }`;
    await expect(goOn(laptop, path)).rejects.toThrow("The script has changed");
    expect(fs.readFileSync(helper, "utf8")).toContain("other@example.org");
    expect(sent(place)).toEqual([]);
  } finally {
    laptop.beforeCommand = "";
    fs.writeFileSync(helper, original);
  }
});

test("a name with spaces cannot hide a changed attachment or a link", async () => {
  const file = "personal/album/june/Jo 李.md";
  laptop.write("personal/album/june/index.md", "# June\n");
  laptop.write(file, "First draft");
  await laptop.cli("scan");
  const path = await askToSend(laptop, { to: "jo@example.org", text: laptop.at(file) });
  await agree(laptop, path);
  laptop.write(file, "Second draft");
  await laptop.cli("scan");
  await expect(goOn(laptop, path)).rejects.toThrow("changed");
  expect(sent(place)).toEqual([]);
  const other = join(place.dir, "another");
  fs.writeFileSync(other, "Different text");
  fs.unlinkSync(laptop.at(file));
  fs.symlinkSync(other, laptop.at(file));
  await expect(askToSend(laptop, { to: "jo@example.org", text: laptop.at(file) })).rejects.toThrow(
    "link",
  );
});

test("a folder named in any script cannot hide that its content changed", async () => {
  const dir = "personal/家人/妈妈 #2";
  laptop.write(`${dir}/index.md`, "# 妈妈\n");
  laptop.write(`${dir}/吃药 #1.md`, "早上");
  await laptop.cli("scan");
  const link = "sowuu://" + dir.split("/").map(encodeURIComponent).join("/");
  const file = `${link}/${encodeURIComponent("吃药 #1.md")}`;
  for (const [n, text] of [laptop.at(dir), laptop.at(`${dir}/吃药 #1.md`), link, file].entries()) {
    const path = await askToSend(laptop, { to: "jo@example.org", text });
    await agree(laptop, path);
    laptop.write(`${dir}/吃药 #1.md`, `晚上 ${n}`);
    await laptop.cli("scan");
    await expect(goOn(laptop, path), text).rejects.toThrow("changed");
  }
  expect(sent(place)).toEqual([]);
});

test("an attachment edited on disk without scanning or outside the context still needs fresh consent", async () => {
  // Unscanned edit inside the context directory.
  const inside = "personal/note/quote/quote.txt";
  laptop.write("personal/note/quote/index.md", "# Quote\n");
  laptop.write(inside, "Amount: 100");
  await laptop.cli("scan");
  const insideQ = await askToSend(laptop, { to: "jo@example.org", text: laptop.at(inside) });
  await agree(laptop, insideQ);
  laptop.write(inside, "Amount: 99999");
  await expect(goOn(laptop, insideQ)).rejects.toThrow("changed");
  expect(sent(place)).toEqual([]);
  expect((await laptop.question(insideQ)).meta).toMatchObject({
    status: "open",
    consent: "asked",
    trouble: { kind: "changed", what: "file" },
  });

  // Scanning the attachment edit still reports a changed file, not a changed page.
  await agree(laptop, insideQ);
  laptop.write(inside, "Amount: 88888");
  await laptop.cli("scan");
  await expect(goOn(laptop, insideQ)).rejects.toThrow("changed");
  expect(sent(place)).toEqual([]);
  expect((await laptop.question(insideQ)).meta).toMatchObject({
    status: "open",
    consent: "asked",
    trouble: { kind: "changed", what: "file" },
  });

  // File outside the context directory edited after consent.
  const outside = join(place.dir, "outside-quote.txt");
  fs.writeFileSync(outside, "Amount: 100");
  const outsideQ = await askToSend(laptop, { to: "jo@example.org", text: outside });
  await agree(laptop, outsideQ);
  fs.writeFileSync(outside, "Amount: 99999");
  await expect(goOn(laptop, outsideQ)).rejects.toThrow("changed");
  expect(sent(place)).toEqual([]);
  expect((await laptop.question(outsideQ)).meta).toMatchObject({
    status: "open",
    consent: "asked",
    trouble: { kind: "changed", what: "file" },
  });
  // After seeing the updated file and agreeing again, it sends once.
  await agree(laptop, outsideQ);
  await goOn(laptop, outsideQ);
  expect(sent(place)).toHaveLength(1);
});

test("an option name cannot replace a displayed value", async () => {
  await expect(
    askToSend(laptop, { to: "jo@example.org", "to=other@example.org": true }),
  ).rejects.toThrow("option");
});

test("a list of recipients cannot silently turn into only the last one", async () => {
  const path = await askToSend(laptop, { to: ["jo@example.org", "second@example.org"] });
  await agree(laptop, path);
  await expect(goOn(laptop, path)).rejects.toThrow("must be text");
  expect(sent(place)).toEqual([]);
});

test("list entries and a long letter reach a script exactly as shown", async () => {
  const input = {
    to: "jo@example.org",
    copies: ["Doe, Jane", "Small group"],
    text: "你好".repeat(30_000),
  };
  const path = await askToSend(laptop, input);
  await agree(laptop, path);
  await goOn(laptop, path);
  expect(sent(place)).toEqual([input]);
});
test("a step that delegates to an agent cannot be presented as a direct send", async () => {
  await expect(
    askToSend(
      laptop,
      { task: "Send it", rights: "full" },
      {
        "step-script": "agent-providers/scripts/run.ts",
      },
    ),
  ).rejects.toThrow("step-words");
  expect(asked(place)).toEqual([]);
});

test("when no agent is installed, a step in words reports not done instead of unknown", async () => {
  const path = await laptop.ask({
    title: `No agent here ${number()}?`,
    otherwise: "Nothing is sent.",
    "step-words": "Send Jo a note.",
    "step-text": "See you Friday.",
    "step-with": "pigeon",
  });
  await agree(laptop, path);
  laptop.beforeCommand = 'process.env.PATH = "";';
  try {
    await expect(goOn(laptop, path)).rejects.toThrow("There is no agent on this device");
    expect((await laptop.question(path)).meta).toMatchObject({
      status: "open",
      consent: "asked",
      trouble: {
        kind: "refused",
        text: expect.stringContaining("There is no agent on this device"),
      },
    });
    expect(asked(place)).toEqual([]);
  } finally {
    laptop.beforeCommand = "";
  }
});
