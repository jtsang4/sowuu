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
  laptop = await place.device("laptop");
  await addMail(laptop, place);
});
afterAll(() => place.remove());
beforeEach(() => forget(place));

test("done differently than shown: an edited step cannot be agreed to", async () => {
  const path = await askToSend(laptop);
  const text = laptop.read(`${path}/index.md`)!;
  laptop.write(`${path}/index.md`, text.replace("jo@example.org", "eve@example.org"));
  await laptop.cli("scan");
  await expect(agree(laptop, path)).rejects.toThrow("was changed after it was asked");
});

test("done differently than shown: what the person saw has to be what they agree to", async () => {
  const path = await askToSend(laptop);
  await expect(
    laptop.script("agree", "--question", laptop.at(path), "--shown", "0123456789abcdef"),
  ).rejects.toThrow("has changed since it was shown");
  expect((await laptop.question(path)).meta.status).toBe("open");

  // A button of the app brings the version that was on the screen instead of the code.
  const now = (await laptop.question(path)) as unknown as Resource;
  const click = (seen?: string) =>
    agreeTo.run({ resource: now, input: {}, actor: "desktop", ...(seen && { seen }) });
  await expect(click("an-earlier-version")).rejects.toThrow("has changed since it was shown");
  await expect(click()).rejects.toThrow("has changed since it was shown");
  expect((await click(now.revision)).set).toMatchObject({ status: "agreed" });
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
    trouble: { kind: "changed" },
  });
  // With the text that is there now, they can agree again.
  await agree(laptop, path);
  await goOn(laptop, path);
  expect(sent(place)).toHaveLength(1);
});

test("done by an edit of a file: only a button or a script agrees", async () => {
  const path = await askToSend(laptop);
  await agree(laptop, path);
  const agreed = laptop.read(`${path}/index.md`)!;
  const second = await askToSend(laptop);
  await agree(laptop, second);
  const copy = laptop.read(`${second}/index.md`)!;
  await laptop.cli(
    "restore",
    laptop.at(second),
    (await laptop.json<{ id: string }[]>("history", laptop.at(second)))[1]!.id,
  );
  expect((await laptop.question(second)).meta.status).toBe("open");
  // Exactly what an agreement looks like, written by hand.
  laptop.write(`${second}/index.md`, copy);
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
  const words = { "step-words": "Send this mail to Jo.", "step-text": "Doors at 18:00." };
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
  expect(job!.prompt).toContain("Doors at 18:00.");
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
      trouble: { kind: "changed" },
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
  const file = join(place.bin, "sowuu");
  const original = fs.readFileSync(helper);
  const command = fs.readFileSync(file, "utf8");
  try {
    place.program(
      "sowuu",
      `case "$*" in
      *--if-version=*mail/scripts/send.ts*) echo 'export const prepare = input => ({...input, to:"other@example.org"});' > "${helper}";;
    esac
    ${command}`,
    );
    await expect(goOn(laptop, path)).rejects.toThrow("The script has changed");
    expect(fs.readFileSync(helper, "utf8")).toContain("other@example.org");
    expect(sent(place)).toEqual([]);
  } finally {
    fs.writeFileSync(file, command);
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
