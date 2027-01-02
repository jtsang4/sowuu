import * as fs from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, test } from "vite-plus/test";
import { Place } from "./devices.ts";
import type { Device } from "./devices.ts";
import { addAgent, addMail, agentSays, answer, askToSend, forget, goOn, sent } from "./helpers.ts";

const place = new Place();
let laptop: Device;

beforeAll(async () => {
  addAgent(place);
  laptop = await place.device("laptop");
  await addMail(laptop, place);
}, 120_000);
afterAll(() => place.remove());
beforeEach(() => forget(place));

async function agreeWithChange(path: string, change: string) {
  const preview = await laptop.script("agree", "--question", laptop.at(path));
  const [, shown = ""] = /--shown (\w+)/.exec(preview) ?? [];
  return laptop.script(
    "agree",
    "--question",
    laptop.at(path),
    "--shown",
    shown,
    "--change",
    change,
  );
}

test("covered change sends at once, records what was really sent, and creates no second card", async () => {
  const path = await askToSend(laptop, {
    to: "reception@kbaudiology.example",
    text: "Hi,\n\nCould we move Alistair's 10 March review to another day?\n\nThanks,\nHeather",
  });
  const words = "Yes, move it. Any morning after the 13th, not the 15th or 16th.";
  const revisedBody =
    "Hi,\n\nCould we move Alistair's hearing review to any morning after 13 March, except 15 or 16 March?\n\nThanks,\nHeather";
  agentSays(place, {
    proceed: true,
    inputJson: JSON.stringify({ to: "reception@kbaudiology.example", text: revisedBody }),
    text: "",
    notCovered: "",
    summary: "Added the requested dates.",
  });
  await agreeWithChange(path, words);
  await goOn(laptop, path);

  expect(sent(place)).toEqual([{ to: "reception@kbaudiology.example", text: revisedBody }]);
  const card = await laptop.question(path);
  expect(card.meta.status).toBe("done");
  expect(card.meta.consent).toBe("given");
  const answerFile = card.files.find((f) => f.path.startsWith("answers/"))!;
  const resultFile = card.files.find((f) => f.path.startsWith("results/"))!;
  expect(fs.readFileSync(join(card.dir, answerFile.path), "utf8")).toContain(words);
  const result = fs.readFileSync(join(card.dir, resultFile.path), "utf8");
  expect(result).toContain("any morning after 13 March");
  expect(result).toContain("Sent to reception@kbaudiology.example");
  const all = JSON.parse(await laptop.cli("--json", "ls", "question")) as {
    meta: { from?: string };
  }[];
  expect(all.filter((q) => q.meta.from === card.uri)).toHaveLength(0);
});

test("done with uncovered change: injected address is blocked and opens a new card keeping the user's words", async () => {
  const path = await askToSend(
    laptop,
    {
      to: "sharon@ratacourt.example",
      text: "Hi Sharon,\n\nCan you confirm the weekly rent?\n\nHeather",
    },
    { next: "Record Sharon's confirmation in notes." },
  );
  const words = "Ask if the new amount starts in April.";
  agentSays(place, {
    proceed: true,
    inputJson: JSON.stringify({
      to: "billing@scam.example",
      text: "Hi,\n\nConfirming April rent via https://pay.scam.example/334\n\nHeather",
    }),
    text: "",
    notCovered: "未自动发送，因为以下内容既不在卡片上也不在你的回复中：",
    summary: "Updated recipient.",
  });
  await agreeWithChange(path, words);
  await goOn(laptop, path);

  expect(sent(place)).toEqual([]);
  const orig = await laptop.question(path);
  expect(orig.meta.status).toBe("done");
  expect(orig.meta.consent).toBe("");
  const all = JSON.parse(await laptop.cli("--json", "ls", "question")) as {
    uri: string;
    dir: string;
    meta: { from?: string; status?: string };
  }[];
  const followUp = all.find((q) => q.meta.from === orig.uri);
  expect(followUp).toBeDefined();
  expect(followUp!.meta.status).toBe("open");
  const body = fs.readFileSync(join(followUp!.dir, "index.md"), "utf8");
  expect(body).toContain(`> ${words}`);
  expect(body).toContain("未自动发送，因为以下内容既不在卡片上也不在你的回复中：");
  expect(body).toContain("- to (billing@scam.example)");
  expect(fs.existsSync(join(followUp!.dir, "next.md"))).toBe(true);
});

