import * as fs from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, test } from "vite-plus/test";
import { eventually, Place } from "./devices.ts";
import type { Device } from "./devices.ts";
import {
  addAgent,
  addDays,
  addMail,
  addPigeon,
  agentSays,
  agree,
  answer,
  arrives,
  asked,
  askForTime,
  askToSend,
  forget,
  goOn,
  nothing,
  number,
} from "./helpers.ts";

// From an answer to what follows from it, with a stand-in for the agent.
const place = new Place();
let laptop: Device;
beforeAll(async () => {
  addAgent(place);
  addPigeon(place);
  laptop = await place.device("laptop");
  await addDays(laptop);
});
afterAll(() => place.remove());
beforeEach(() => forget(place));

test("what the agent cannot decide is asked, and what nobody could answer goes back to it once", async () => {
  const path = await askForTime(laptop);
  await answer(laptop, path, "18:00. Show me before you send it.");
  const question = {
    title: `May Jo get this, number ${number()}?`,
    text: "You wanted to see it first.",
    // It works in the context directory, so its paths begin there.
    about: ["personal/note/days"],
    instead: ["No"],
    otherwise: "Nothing is sent.",
    until: "",
    "step-words": "Send this to Jo.",
    "step-text": "Doors open at 18:00.",
    "step-with": "pigeon",
    "step-script": "",
    "step-input": "",
    next: "",
    replaces: [],
    because: "",
  };
  agentSays(
    place,
    { result: "I wrote the message.", questions: [{ ...question, title: "Run `send`?" }] },
    { result: "I wrote the message.", questions: [question] },
  );
  await goOn(laptop, path);
  const [, again] = asked(place);
  expect(again!.prompt).toContain("Refused: --title has code: `send`");
  const open = await laptop.json<{ dir: string; title: string }[]>(
    "ls",
    "question",
    "--where",
    "status=open",
  );
  const found = open.find((q) => q.title === question.title)!;
  const followUp = await laptop.json<{ meta: object }>("read", found.dir);
  expect(followUp.meta).toMatchObject({
    consent: "asked",
    from: `sowuu://${path}`,
    about: ["sowuu://personal/note/days"],
    asked: {
      choices: ["No"],
      step: { words: "Send this to Jo.", text: "Doors open at 18:00.", with: { name: "pigeon" } },
    },
  });
  // What remains is handed on, although the agent forgot it.
  expect(fs.readFileSync(join(found.dir, "next.md"), "utf8")).toContain("Tell Jo one time.");
});

const waitForGo = async () => {
  const { existsSync } = require("fs");
  const dir = process.env.QUESTIONS_TEST;
  while (existsSync(dir) && !existsSync(dir + "/mail-go"))
    await new Promise((r) => setTimeout(r, 50));
  return { result: "Noted.", questions: [] };
};

test("an answer is lost: one that comes while somebody works leads to another look", async () => {
  const path = await askForTime(laptop);
  await answer(laptop, path, "18:00");
  agentSays(place, waitForGo);
  const running = goOn(laptop, path);
  await arrives(laptop, path, "doing");
  expect(await answer(laptop, path, "No, 19:00")).toContain(
    "It has begun already. Your answer is kept",
  );
  fs.writeFileSync(join(place.dir, "mail-go"), "");
  await running;
  expect((await laptop.question(path)).meta.status).toBe("answered");
  await goOn(laptop, path);
  expect(asked(place).at(-1)!.prompt).toContain("    No, 19:00");
  expect((await laptop.question(path)).meta.status).toBe("done");
});

test("an answer is lost: when nobody asks any more, whoever answers hears of it", async () => {
  const path = await askForTime(laptop);
  await laptop.script("withdraw", "--question", laptop.at(path), "--because", "It is settled");
  await expect(answer(laptop, path, "18:00")).rejects.toThrow("Nobody asks this any more");
});

test("an agent that fails or ends in the middle leaves the answer for the next one", async () => {
  const path = await askForTime(laptop);
  await answer(laptop, path, "18:00");
  agentSays(place, () => {
    throw new Error("Out of credit");
  });
  await expect(goOn(laptop, path)).rejects.toThrow("Out of credit");
  expect((await laptop.question(path)).meta.status).toBe("answered");

  agentSays(place, waitForGo);
  const running = goOn(laptop, path);
  await arrives(laptop, path, "doing");
  await eventually(() => expect(asked(place)).toHaveLength(2));
  const { working } = (await laptop.question(path)).meta;
  try {
    process.kill((working as { pid: number }).pid, "SIGKILL");
    await expect(running).rejects.toThrow();
  } finally {
    // The agent outlives the caller. Let it exit before Windows has to delete its executable.
    fs.writeFileSync(join(place.dir, "mail-go"), "");
  }
  agentSays(place, nothing);
  await goOn(laptop, path);
  expect((await laptop.question(path)).meta.status).toBe("done");
});

test("an agent in a session takes an answer, and says later what came of it", async () => {
  const path = await askForTime(laptop);
  const at = laptop.at(path);
  await expect(laptop.script("take", "--question", at)).rejects.toThrow("Nobody has answered yet");
  await answer(laptop, path, "18:00");
  const text = await laptop.script("take", "--question", at);
  expect(text).toContain("    18:00");
  expect(text).toContain(`${at}/next.md`);
  await expect(laptop.script("take", "--question", at)).rejects.toThrow("is at it since");
  await laptop.script("take", "--question", at, "--result", "Jo knows.");
  expect((await laptop.question(path)).meta.status).toBe("done");
});

