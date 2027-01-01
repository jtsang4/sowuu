import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { Core } from "../src/core.ts";
import { eventually, startCore, tempDir } from "./helpers.ts";
import { install, met, publish, twoDevices } from "./mail.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** People ask to have something repaired. Sowuu knows nothing of it. */
const TYPES = `
import { defineTypes } from "@sowuu/sdk";
export default defineTypes((ctx) => {
  const actions = { done: { title: "Done", run: () => ({ set: { stage: "done" } }) } };
  const common = { date: { field: "by" }, overview: { stage: ["asked"] }, actions };
  ctx.type({ id: "repair", title: "Repair", ...common });
  ctx.type({ id: "loan", title: "Loan", ...common });
});`;
const shape = {
  name: "workshop",
  owns: ["repair", "loan"],
  types: TYPES,
  collector: `import { defineCollector } from "@sowuu/sdk"; export default defineCollector(() => {});`,
};

beforeEach(() => {
  // Only the clock on the wall. What waits for the disk or the network goes on as it is.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2027, 1, 10, 9) });
});
afterEach(() => void vi.useRealTimers());
const later = (time: number) => vi.setSystemTime(Date.now() + time);
/** As somebody writes it who means the clock on the wall. */
const at = (time: number) => new Date(time).toLocaleString("sv").slice(0, 16).replace(" ", "T");

async function workshop(name = "laptop"): Promise<Core> {
  const dir = tempDir();
  const core = await startCore(dir, name);
  await install(core, publish(dir, shape));
  await eventually(() => expect(core.extensions.get("workshop")).toBeDefined());
  return core;
}
function ask(core: Core, path: string, hours: number | null, text = ""): string {
  const by = hours === null ? "" : `by: ${at(Date.now() + hours * HOUR)}\n`;
  const title = path.split("/").at(-1)!;
  const index = `---\ntitle: ${title}\nstage: asked\n${by}---\n${text}\n`;
  return core.write({ uri: `personal/${path}`, files: { "index.md": index } }).uri;
}
const said = (core: Core) => core.notifyHere({ inUse: true }).show?.title ?? null;

test("the computer says it once, four hours before the end, to somebody who is there", async () => {
  const core = await workshop();
  const kiln = ask(core, "repair/kiln", 9, "# kiln\nThe door does not close.");
  ask(core, "repair/shelf", null);
  expect(said(core)).toBe(null);
  later(4.9 * HOUR);
  expect(said(core)).toBe(null);
  later(0.2 * HOUR);
  expect(core.notifyHere({ inUse: false })).toEqual({ show: null, waiting: [kiln] });
  expect(core.notifyHere({ inUse: true }).show).toEqual({
    uris: [kiln],
    title: "kiln",
    until: "Until 18:00",
    text: "The door does not close.",
  });
  expect(said(core)).toBe(null);
  const { open } = await core.overview();
  expect(open.items[0]?.notified).toEqual({ at: Date.now(), error: null, off: false });
  expect(open.items[1]?.notified).toBe(null);

  // Another end is something new.
  await core.act({ target: "personal/repair/kiln", action: "done" });
  expect(core.notifyHere({ inUse: true })).toEqual({ show: null, waiting: [] });
  core.here({ zone: "UTC", language: "en" });
  core.here({ zone: "UTC", language: "zh-CN" });
  vi.setSystemTime(new Date("2027-02-11T22:00Z"));
  core.write({
    uri: kiln,
    files: { "index.md": "---\ntitle: kiln\nstage: asked\nby: 2027-02-12T01:00\n---\n" },
  });
  later(MINUTE);
  expect(core.notifyHere({ inUse: true }).show?.until).toBe("明天 01:00 截止");
});

test("nobody hears of what they have seen, or what has ended", async () => {
  const core = await workshop();
  const kiln = ask(core, "repair/kiln", 2);
  ask(core, "repair/shelf", 1);
  // They have it in front of them before they could hear of it.
  expect(said(core)).toBe(null);
  core.seen({ uris: [kiln] });
  later(HOUR);
  expect(core.notifyHere({ inUse: true })).toEqual({ show: null, waiting: [] });
});