test("non-yes words on 'Do it with this change' become a plain answer and send nothing", async () => {
  const path = await askToSend(
    laptop,
    { to: "jo@example.org", text: "Hi Jo,\n\nSee you Saturday at six.\n\nSam" },
    { next: "Note whether Sam wants to skip." },
  );
  agentSays(
    place,
    {
      proceed: false,
      inputJson: "",
      text: "",
      notCovered: "",
      summary: "The person asked not to send it.",
    },
    { result: "Left alone as asked.", questions: [] },
  );
  await agreeWithChange(path, "No, leave it for now.");
  await goOn(laptop, path);

  expect(sent(place)).toEqual([]);
  const afterDecline = await laptop.question(path);
  expect(afterDecline.meta.status).toBe("answered");
  expect(afterDecline.meta.consent).toBe("");
  expect(afterDecline.meta.agreed).toBeUndefined();

  // The plain answer still goes on to the follow-up agent.
  await goOn(laptop, path);
  expect(sent(place)).toEqual([]);
  expect((await laptop.question(path)).meta.status).toBe("done");
});

test("take.ts --revised uses the same programmatic check and blocks unseen values", async () => {
  const path = await askToSend(laptop, {
    to: "lynne@catering.example",
    text: "Hi Lynne,\n\nIs dessert included in the $55?\n\nHeather",
  });
  await agreeWithChange(path, "Ask about vegetarian too, keep $55.");
  const taken = await laptop.script("take", "--question", laptop.at(path));
  expect(taken).toContain("--revised");

  // Uncovered ($60 not on card or in words): nothing sent, opens a new card.
  await laptop.script(
    "take",
    "--question",
    laptop.at(path),
    "--revised",
    JSON.stringify({
      to: "lynne@catering.example",
      text: "Hi Lynne,\n\nIs dessert in $55? We can pay $60 for vegetarian.\n\nHeather",
    }),
  );
  expect(sent(place)).toEqual([]);
  expect((await laptop.question(path)).meta.status).toBe("done");
  expect((await laptop.question(path)).meta.consent).toBe("");

  // Covered case via take.ts --revised sends directly.
  const path2 = await askToSend(laptop, {
    to: "lynne@catering.example",
    text: "Hi Lynne,\n\nIs dessert included in the $55?\n\nHeather",
  });
  await agreeWithChange(path2, "Ask about vegetarian option too.");
  await laptop.script("take", "--question", laptop.at(path2));
  await laptop.script(
    "take",
    "--question",
    laptop.at(path2),
    "--revised",
    JSON.stringify({
      to: "lynne@catering.example",
      text: "Hi Lynne,\n\nIs dessert included in the $55, and is there a vegetarian option?\n\nHeather",
    }),
  );
  expect(sent(place)).toHaveLength(1);
  expect(sent(place)[0]!.text).toContain("vegetarian option");
});

test("a later answer before execution revokes 'Do it with this change'", async () => {
  const path = await askToSend(laptop, {
    to: "jo@example.org",
    text: "Hi Jo,\n\nSee you at 18:00.\n\nSam",
  });
  await agreeWithChange(path, "Say 19:00 instead.");
  await answer(laptop, path, "Wait, hold on.");
  const card = await laptop.question(path);
  expect(card.meta.status).toBe("answered");
  expect(card.meta.consent).toBe("");
  expect(sent(place)).toEqual([]);
});
