import * as fs from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vite-plus/test";
import type { CollectorContext, SourceDefinition } from "@sowuu/sdk";
import collector from "../src/collector.ts";
import * as program from "../src/program.ts";
import { Place } from "./devices.ts";
import type { Device } from "./devices.ts";
import {
  addAgent,
  addMail,
  addPigeon,
  agentSays,
  agree,
  answer,
  arrives,
  asked,
  askToSend,
  forget,
  goOn,
  mail,
  nothing,
  number,
  removePigeon,
  sent,
} from "./helpers.ts";

// A card only offers what will really happen, and there is one for each matter.
const place = new Place();
let laptop: Device;
beforeAll(async () => {
  addAgent(place);
  laptop = await place.device("laptop");
  await addMail(laptop, place);
});
afterAll(() => place.remove());
beforeEach(() => {
  forget(place);
  addPigeon(place);
});

const text = "See you on Friday.\nRobin";
const askWith = (more: object = {}) =>
  laptop.ask({
    title: `Shall Jo hear of Friday, number ${number()}?`,
    otherwise: "Jo does not know.",
    "step-words": `Message ${number()} to Jo`,
    "step-text": text,
    ...more,
  });
const pigeon = () => join(place.bin, process.platform === "win32" ? "pigeon.exe" : "pigeon");
const open = () =>
  laptop.json<{ title: string; dir: string }[]>("ls", "question", "--where", "status=open");

test("offered without a means: what nothing here can do is for the person", async () => {
  const before = await open();
  await expect(askWith({ "step-with": "no-such-program" })).rejects.toThrow(
    "no-such-program was not found in the PATH of this command",
  );
  await expect(askWith({ "step-with": "mail/scripts/send.ts" })).rejects.toThrow(
    "A script of a skill goes into --step-script",
  );
  expect(await open()).toEqual(before);

  await expect(askWith({ "step-with": "pigeon", choices: ["Yes, send it"] })).rejects.toThrow(
    "would only look like an approval",
  );

  const path = await askWith({ next: "Then put it in the diary." });
  const { meta } = await laptop.question(path);
  expect(meta).toMatchObject({ consent: "", asked: { yours: { text } } });
  expect(meta.asked).not.toHaveProperty("step");
  await expect(laptop.script("agree", "--question", laptop.at(path))).rejects.toThrow(
    "nothing to agree to",
  );
  // "Done" is an answer like any other, and whoever goes on hears what was done.
  agentSays(place, nothing);
  await answer(laptop, path, "Done");
  await goOn(laptop, path);
  const [job] = asked(place);
  expect(job!.prompt).toContain("This is for the person to do, and not for an agent: Message");
  expect(job!.prompt).toContain("    Done");
});

test("offered without a means: the program went away after the yes, which holds until it is back", async () => {
  const path = await askWith({ "step-with": "pigeon" });
  await agree(laptop, path);
  const before = (await laptop.question(path)).meta;
  removePigeon(place);
  const take = laptop.script("take", "--question", laptop.at(path));
  await expect(take).rejects.toThrow("pigeon was not found on this computer");
  await expect(goOn(laptop, path)).rejects.toThrow("pigeon was not found on this computer");
  expect(asked(place)).toEqual([]);
  expect((await laptop.question(path)).meta).toEqual(before);
  addPigeon(place);
  agentSays(place, { done: true, begun: true, result: "Sent." });
  expect(await goOn(laptop, path)).toBe("Sent.");
});

test("offered without a means: nobody has answered, and the card is for the person until it is back", async () => {
  const words = await askWith({ "step-with": "pigeon" });
  const script = await askToSend(laptop, mail);
  await expect(goOn(laptop, words)).rejects.toThrow("There is no new answer");
  removePigeon(place);
  await laptop.cli("ext", "rm", "mail");
  try {
    await goOn(laptop, words);
    await goOn(laptop, script);
    expect((await laptop.question(words)).meta).toMatchObject({
      status: "open",
      missing: "pigeon",
    });
    expect((await laptop.question(script)).meta).toMatchObject({ status: "open", missing: "mail" });
    for (const path of [words, script])
      await expect(agree(laptop, path)).rejects.toThrow("nothing to agree to");
  } finally {
    await addMail(laptop, place);
    addPigeon(place);
  }
  for (const path of [words, script]) {
    await goOn(laptop, path);
    expect((await laptop.question(path)).meta).not.toHaveProperty("missing");
    await agree(laptop, path);
  }
  expect(asked(place)).toEqual([]);
  expect(sent(place)).toEqual([]);
});