test("one message covers all that is due, and each one of a day makes the next wait longer", async () => {
  const core = await workshop();
  ask(core, "repair/a", 3);
  ask(core, "repair/b", 2);
  ask(core, "repair/c", 12);
  later(MINUTE);
  expect(core.notifyHere({ inUse: true }).show).toMatchObject({
    title: "b",
    until: "Until 11:00, and 1 more",
  });
  const waits: number[] = [];
  for (let minute = 0; minute < 8 * 60; minute += 10) {
    ask(core, `repair/n${minute}`, 2);
    later(MINUTE);
    if (said(core)) waits.push(minute / 60);
    later(9 * MINUTE);
  }
  expect(waits).toEqual([1, 3, 7]);
  // Another day begins without them.
  vi.setSystemTime(new Date(2027, 1, 11, 9));
  ask(core, "repair/next", 2);
  later(MINUTE);
  expect(said(core)).toBe("next");
});

test("people choose what they do not want to hear of, and the more exact choice counts", async () => {
  const core = await workshop();
  ask(core, "repair/kiln", 2);
  ask(core, "loan/drill", 3);
  later(MINUTE);
  core.notify({ target: "repair", on: false });
  expect(said(core)).toBe("drill");
  core.notify({ target: "sowuu://personal/repair/kiln", on: true });
  expect(core.notifications().rules).toEqual([
    { path: "repair/kiln", on: true },
    { path: "repair", on: false },
  ]);
  later(HOUR);
  expect(said(core)).toBe("kiln");
  core.notify({ target: "repair", on: true });
  core.notify({ target: "repair/kiln", on: true });
  expect(core.notifications().rules).toEqual([]);
  expect(() => core.notify({ target: "repairs", on: false })).toThrow(/no type/);
});

test("a pause is silent, and a notification that the system refused is no message", async () => {
  const core = await workshop();
  const kiln = ask(core, "repair/kiln", 3);
  later(MINUTE);
  await core.pause();
  expect(said(core)).toBe(null);
  await core.resume();
  expect(said(core)).toBe("kiln");
  core.notifyFailed({ uris: [kiln], error: "Not allowed" });
  const { open } = await core.overview();
  expect(open.items[0]?.notified?.error).toBe("Not allowed");
  // The system would refuse it again.
  later(HOUR);
  expect(core.notifyHere({ inUse: true })).toEqual({ show: null, waiting: [kiln] });
});

test("what was seen or said on one device is not said on another", async () => {
  const dir = tempDir();
  const { laptop: first, server: second, join } = await twoDevices(dir);
  await join();
  await met(first, second);
  await install(first, publish(dir, shape));
  for (const core of [first, second])
    await eventually(() => expect(core.extensions.get("workshop")).toBeDefined());
  const kiln = ask(first, "repair/kiln", 3);
  const shelf = ask(first, "repair/shelf", 3.5);
  const waiting = (core: Core) => core.notifyHere({ inUse: false }).waiting;
  await eventually(() => expect(waiting(second)).toEqual([kiln, shelf]));
  second.seen({ uris: [kiln] });
  await eventually(() => expect(waiting(first)).toEqual([shelf]));
  later(MINUTE);
  await eventually(() => expect(said(first)).toBe("shelf"));
  await eventually(async () =>
    expect((await second.overview()).open.items[1]?.notified).toMatchObject({ error: null }),
  );
  expect(said(second)).toBe(null);
  // It stays there until somebody has seen it.
  expect(waiting(first)).toEqual([shelf]);

  // After its sleep, a device first asks what happened meanwhile.
  const late = ask(first, "repair/late", 9);
  await eventually(() => expect(waiting(second)).toContain(late));
  later(6 * HOUR);
  expect(said(second)).toBe(null);
  await eventually(() => expect(said(second)).toBe("late"));
});
