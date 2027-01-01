import { afterAll, beforeAll, beforeEach, expect, test } from "vite-plus/test";
import { eventually, Place } from "./devices.ts";
import type { Device } from "./devices.ts";
import {
  addAgent,
  addDays,
  agentSays,
  answer,
  arrives,
  asked,
  askForTime,
  forget,
  goOn,
  nothing,
} from "./helpers.ts";

// From an answer on one device to what follows from it on another, with a stand-in for the agent.
const place = new Place();
let laptop: Device;
let phone: Device;
beforeAll(async () => {
  addAgent(place);
  await place.serve();
  laptop = await place.device("laptop");
  await addDays(laptop);
  phone = await place.device("phone");
  await phone.cli("ls");
});
afterAll(() => place.remove());
beforeEach(() => forget(place));

const answers = async (device: Device, path: string): Promise<string[]> => {
  const { files } = await device.question(path);
  return files
    .filter((f) => f.path.startsWith("answers/"))
    .map((f) => device.read(`${path}/${f.path}`)?.split("\n---\n")[1]?.trim() ?? "");
};

test("a fresh agent with limited rights gets all that it needs to go on", async () => {
  const earlier = await askForTime(laptop);
  await answer(laptop, earlier, "19:00, he only comes for the music");
  const path = await askForTime(laptop);
  await arrives(phone, path, "open");
  await answer(phone, path, "Jo always wants the time the doors open.");
  await arrives(laptop, path, "answered");
  agentSays(place, nothing);
  expect(await goOn(laptop, path)).toBe("Noted.");

  const [job] = asked(place);
  expect(job!.args).not.toContain("--dangerously-skip-permissions");
  expect(job!.prompt).not.toContain("personal/note/me");
  expect(job!.prompt).not.toContain("scripts/ask.ts");
  for (const part of [
    "Your diary has “doors 18:00, music 19:00”.",
    "    Jo always wants the time the doors open.",
    `“Days”: ${laptop.at("personal/note/days")}/index.md`,
    `“Evening”: ${laptop.at("personal/note/evening")}/index.md`,
    "The draft is not written yet.",
    "“19:00, he only comes for the music”",
    "It is no permission for anything that reaches others",
    "How to ask:\nThe user reads this",
    "Consent holds once. A changed step",
  ]) {
    expect(job!.prompt).toContain(part);
  }
  await arrives(phone, path, "done");
  await expect(goOn(laptop, path)).rejects.toThrow("There is no new answer");
});

test("an answer is lost: two devices answer without a connection, and both stay", async () => {
  const path = await askForTime(laptop);
  await arrives(phone, path, "open");
  place.disconnect();
  await answer(laptop, path, "18:00");
  await answer(phone, path, "19:00");
  await place.serve();
  for (const device of [laptop, phone]) {
    await eventually(async () =>
      expect((await answers(device, path)).sort()).toEqual(["18:00", "19:00"]),
    );
  }
  agentSays(place, nothing);
  await goOn(laptop, path);
  expect(asked(place)[0]!.prompt).toMatch(/ {4}18:00[\s\S]* {4}19:00/);
});

test("an answer is lost: one from a device that was away is found although the question is done", async () => {
  const path = await askForTime(laptop);
  await arrives(phone, path, "open");
  place.disconnect();
  await answer(phone, path, "Neither of them");
  await phone.cli("daemon", "stop");
  await place.serve();
  await answer(laptop, path, "18:00");
  agentSays(place, nothing);
  await goOn(laptop, path);
  await phone.cli("status");
  await eventually(async () => expect(await answers(laptop, path)).toContain("Neither of them"));
  await goOn(laptop, path);
  expect(asked(place).at(-1)!.prompt).toContain("Neither of them");
});

test("two agents taking the same answers must wait for the server", async () => {
  const path = await askForTime(laptop);
  await answer(laptop, path, "18:00");
  await arrives(phone, path, "answered");
  place.disconnect();
  try {
    const take = (device: Device) => device.script("take", "--question", device.at(path));
    const results = await Promise.allSettled([take(laptop), take(phone)]);
    expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
  } finally {
    await place.serve();
  }
});

test("asking on a second device mentions resuming when go-on is paused elsewhere", async () => {
  await laptop.cli("sub", "add", "questions/go-on");
  const [sub] = await laptop.json<{ id: string }[]>("sub", "ls");
  await laptop.cli("sub", "set", sub!.id, "--pause");
  try {
    await eventually(async () =>
      expect(await phone.json("sub", "ls")).toMatchObject([{ id: sub!.id, enabled: false }]),
    );
    const script = `${phone.root}/skills/questions/scripts/ask.ts`;
    const out = await phone.type(
      JSON.stringify({ title: "Paused elsewhere?", otherwise: "Nothing.", next: "Follow up." }),
      "run",
      script,
      "--stdin",
    );
    expect(out).toContain("sowuu sub add questions/go-on");
    expect(out).toContain(`sowuu sub set ${sub!.id} --resume`);
    expect(out).toContain("other selected devices");
  } finally {
    await laptop.cli("sub", "rm", sub!.id);
  }
});
