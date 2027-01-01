import * as fs from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, test } from "vite-plus/test";
import { eventually, Place } from "./devices.ts";
import type { Device } from "./devices.ts";
import {
  addAgent,
  addMail,
  agree,
  arrives,
  asked,
  askToSend,
  forget,
  goOn,
  mail,
  sent,
} from "./helpers.ts";

// What must never happen, between devices: see NEVER.md. The mail program notes what it sends.
const place = new Place();
let laptop: Device;
let phone: Device;
beforeAll(async () => {
  addAgent(place);
  await place.serve();
  laptop = await place.device("laptop");
  await addMail(laptop, place);
  phone = await place.device("phone");
  await phone.cli("ls");
});
afterAll(() => place.remove());
beforeEach(() => forget(place));

test("what was agreed to on another device is done exactly as shown, by no model", async () => {
  const path = await askToSend(laptop);
  await arrives(phone, path, "open");
  const shown = await phone.script("agree", "--question", phone.at(path));
  expect(shown).toContain("to: jo@example.org");
  expect(shown).toContain("text: Doors open at 18:00.\n");
  expect((await phone.question(path)).meta.status).toBe("open");

  await agree(phone, path, "--said", "ja, schick es ab");
  await arrives(laptop, path, "agreed");
  expect(sent(place)).toEqual([]);
  expect(await goOn(laptop, path)).toBe("Sent to jo@example.org");
  expect(sent(place)).toEqual([mail]);
  expect(asked(place)).toEqual([]);
  await arrives(phone, path, "done");
  const { meta, files, dir } = await phone.question(path);
  expect(meta.agreed).toMatchObject({ by: "tester", said: "ja, schick es ab" });
  const result = files.find((f) => f.path.startsWith("results/"))!;
  await eventually(() =>
    expect(fs.readFileSync(join(dir, result.path), "utf8")).toContain("Sent to jo"),
  );
});

test("done on two devices: of two that begin at the same moment, one does it", async () => {
  await addMail(phone, place);
  for (let round = 0; round < 3; round++) {
    forget(place);
    const path = await askToSend(laptop);
    await agree(laptop, path);
    await arrives(phone, path, "agreed");
    const both = await Promise.allSettled([goOn(laptop, path), goOn(phone, path)]);
    expect(both.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(sent(place)).toHaveLength(1);
  }
});

test("done on two devices: nothing begins while the server cannot be asked", async () => {
  const path = await askToSend(laptop);
  await agree(laptop, path);
  await arrives(phone, path, "agreed");
  place.disconnect();
  try {
    await expect(goOn(laptop, path)).rejects.toMatchObject({ code: 75 });
    // Somebody says something else on the other device meanwhile.
    await phone.script("answer", "--question", phone.at(path), "--text", "Wait!");
    expect((await laptop.question(path)).meta.status).toBe("agreed");
  } finally {
    await place.serve();
  }
  await arrives(laptop, path, "answered");
  await expect(goOn(laptop, path)).rejects.toThrow("There is no new answer");
  expect(sent(place)).toEqual([]);
});

test('done after "wait": any later sentence takes the agreement back', async () => {
  const path = await askToSend(laptop);
  await agree(laptop, path);
  await arrives(phone, path, "agreed");
  await phone.script("answer", "--question", phone.at(path), "--text", "Wait, yes, but later");
  await expect(goOn(laptop, path)).rejects.toThrow();
  expect(sent(place)).toEqual([]);
  expect((await laptop.question(path)).meta).toMatchObject({ status: "answered", consent: "" });
  expect((await laptop.question(path)).meta.agreed).toBeUndefined();
});

test('done after "wait": both offline, and the agreement arrives last', async () => {
  const path = await askToSend(laptop);
  await arrives(phone, path, "open");
  place.disconnect();
  await phone.script("answer", "--question", phone.at(path), "--text", "Wait!");
  await agree(laptop, path);
  // The laptop cannot be first then.
  await laptop.cli("daemon", "stop");
  await place.serve();
  await eventually(async () => {
    const { spaces } = await phone.json<{ spaces: { pending: number; online?: boolean }[] }>(
      "status",
    );
    expect(JSON.stringify(spaces)).not.toContain('"pending": 1');
  });
  await laptop.cli("status");
  await eventually(async () => {
    const { files } = await laptop.question(path);
    expect(files.some((f) => f.path.startsWith("answers/"))).toBe(true);
  });
  await goOn(laptop, path).catch(() => {});
  expect(sent(place)).toEqual([]);
  // Nothing of it is lost.
  await eventually(async () => {
    const { files } = await phone.question(path);
    expect(files.some((f) => f.path.startsWith("answers/"))).toBe(true);
  });
});

test("disconnecting keeps a synced agreement from running on two devices", async () => {
  const other = await place.device("other");
  await addMail(other, place);
  const path = await askToSend(laptop);
  await agree(laptop, path);
  await arrives(other, path, "agreed");
  await other.cli("disconnect");
  await goOn(laptop, path);
  await expect(goOn(other, path)).rejects.toMatchObject({ code: 75 });
  expect(sent(place)).toEqual([mail]);
});
