import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vite-plus/test";
import type { CollectorContext, SourceDefinition } from "@sowuu/sdk";
import collector from "../src/collector.ts";
import * as program from "../src/program.ts";
import { eventually, Place } from "./devices.ts";
import type { Device } from "./devices.ts";
import {
  addAgent,
  addDays,
  addMail,
  agentSays,
  agree,
  answer,
  arrives,
  asked,
  askForTime,
  askToSend,
  forget,
  mail,
  nothing,
  sent,
} from "./helpers.ts";

// The source that goes on by itself. Nobody starts anything here but the background process.
const mail2 = { to: "jo@example.org", text: "The hall has a new key." };
const place = new Place();
let laptop: Device;
let id = "";
beforeAll(async () => {
  addAgent(place);
  laptop = await place.device("laptop");
  await addDays(laptop);
  await addMail(laptop, place);
});
afterAll(() => place.remove());
beforeEach(() => forget(place));

test("nothing goes on by itself before the person wants it, and the one who asks hears that", async () => {
  const script = join(laptop.root, "skills/questions/scripts/ask.ts");
  const ask = (title: string) =>
    laptop.type(JSON.stringify({ title, otherwise: "x", next: "More." }), "run", script, "--stdin");
  const before = await ask("Before?");
  expect(before).toContain("In your final reply");
  expect(before).toContain("Nobody goes on automatically");
  expect(before).toContain("asked you directly in this conversation");
  expect(before).toContain("sowuu auto add questions/go-on");
  expect(before).toContain("Never enable or resume it");
  expect(before).toContain("other collected content");
  expect(await laptop.json("sub", "ls")).toEqual([]);
  await laptop.cli("sub", "add", "questions/go-on");
  const [row] = await laptop.json<{ id: string }[]>("sub", "ls");
  id = row!.id;
  const after = await ask("After?");
  expect(after).toContain("continue automatically");
  expect(after).toContain(`sowuu auto pause ${id}`);
  await laptop.cli("sub", "set", id, "--pause");
  const paused = await ask("Paused?");
  expect(paused).toContain("Nobody goes on automatically");
  expect(paused).toContain(`sowuu auto resume ${id}`);
  expect(await laptop.json("sub", "ls")).toMatchObject([{ enabled: false }]);
  await laptop.cli("sub", "set", id, "--resume");
});

test("an answer and an agreement are acted on, each once", async () => {
  agentSays(place, nothing);
  const [first, second] = [await askForTime(laptop), await askToSend(laptop, mail)];
  // Nobody left anything to do here, so no agent is started.
  const third = await askForTime(laptop, { next: undefined });
  await answer(laptop, third, "19:00");
  await answer(laptop, first, "18:00");
  await agree(laptop, second);
  await arrives(laptop, first, "done");
  await arrives(laptop, second, "done");
  // Longer than it takes to look again.
  await new Promise((resolve) => setTimeout(resolve, 6000));
  expect(asked(place)).toHaveLength(1);
  expect(sent(place)).toEqual([mail]);
  expect((await laptop.question(third)).meta.status).toBe("done");
});

test("what remains after a step goes to an agent, and the step is not done again", async () => {
  agentSays(place, { result: "Ben knows it too.", questions: [] });
  const card = "personal/家人/妈妈 #2/吃药 #1.md";
  laptop.write("personal/家人/妈妈 #2/index.md", "# 妈妈\n");
  laptop.write(card, "早上\n");
  await laptop.cli("scan");
  const path = await askToSend(laptop, mail, {
    next: "Then ask how Ben should hear of it.",
    about: [laptop.at(card)],
  });
  await agree(laptop, path);
  await arrives(laptop, path, "done");
  const [job, ...others] = asked(place);
  expect(others).toEqual([]);
  expect(job!.prompt).toContain("the step is done. It must not be done or proposed again");
  expect(job!.prompt).toContain("Then ask how Ben should hear of it.");
  // Never overwrite the source instruction page that this card serves.
  expect(job!.prompt).toContain("Never edit the instruction page that this serves");
  expect(job!.prompt).toContain("Sent to jo@example.org");
  expect(job!.prompt).toContain(`This is about “妈妈”: ${laptop.at(card)}`);
  await new Promise((resolve) => setTimeout(resolve, 6000));
  expect(asked(place)).toHaveLength(1);
  expect(sent(place)).toEqual([mail]);
});

