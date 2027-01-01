import * as fs from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, test } from "vite-plus/test";
import { eventually, Place } from "./devices.ts";
import type { Device } from "./devices.ts";
import { addAgent, addMail, agree, askToSend, forget, goOn, mail, sent } from "./helpers.ts";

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

test("done twice: what was begun is not begun again, also after a crash", async () => {
  const path = await askToSend(laptop, { ...mail, slow: true });
  await agree(laptop, path);
  const running = goOn(laptop, path);
  await eventually(() => expect(sent(place)).toHaveLength(1));
  await expect(goOn(laptop, path)).rejects.toThrow("There is no new answer");
  await expect(laptop.script("take", "--question", laptop.at(path))).rejects.toThrow(
    "is at it since",
  );

  // It ends in the middle, and nobody can say whether the mail arrived.
  const { meta } = await laptop.question(path);
  process.kill((meta.working as { pid: number }).pid, "SIGKILL");
  await expect(running).rejects.toThrow();
  expect(await goOn(laptop, path)).toContain("Only the person can say how it goes on");
  expect(sent(place)).toHaveLength(1);
  expect((await laptop.question(path)).meta).toMatchObject({
    status: "open",
    consent: "asked",
    trouble: { kind: "unknown" },
  });
  fs.writeFileSync(join(place.dir, "mail-go"), "");
});

test("done twice: a program that fails may have done it, so the person decides", async () => {
  const path = await askToSend(laptop, { to: "fail@example.org", text: "Letter 1" });
  await agree(laptop, path);
  await expect(goOn(laptop, path)).rejects.toThrow("The mail server did not answer");
  expect((await laptop.question(path)).meta).toMatchObject({
    status: "open",
    trouble: { kind: "unknown", text: "The mail server did not answer" },
  });
  await goOn(laptop, path);
  expect(sent(place)).toHaveLength(1);
});

test("done after its end: neither agreeing nor doing is possible then", async () => {
  // Long enough to ask and agree on a busy computer.
  const soon = new Date(Date.now() + 10_000).toISOString();
  const [late, agreed] = await Promise.all([
    askToSend(laptop, undefined, { until: soon }),
    askToSend(laptop, undefined, { until: soon }),
  ]);
  await agree(laptop, agreed);
  await new Promise((resolve) => setTimeout(resolve, Date.parse(soon) - Date.now() + 100));
  await expect(agree(laptop, late)).rejects.toThrow("It is too late for this");
  await expect(goOn(laptop, agreed)).rejects.toThrow("too late");
  expect(sent(place)).toEqual([]);
  expect((await laptop.question(agreed)).meta).toMatchObject({
    status: "open",
    trouble: { kind: "refused" },
  });
  await expect(
    laptop.script("answer", "--question", laptop.at(late), "--text", "Yes"),
  ).rejects.toThrow("too late");
  await laptop.script("withdraw", "--question", laptop.at(late), "--because", "It is settled");
  expect((await laptop.question(late)).meta.status).toBe("withdrawn");
});

test("done because of a sentence: a yes in words is an answer", async () => {
  const path = await askToSend(laptop);
  await laptop.script("answer", "--question", laptop.at(path), "--text", "Yes, do it");
  await expect(goOn(laptop, path)).rejects.toThrow();
  await expect(
    laptop.script("agree", "--question", laptop.at(path), "--shown", "x"),
  ).rejects.toThrow();
  expect(sent(place)).toEqual([]);
});

test("a conversational agreement needs the person's words", async () => {
  const path = await askToSend(laptop);
  const preview = await laptop.script("agree", "--question", laptop.at(path));
  const [, shown = ""] = /--shown (\w+)/.exec(preview)!;
  await expect(
    laptop.script("agree", "--question", laptop.at(path), "--shown", shown),
  ).rejects.toThrow("--said");
  expect((await laptop.question(path)).meta.status).toBe("open");
});

test("a preview cannot be replayed after a step with an unknown outcome", async () => {
  const path = await askToSend(laptop, { to: "fail@example.org", text: "Letter 2" });
  const args = ["--question", laptop.at(path)];
  const preview = await laptop.script("agree", ...args);
  const [, shown = ""] = /--shown (\w+)/.exec(preview)!;
  const consent = () => laptop.script("agree", ...args, "--shown", shown, "--said", "Yes");
  await consent();
  await expect(goOn(laptop, path)).rejects.toThrow("did not answer");
  await expect(consent()).rejects.toThrow("changed since it was shown");
  expect(await laptop.script("agree", ...args)).toContain("may already");
  expect(sent(place)).toHaveLength(1);
});

test("a failed step with a concurrent answer and no follow-up reopens with its warning", async () => {
  const path = await askToSend(laptop, { to: "fail@example.org", text: "Letter 3", slow: true });
  await agree(laptop, path);
  const running = goOn(laptop, path);
  await eventually(() => expect(sent(place)).toHaveLength(1));
  await laptop.script("answer", "--question", laptop.at(path), "--text", "Wait, hold off");
  fs.writeFileSync(join(place.dir, "mail-go"), "");
  await expect(running).rejects.toThrow("The mail server did not answer");
  expect((await laptop.question(path)).meta).toMatchObject({
    status: "open",
    trouble: { kind: "unknown", text: "The mail server did not answer" },
  });
});
