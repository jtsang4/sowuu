import * as fs from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { Core } from "../src/core.ts";
import { format } from "../src/document.ts";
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
  // A service that refuses while there is a file with that name.
  collector: `
import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { defineCollector } from "@sowuu/sdk";
export default defineCollector((ctx) => {
  ctx.notifier({
    id: "pager", title: "Pager", params: { number: { type: "string", required: true } },
    readers: ({ number }) => "The operator of " + number,
    send({ params, title, text, signal, ...other }) {
      if (Object.keys(other).length) throw new Error("Unexpected message fields");
      if (existsSync(join(DIR, "leak"))) throw new Error(params.number + " " + text);
      if (existsSync(join(DIR, "refuse"))) throw new Error("HTTP 503");
      const message = { from: ctx.device.slug, to: params.number, title, text };
      appendFileSync(join(DIR, "sent"), JSON.stringify(message) + "\\n");
    },
  });
});`,
};

beforeEach(() => {
  // Only the clock on the wall. What waits for the disk or the network goes on as it is.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2027, 1, 10, 9) });
});
afterEach(() => void vi.useRealTimers());
const later = (time: number) => vi.setSystemTime(Date.now() + time);
/** As somebody writes it who means the clock on the wall. */
const at = (time: number) => new Date(time).toLocaleString("sv").slice(0, 16).replace(" ", "T");

async function workshop(dir = tempDir()): Promise<Core> {
  const core = await startCore(dir, "laptop");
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
    text: "Until 18:00\nThe door does not close.",
  });
  expect(said(core)).toBe(null);
  const { open } = await core.overview();
  expect(open.items[0]?.notified).toEqual({
    way: null,
    at: Date.now(),
    error: null,
    off: false,
  });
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
  expect(core.notifyHere({ inUse: true }).show?.text).toBe("明天 01:00 截止");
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
    text: "Until 11:00, and 1 more",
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

