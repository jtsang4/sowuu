import * as fs from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, test } from "vite-plus/test";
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
  expect(await ask("Before?")).toContain("sowuu sub add questions/go-on");
  await laptop.cli("sub", "add", "questions/go-on");
  const [row] = await laptop.json<{ id: string }[]>("sub", "ls");
  id = row!.id;
  expect(await ask("After?")).not.toContain("sub add");
});

test("an answer and an agreement are acted on, each once", async () => {
  agentSays(place, nothing);
  const [first, second] = [await askForTime(laptop), await askToSend(laptop)];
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
  expect((await laptop.question(third)).meta.status).toBe("answered");
});

test("what remains after a step goes to an agent, and the step is not done again", async () => {
  agentSays(place, { result: "Ben knows it too.", questions: [] });
  const path = await askToSend(laptop, mail, { next: "Then ask how Ben should hear of it." });
  await agree(laptop, path);
  await arrives(laptop, path, "done");
  const [job, ...others] = asked(place);
  expect(others).toEqual([]);
  expect(job!.prompt).toContain("the step is done. It must not be done or proposed again");
  expect(job!.prompt).toContain("Then ask how Ben should hear of it.");
  expect(job!.prompt).toContain("Sent to jo@example.org");
  await new Promise((resolve) => setTimeout(resolve, 6000));
  expect(asked(place)).toHaveLength(1);
  expect(sent(place)).toEqual([mail]);
});

test("what does not work is said, and it goes on when the person has changed something", async () => {
  agentSays(place, () => {
    throw new Error("Not logged in");
  });
  const path = await askForTime(laptop);
  await answer(laptop, path, "18:00");
  await eventually(async () =>
    expect(await laptop.cli("--json", "sub", "ls")).toContain(
      "An answered question waits: Claude Code",
    ),
  );
  expect(asked(place)).toHaveLength(1);
  agentSays(place, nothing);
  await answer(laptop, path, "And hurry");
  await arrives(laptop, path, "done");
  await eventually(async () =>
    expect(await laptop.cli("--json", "sub", "ls")).not.toContain("waits"),
  );
});

test("while it is paused nothing begins, and what an agent does ends", async () => {
  agentSays(place, () => new Promise((resolve) => setTimeout(resolve, 60_000)));
  const path = await askForTime(laptop);
  await answer(laptop, path, "18:00");
  await arrives(laptop, path, "doing");
  await laptop.cli("sub", "set", id, "--pause");
  await arrives(laptop, path, "answered");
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