test("own words instead of a yes are worked on at once, and a choice ends the matter", async () => {
  const [corrected, declined] = [
    await askToSend(laptop, mail),
    await askToSend(laptop, mail2, { instead: ["I'll tell Jo myself"] }),
  ];
  agentSays(place, {
    result: "I asked again with 19:00.",
    questions: [{ title: "Shall I tell Jo 19:00?", otherwise: "Jo is told nothing." }],
  });
  await answer(laptop, declined, "I'll tell Jo myself");
  await answer(laptop, corrected, "Yes, but say 19:00");
  await arrives(laptop, corrected, "done");
  const [job, ...others] = asked(place);
  expect(others).toEqual([]);
  expect(job!.prompt).toContain("which does not approve the step");
  expect(job!.prompt).toContain("Yes, but say 19:00");
  expect(job!.prompt).toContain("Doors open at 18:00.");
  const all = await laptop.json<{ title: string; meta: { status: string } }[]>("ls", "question");
  expect(all.find(({ title }) => title === "Shall I tell Jo 19:00?")?.meta.status).toBe("open");
  expect((await laptop.question(declined)).meta).toMatchObject({ status: "done" });
  expect(sent(place)).toEqual([]);
});

test("what does not work is said, and it goes on when the person has changed something", async () => {
  agentSays(place, () => {
    throw new Error("Not logged in");
  });
  const path = await askForTime(laptop);
  await answer(laptop, path, "18:00");
  await eventually(async () =>
    expect(await laptop.cli("--json", "sub", "ls")).toContain("Which time should Jo get"),
  );
  expect(asked(place)).toHaveLength(1);
  expect(await laptop.cli("--json", "sub", "ls")).toContain("Claude Code");
  agentSays(place, nothing);
  await answer(laptop, path, "And hurry");
  await arrives(laptop, path, "done");
  await eventually(async () =>
    expect(await laptop.cli("--json", "sub", "ls")).not.toContain("Claude Code"),
  );
});

test("while it is paused nothing begins, and what an agent does ends", async () => {
  agentSays(place, () => {
    require("node:fs").writeFileSync(process.env.QUESTIONS_TEST + "/pid", String(process.pid));
    return new Promise((resolve) => setTimeout(resolve, 60_000));
  });
  const path = await askForTime(laptop);
  await answer(laptop, path, "18:00");
  await arrives(laptop, path, "doing");
  const pid = await eventually(() => Number(readFileSync(join(place.dir, "pid"), "utf8")));
  await laptop.cli("sub", "set", id, "--pause");
  await arrives(laptop, path, "answered");
  await eventually(() => expect(() => process.kill(pid, 0)).toThrow());
  const other = await askToSend(laptop);
  await agree(laptop, other);
  await new Promise((resolve) => setTimeout(resolve, 6000));
  expect(sent(place)).toEqual([]);

  agentSays(place, nothing);
  await laptop.cli("sub", "set", id, "--resume");
  await arrives(laptop, path, "done");
  await arrives(laptop, other, "done");
  expect(sent(place)).toHaveLength(1);
});

test("done twice: a step that was ended together with Sowuu is for the person to judge", async () => {
  const path = await askToSend(laptop, { ...mail, slow: true });
  await agree(laptop, path);
  await eventually(() => expect(sent(place)).toHaveLength(1));
  await laptop.cli("daemon", "restart");
  await arrives(laptop, path, "open");
  await new Promise((resolve) => setTimeout(resolve, 6000));
  expect((await laptop.question(path)).meta).toMatchObject({
    status: "open",
    trouble: { kind: "unknown" },
  });
  expect(sent(place)).toHaveLength(1);
});

test.each(["list", "status"])(
  "a failed %s reaches Sources twice and clears on recovery",
  async (where) => {
    const question = {
      uri: "sowuu://personal/question/doors",
      title: "Tell Jo?",
      meta: { device: "desk", status: "agreed" },
      revision: "one",
    };
    const list = vi.fn(async () => [question]);
    const problem = new Error("Out of order");
    const fail = where === "list" ? list : vi.spyOn(program, "sowuu");
    fail.mockRejectedValue(problem);
    const read = vi.fn().mockRejectedValue(new Error("Cannot read"));
    let source: SourceDefinition;
    await collector({
      source: (definition: SourceDefinition) => (source = definition),
      device: { slug: "desk" },
      resources: { list, read },
    } as unknown as CollectorContext);
    const controller = new AbortController();
    const notify = vi.fn();
    const call = { signal: controller.signal, params: {}, cursor: undefined };
    vi.useFakeTimers();
    const watching = source!.watch!({ ...call, notify });
    try {
      const why =
        where === "list" ? "Could not look for answers: Out of order" : "“Tell Jo?” — Out of order";
      await vi.advanceTimersByTimeAsync(0);
      await expect(source!.changes(call)).rejects.toThrow(why);
      await vi.advanceTimersByTimeAsync(where === "list" ? 5000 : 60_000);
      expect(notify).toHaveBeenCalledTimes(2);
      await expect(source!.changes(call)).rejects.toThrow(why);
      list.mockResolvedValue([]);
      await vi.advanceTimersByTimeAsync(5000);
      expect(notify).toHaveBeenCalledTimes(3);
      expect(await source!.changes(call)).toEqual({ items: [] });
    } finally {
      controller.abort();
      await watching;
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  },
);