test("an update that takes a program away for a moment changes no card", async () => {
  const step = { words: "Tell Jo", with: { name: "pigeon", path: pigeon() } };
  const question = {
    uri: "sowuu://personal/question/friday",
    dir: laptop.at("personal/question/friday"),
    title: "Tell Jo?",
    meta: { device: "desk", status: "open", consent: "asked", asked: { step } },
    revision: "one",
  };
  const ran = vi.spyOn(program, "sowuu").mockResolvedValue(JSON.stringify({ root: laptop.root }));
  let source: SourceDefinition;
  await collector({
    source: (definition: SourceDefinition) => (source = definition),
    device: { slug: "desk" },
    resources: { list: async () => [question], read: async () => question },
  } as unknown as CollectorContext);
  const controller = new AbortController();
  vi.useFakeTimers();
  const watching = source!.watch!({
    signal: controller.signal,
    params: {},
    notify: () => {},
  });
  const started = () => ran.mock.calls.filter(([args]) => args[0] === "run").length;
  try {
    removePigeon(place);
    await vi.advanceTimersByTimeAsync(20_000);
    addPigeon(place);
    await vi.advanceTimersByTimeAsync(20_000);
    removePigeon(place);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(started()).toBe(0);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(started()).toBeGreaterThan(0);
    // Once it is marked, the program that is back is noticed at once.
    Object.assign(question.meta, { missing: "pigeon" });
    await vi.advanceTimersByTimeAsync(10_000);
    const before = started();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(started()).toBe(before);
    addPigeon(place);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(started()).toBeGreaterThan(before);
  } finally {
    controller.abort();
    await watching;
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

test("the same step to the letter is not asked twice, whatever the question says", async () => {
  const words = { "step-words": "Order two sacks", "step-with": "pigeon" };
  const path = await askWith(words);
  const before = await open();
  const again = askWith({
    ...words,
    title: "Better words?",
    replaces: [laptop.at(path)],
    because: "x",
  });
  await expect(again).rejects.toThrow(
    `This is asked already, and nobody has answered yet, so nothing new was stored: ${laptop.at(path)}`,
  );
  expect(await open()).toEqual(before);
  // Also while it waits to be done.
  await agree(laptop, path);
  await expect(askWith(words)).rejects.toThrow("This is asked already, and the person agreed");

  const letter = { to: "ben@example.org", text: "Hi" };
  await askToSend(laptop, letter);
  await expect(askToSend(laptop, { text: "Hi", to: "ben@example.org" })).rejects.toThrow(
    "This is asked already",
  );
  // Another text, another program, or the person instead of a program is something else.
  await askToSend(laptop, { ...letter, text: "Hello" });
  const raven = join(place.dir, "raven.cjs");
  fs.writeFileSync(raven, "");
  place.program("raven", raven);
  await askWith({ ...words, "step-with": "raven" });
});

test("what is wrong by now is taken away with its reason, and can be brought back", async () => {
  const path = await askWith({ "step-with": "pigeon" });
  const { title } = await laptop.question(path);
  const draft = { title, "step-with": "pigeon", replaces: [laptop.at(path)] };
  await expect(askWith(draft)).rejects.toThrow("--replaces needs --because");
  const because = "Jo wrote on Thursday that Saturday is better.";
  const other = await askWith({ ...draft, because });
  const old = await laptop.question(path);
  expect(old.meta).toMatchObject({ status: "withdrawn", consent: "" });
  const reason = old.files.find((f) => f.path.startsWith("results/"))!;
  expect(laptop.read(`${path}/${reason.path}`)).toContain(
    `${because}\n\n[${title}](sowuu://${other})`,
  );
  // The changes of the day name it.
  expect(await laptop.cli("changes", "--since", new Date().toLocaleDateString("sv"))).toContain(
    title,
  );

  const [, seen] = await laptop.json<{ id: string }[]>("history", laptop.at(path));
  await laptop.cli("restore", laptop.at(path), seen!.id);
  expect((await laptop.question(path)).meta).toMatchObject({ status: "open", consent: "asked" });
  agentSays(place, { done: true, begun: true, result: "Sent." });
  await agree(laptop, path);
  expect(await goOn(laptop, path)).toBe("Sent.");
  await laptop.script("withdraw", "--question", laptop.at(other), "--because", "Jo knows it.");
  const { files } = await laptop.question(other);
  expect(files.some((f) => f.path.startsWith("results/"))).toBe(true);
});

test("what the person has decided or dismissed cannot be replaced, and empty reasons are refused", async () => {
  const path = await askWith({ "step-with": "pigeon" });
  await agree(laptop, path);
  const replace = (target = path) => askWith({ replaces: [laptop.at(target)], because: "x" });
  await expect(replace()).rejects.toThrow("still waits for the person, and this is agreed");
  // A routine can find a card settled while the person agrees to it.
  const settle = (target: string, because: string) =>
    laptop.script("withdraw", "--question", laptop.at(target), "--because", because);
  await expect(settle(path, "It is settled")).rejects.toThrow();
  expect((await laptop.question(path)).meta.status).toBe("agreed");

  const yours = await askWith();
  await expect(settle(yours, "   ")).rejects.toThrow("--because has to say why");
  const gone = await askWith();
  await settle(gone, "It is settled");
  await expect(replace(gone)).rejects.toThrow("this is withdrawn");
  await answer(laptop, yours, "Done");
  expect((await laptop.question(yours)).meta.status).toBe("done");
  await expect(replace(yours)).rejects.toThrow("this is done");
});

test("two agents replacing the same card at once leave only one open replacement", async () => {
  const original = await askWith({ "step-with": "pigeon" });
  const beforeCount = (await open()).length;
  const both = await Promise.allSettled([
    askWith({
      "step-with": "pigeon",
      "step-words": `Replacement A ${number()}`,
      replaces: [laptop.at(original)],
      because: "Reason A",
    }),
    askWith({
      "step-with": "pigeon",
      "step-words": `Replacement B ${number()}`,
      replaces: [laptop.at(original)],
      because: "Reason B",
    }),
  ]);
  expect(both.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
  expect((await laptop.question(original)).meta.status).toBe("withdrawn");
  expect((await open()).length).toBe(beforeCount);
});

test("whoever goes on from an answer knows what else is open, and can replace it", async () => {
  const step = { "step-with": "pigeon", "step-words": "Tell Jo that it is Friday" };
  const wrong = await askWith(step);
  const path = await askWith({ next: "Settle the day." });
  await answer(laptop, path, "Saturday, not Friday");
  const empty = { text: "", about: [], instead: [], until: "", next: "" };
  agentSays(place, {
    result: "It is Saturday now.",
    questions: [
      {
        ...empty,
        title: `May Jo hear of Saturday, number ${number()}?`,
        otherwise: "Jo comes on Friday.",
        "step-words": "Tell Jo that it is Saturday",
        "step-with": "pigeon",
        "step-text": "See you on Saturday.",
        "step-script": "",
        "step-input": "",
        replaces: [wrong],
        because: "You said that it is Saturday.",
      },
    ],
  });
  await goOn(laptop, path);
  const [job] = asked(place);
  expect(job!.prompt).toContain(laptop.at(wrong));
  expect(job!.prompt).toContain(
    `An agent does this with ${pigeon()}, and could deviate from it: Tell Jo`,
  );
  await arrives(laptop, wrong, "withdrawn");
});

test("done differently than shown: the card names the whole path, and nothing in the context directory runs", async () => {
  const path = await askWith({ "step-with": "pigeon" });
  const preview = await laptop.script("agree", "--question", laptop.at(path));
  expect(preview).toContain(pigeon());

  const inContext = laptop.at("personal/note/pigeon");
  laptop.write("personal/note/index.md", "# Note\n");
  fs.writeFileSync(inContext, "#!/bin/sh\n", { mode: 0o755 });
  const question = `${path}/index.md`;
  laptop.write(question, laptop.read(question)!.replace(pigeon(), inContext));
  await laptop.cli("scan");
  agentSays(place, { done: true, begun: true, result: "Sent." });
  await agree(laptop, path);
  expect(await goOn(laptop, path)).toBe("Sent.");
  expect(asked(place).at(-1)!.prompt).toContain(pigeon());
  expect(asked(place).at(-1)!.prompt).not.toContain(inContext);
  await expect(askWith({ "step-with": inContext })).rejects.toThrow("was not found");
});

test("a step that names nothing is no step, and breaks nothing", async () => {
  const path = await askWith({ "step-with": "pigeon" });
  const file = `${path}/index.md`;
  const before = laptop.read(file)!;
  const after = before.replace(/\n {4}with:\n {6}name:.*\n {6}path:.*/, "\n    with: {}");
  expect(after).not.toBe(before);
  laptop.write(file, after);
  await laptop.cli("scan");
  await expect(laptop.script("agree", "--question", laptop.at(path))).rejects.toThrow(
    "nothing to agree to",
  );
  await askWith({ "step-with": "pigeon" });
  await answer(laptop, path, "Done");
  expect((await laptop.question(path)).meta.status).toBe("done");
});

test("expired open cards are not mutated when their program disappears", async () => {
  const soon = new Date(place.now() + 60 * 60_000).toISOString();
  const path = await askWith({ "step-with": "pigeon", until: soon });
  const before = (await laptop.question(path)).revision;
  place.advance(61 * 60_000);
  removePigeon(place);
  await expect(goOn(laptop, path)).rejects.toThrow("There is no new answer");
  expect((await laptop.question(path)).revision).toBe(before);
});

test("agent connectors and skills work end-to-end as --step-with, including hidden names", async () => {
  const config = join(laptop.home, ".claude.json");
  fs.writeFileSync(config, JSON.stringify({ mcpServers: { postbox: {}, "acme.mail": {} } }));
  try {
    const path = await askWith({ "step-with": "postbox" });
    expect((await laptop.question(path)).meta).toMatchObject({
      consent: "asked",
      asked: { step: { with: { name: "postbox" } } },
    });
    const hidden = await askWith({ "step-with": "acme.mail" });
    expect((await laptop.question(hidden)).meta).toMatchObject({
      consent: "asked",
      asked: { step: { with: { name: "acme.mail" } } },
    });
    await agree(laptop, path);
    agentSays(place, { done: true, begun: true, result: "Sent by postbox." });
    expect(await goOn(laptop, path)).toBe("Sent by postbox.");
    // Removing the connector after agreement blocks execution without dropping consent.
    await agree(laptop, hidden);
    fs.rmSync(config);
    await expect(goOn(laptop, hidden)).rejects.toThrow("acme.mail was not found on this computer");
  } finally {
    fs.rmSync(config, { force: true });
  }
});