const pager = { extension: "workshop", source: "pager", params: { number: "12" } };
interface Sent {
  from: string;
  to: string;
  title: string;
  text: string;
}
const sent = (dir: string): Sent[] =>
  fs.existsSync(join(dir, "sent"))
    ? fs
        .readFileSync(join(dir, "sent"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Sent)
    : [];
/** Somebody reads the number. Returns what was sent for that. */
async function add(core: Core, dir: string, request: Parameters<Core["tryNotifier"]>[0] = pager) {
  await core.tryNotifier(request);
  const first = sent(dir).at(-1)!;
  const { id } = core.confirmNotifier({ number: /\d{4}/.exec(first.text)![0] });
  fs.rmSync(join(dir, "sent"));
  return { first, id };
}
const titles = (dir: string) => sent(dir).map(({ title }) => title);

test("a notifier is on once somebody has read the number in a message that looks like all others", async () => {
  const dir = tempDir();
  const core = await workshop(dir);
  await expect(core.subscribe(pager)).rejects.toThrow("sowuu notify add workshop/pager");
  expect(await core.tryNotifier(pager)).toEqual({ readers: "The operator of 12" });
  expect(sent(dir)).toEqual([
    {
      from: "laptop",
      to: "12",
      title: "Can the plumber come on Friday?",
      text: expect.stringMatching(
        /The operator of 12 can read this\.\nYour number for Sowuu: \d{4}$/,
      ),
    },
  ]);
  for (const _ of [1, 2, 3])
    expect(() => core.confirmNotifier({ number: "no" })).toThrow("not the number");
  expect(() => core.confirmNotifier({ number: "no" })).toThrow("Add it again");
  expect(core.listSubscriptions()).toEqual([]);

  const all = await add(core, dir, { ...pager, params: { number: "1", shows: "all" } });
  expect(all.first.text).toMatch(/^Until 18:00\nIt takes two hours/);
  const nothing = await add(core, dir, { ...pager, params: { number: "2", shows: "nothing" } });
  expect(nothing.first.title).toBe("Something waits for you");
  expect(nothing.first.text).not.toMatch(/plumber|two hours/);
  await expect(core.runSubscription({ id: all.id })).rejects.toThrow("nothing to send");
});

test("ten minutes after the computer, somebody who has not seen it gets one message elsewhere", async () => {
  const dir = tempDir();
  const core = await workshop(dir);
  const { id } = await add(core, dir);
  const kiln = ask(core, "repair/kiln", 4, "The door does not close.");
  later(9 * MINUTE);
  await core.tell();
  expect(said(core)).toBe("kiln");
  later(9 * MINUTE);
  await core.tell();
  expect(sent(dir)).toEqual([]);
  later(MINUTE);
  await core.tell();
  await core.tell();
  later(HOUR);
  await core.tell();
  expect(sent(dir)).toEqual([{ from: "laptop", to: "12", title: "kiln", text: "Until 13:00" }]);
  const { open } = await core.overview();
  expect(open.items[0]?.notified).toMatchObject({ way: "Pager", error: null });
  expect(core.notifyHere({ inUse: true })).toEqual({ show: null, waiting: [kiln] });

  await core.unsubscribe({ id });
  await add(core, dir, { ...pager, params: { ...pager.params, shows: "all" } });
  const shelf = ask(core, "repair/shelf", 3, "The left one.");
  const drill = ask(core, "loan/drill", 2, "With both batteries.");
  core.seen({ uris: [shelf] });
  later(11 * MINUTE);
  await core.pause();
  await core.tell();
  await core.resume();
  expect(sent(dir)).toHaveLength(0);
  await core.tell();
  expect(sent(dir)).toMatchObject([{ title: "drill", text: "Until 12:19\nWith both batteries." }]);
  expect(core.notifyHere({ inUse: false }).waiting).toContain(drill);
});

test("a service that does not take a message is named, and gets it later", async () => {
  const dir = tempDir();
  const core = await workshop(dir);
  const { id } = await add(core, dir);
  ask(core, "repair/kiln", 4);
  fs.writeFileSync(join(dir, "refuse"), "");
  const notified = async () => (await core.overview()).open.items[0]?.notified;
  later(11 * MINUTE);
  await core.tell();
  expect(await notified()).toMatchObject({ way: "Pager", error: "HTTP 503" });
  expect(core.status().needs).toEqual([]);
  later(11 * MINUTE);
  await core.tell();
  expect(core.status().needs).toMatchObject([{ id, kind: "error", message: "HTTP 503" }]);
  expect(core.status()).toMatchObject({ retrying: [], unseen: [] });
  fs.rmSync(join(dir, "refuse"));
  await core.tell();
  expect(sent(dir)).toEqual([]);
  later(11 * MINUTE);
  await core.tell();
  expect(titles(dir)).toEqual(["kiln"]);
  expect(core.status().needs).toEqual([]);
  expect(await notified()).toMatchObject({ error: null });
});

test("of several devices, the next one sends only if the one before did not", async () => {
  const dir = tempDir();
  const { laptop, server, join: connect } = await twoDevices(dir);
  await connect();
  await met(laptop, server);
  await install(laptop, publish(dir, shape));
  for (const core of [laptop, server])
    await eventually(() => expect(core.extensions.get("workshop")).toBeDefined());
  await add(laptop, dir, { ...pager, devices: [server, laptop].map((c) => c.store.device.id) });
  const kiln = ask(laptop, "repair/kiln", 4);
  const waiting = (core: Core) => core.notifyHere({ inUse: false }).waiting;
  await eventually(() => {
    expect(server.listSubscriptions()).toHaveLength(1);
    expect(waiting(server)).toEqual([kiln]);
  });
  const tell = async (core: Core) => {
    // The first look after a while only asks the others.
    await core.tell();
    await eventually(() => {
      const { state, lastSync } = core.status().spaces[0]!;
      expect(state).toBe("idle");
      expect(Date.now() - lastSync!).toBeLessThan(MINUTE);
    });
    await core.tell();
  };
  later(11 * MINUTE);
  await tell(laptop);
  expect(sent(dir)).toEqual([]);
  await tell(server);
  expect(sent(dir)).toMatchObject([{ from: "server", title: "kiln" }]);
  await eventually(async () =>
    expect((await laptop.overview()).open.items[0]?.notified?.way).toBe("Pager"),
  );
  later(10 * MINUTE);
  await tell(laptop);
  expect(sent(dir)).toHaveLength(1);

  // The server sleeps.
  ask(laptop, "repair/shelf", 4);
  later(HOUR);
  await tell(laptop);
  expect(sent(dir)[1]).toMatchObject({ from: "laptop", title: "shelf" });
});

test("only the settings tried by the person can send, even after an older device edits them", async () => {
  const dir = tempDir();
  const core = await workshop(dir);
  await core.pause();
  await expect(core.tryNotifier(pager)).rejects.toThrow(/paused/);
  expect(sent(dir)).toEqual([]);
  await core.resume();
  const forged = { ...pager, confirmed: true };
  await expect(core.subscribe(forged)).rejects.toThrow("notify add");
  const { id } = await add(core, dir);
  for (const params of [
    { number: "someone-else", shows: "title" },
    { number: "12", shows: "all" },
  ])
    expect(() => core.updateSubscription({ id, params })).toThrow("notify add");
  const path = "personal/system/subscription/" + id;
  const row = core.store.list(path, { system: true })[0]!.meta;
  core.store.put(
    path,
    { "index.md": format({ ...row, params: { number: "someone-else", shows: "all" } }, "") },
    { kind: "system" },
  );
  ask(core, "repair/kiln", 3, "Private");
  later(20 * MINUTE);
  await core.tell();
  expect(sent(dir)).toEqual([]);
  expect(core.status().needs).toMatchObject([
    { id, message: expect.stringContaining("notify add") },
  ]);
});

test("a service error cannot put the address or the body into a report", async () => {
  const dir = tempDir();
  const core = await workshop(dir);
  const { id } = await add(core, dir, {
    ...pager,
    params: { number: "private-address", shows: "all" },
  });
  fs.writeFileSync(join(dir, "leak"), "");
  ask(core, "repair/kiln", 3, "Private");
  later(20 * MINUTE);
  await core.tell();
  later(20 * MINUTE);
  await core.tell();
  expect(core.status().needs[0]?.id).toBe(id);
  expect(JSON.stringify(core.status().needs)).not.toMatch(/private-address|Private/);
  expect(JSON.stringify(core.store.db.kv("notified"))).not.toMatch(/private-address|Private/);
});