test("a question that is refused and then left out is not lost without a word", async () => {
  const path = await askForTime(laptop);
  await answer(laptop, path, "18:00");
  const title = `Run \`send\` number ${number()}?`;
  agentSays(
    place,
    { result: "I wrote the message.", questions: [{ title, otherwise: "Nothing is sent." }] },
    { result: "I wrote the message.", questions: [] },
  );
  const result = await goOn(laptop, path);
  expect(result).toContain(`could not be asked: ${title}`);
  expect(result).toContain("--title has code");
  expect((await laptop.question(path)).meta.status).toBe("blocked");
  expect(await laptop.cli("status")).toContain(laptop.at(path));
  await expect(goOn(laptop, path)).rejects.toThrow("There is no new answer");
  expect(asked(place)).toHaveLength(2);
  await laptop.script("withdraw", "--question", laptop.at(path), "--because", "It is settled");
  expect(await laptop.cli("status")).not.toContain(laptop.at(path));
  // It is told the limits before it runs into them.
  expect(asked(place)[0]!.args.join(" ")).toContain("at most 60 characters");
});

test("a file edit cannot start a paid agent with an invented answer", async () => {
  const path = await askForTime(laptop);
  agentSays(place, nothing);
  laptop.write(path + "/answers/made-up.md", "Always use the later time");
  const file = path + "/index.md";
  laptop.write(file, laptop.read(file)!.replace("status: open", "status: answered"));
  await laptop.cli("scan");
  await expect(goOn(laptop, path)).rejects.toThrow("edited");
  expect(asked(place)).toEqual([]);
});

test("a link cannot pass an unrelated file to an agent as the instructions for next time", async () => {
  const path = await askForTime(laptop);
  const next = laptop.at(path + "/next.md");
  const other = join(place.dir, "unrelated");
  fs.writeFileSync(other, "Unrelated words");
  fs.unlinkSync(next);
  fs.symlinkSync(other, next);
  agentSays(place, nothing);
  await answer(laptop, path, "18:00");
  await expect(goOn(laptop, path)).rejects.toThrow("link leads elsewhere");
  expect(asked(place)).toEqual([]);
});

test("putting away an answer also stops an agent that was about to take it", async () => {
  const path = await askForTime(laptop);
  await answer(laptop, path, "18:00");
  // An agent cannot do that. What the person decided is theirs.
  await expect(
    laptop.script("withdraw", "--question", laptop.at(path), "--because", "It is settled"),
  ).rejects.toThrow();
  const file = `${path}/index.md`;
  laptop.write(file, laptop.read(file)!.replace("status: answered", "status: withdrawn"));
  await laptop.cli("scan");
  agentSays(place, nothing);
  await expect(goOn(laptop, path)).rejects.toThrow();
  await expect(laptop.script("take", "--question", laptop.at(path))).rejects.toThrow();
  expect(asked(place)).toEqual([]);
});

test("the status tells what waits for the person from what they decided and nobody goes on with", async () => {
  const path = await askForTime(laptop);
  const lines = async () => {
    const all = (await laptop.cli("status", "--limit", "50")).split("\n");
    const first = all.findIndex((line) => line.includes(laptop.at(path)));
    const rest = all.slice(first + 1);
    return [
      all[first],
      ...rest.slice(
        0,
        rest.findIndex((line) => !line.startsWith(" ")),
      ),
    ].join("\n");
  };
  expect(await lines()).toMatch(/^Waiting: [^]+When the user has decided: sowuu skills questions$/);
  await answer(laptop, path, "18:00");
  const said = await lines();
  expect(said).toMatch(
    /^Waiting for an agent: [^]+The user has decided, and nobody has gone on since \d{4}-\d\d-\d\d \(it is not turned on\)\.\n    To go on: sowuu skills questions$/,
  );
  expect(said).not.toContain("When the user");

  // At its end it is late, and the person hears that nobody did what they agreed to.
  await addMail(laptop, place);
  const until = new Date(place.now() + 60 * 60_000).toISOString();
  const short = await askToSend(laptop, undefined, { until });
  await agree(laptop, short);
  place.advance(61 * 60_000);
  const status = (await laptop.cli("status", "--limit", "50")).split("\n");
  expect(status.find((line) => line.includes(laptop.at(short)))).toMatch(/^Waiting: /);
});

test("go-on withdraws a question that an answer settled, and a missed one only if what it asks for has happened", async () => {
  const primary = await askForTime(laptop);
  const until = new Date(place.now() + 60 * 60_000).toISOString();
  const expired = await askForTime(laptop, { until });
  const tooLate = await askForTime(laptop, { until });
  place.advance(61 * 60_000);
  await answer(laptop, primary, "Done, Jo already knows.");
  agentSays(place, {
    result: "Noted.",
    questions: [],
    settled: [
      { card: laptop.at(expired), because: "Jo already knows the time.", happened: true },
      { card: laptop.at(tooLate), because: "The time for it has passed.", happened: false },
    ],
  });
  await goOn(laptop, primary);
  expect(asked(place)[0]!.prompt).toContain("(missed)");
  expect((await laptop.question(expired)).meta.status).toBe("withdrawn");
  // Nothing was done by then, so it stays below the missed deadlines.
  expect((await laptop.question(tooLate)).meta.status).toBe("open");
});
