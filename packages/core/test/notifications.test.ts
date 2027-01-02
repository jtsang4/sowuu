import * as fs from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vite-plus/test";
import { Core } from "../src/core.ts";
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
  const common = {
    date: { field: "by" },
    overview: { stage: ["asked", "agreed", "working"] },
    inProgress: {
      when: { stage: ["working"] }, until: "workingUntil",
      source: { id: "plumber", when: { stage: ["agreed"] } },
    },
    actions,
  };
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
  ctx.source({
    id: "plumber", title: "Plumber", interval: 3600, relation: "own", writes: "repair",
    changes: async () => ({ items: [] }), fetch: async () => null,
  });
  ctx.notifier({
    id: "pager", title: "Pager", params: { number: { type: "string", required: true } },
    readers: ({ number }) => "The operator of " + number,
    async send({ params, title, text, signal, ...other }) {
      if (existsSync(join(DIR, "hold"))) {
        appendFileSync(join(DIR, "started"), title);
        await new Promise(resolve => {
          const timer = setTimeout(resolve, 2000);
          signal.addEventListener("abort", () => {
            appendFileSync(join(DIR, "cancelled"), title);
            clearTimeout(timer);
            resolve();
          });
        });
        signal.throwIfAborted();
      }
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
  const core = await startCore(dir, "laptop", { builtinDir: join(dir, "none") });
  await install(core, publish(dir, shape));
  await eventually(() => expect(core.extensions.get("workshop")).toBeDefined());
  return core;
}
async function restart(dir: string) {
  const core = new Core(join(dir, "laptop"), {
    userHome: join(dir, "laptop-user"),
    builtinDir: join(dir, "none"),
  });
  onTestFinished(() => core.stop());
  await core.start();
  await core.extensions.started();
  return core;
}
function ask(core: Core, path: string, hours: number | null, text = ""): string {
  const by = hours === null ? "" : `by: ${at(Date.now() + hours * HOUR)}\n`;
  const title = path.split("/").at(-1)!;
  const index = `---\ntitle: ${title}\nstage: asked\n${by}---\n${text}\n`;
  return core.write({ uri: `personal/${path}`, files: { "index.md": index } }).uri;
}
const version = (core: Core, uri: string) => core.store.read(uri)!.revision;
const said = (core: Core) => core.notifyHere({ inUse: true }).show?.title ?? null;

test("the computer says it once, four hours before the end, to somebody who is there", async () => {
  const dir = tempDir();
  const core = await workshop(dir);
  const kiln = ask(core, "repair/kiln", 9, "# kiln\nThe door does not close.");
  ask(core, "repair/shelf", null);
  expect(said(core)).toBe(null);
  later(4.9 * HOUR);
  expect(said(core)).toBe(null);
  later(0.2 * HOUR);
  expect(core.notifyHere({ inUse: false })).toEqual({ show: null, waiting: [version(core, kiln)] });
  expect(core.notifyHere({ inUse: true }).show).toEqual({
    uris: [kiln],
    revisions: [version(core, kiln)],
    title: "kiln",
    text: "Due today at 18:00\nThe door does not close.",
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
  const { first } = await add(core, dir);
  expect(first.title).toContain("测试提醒");
  expect(first.text).toContain("今天 18:00 截止");
});

test("nobody hears of what they have seen, or what has ended", async () => {
  const core = await workshop();
  const kiln = ask(core, "repair/kiln", 2);
  ask(core, "repair/shelf", 1);
  // They have it in front of them before they could hear of it.
  expect(said(core)).toBe(null);
  core.seen({ revisions: [version(core, kiln)] });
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
    text: "Due today at 11:00 · 1 more",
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
  const mum = ask(core, "repair/妈妈 #2", 1);
  expect(core.notify({ target: mum, on: false })).toBe("repair/妈妈 #2");
  expect(said(core)).toBeNull();

  // Pages of types no extension declares can also be muted and unmuted, while missing ones cannot.
  const boat = core.write({
    uri: "personal/note/boat",
    files: { "index.md": "# Boat\n" },
  }).uri;
  const nested = core.write({
    uri: "personal/work/bills/jan",
    files: { "index.md": "# Jan\n" },
  }).uri;
  expect(core.notify({ target: "note/boat", on: false })).toBe("note/boat");
  expect(core.notify({ target: boat, on: true })).toBe("note/boat");
  expect(core.notify({ target: "work/bills/jan", on: false })).toBe("work/bills/jan");
  expect(core.notify({ target: nested, on: true })).toBe("work/bills/jan");
  expect(core.notify({ target: "work", on: false })).toBe("work");
  expect(core.notify({ target: "work", on: true })).toBe("work");
  expect(() => core.notify({ target: "note/missing", on: false })).toThrow(/no type/);
});

test("a pause is silent, and a notification that the system refused is no message", async () => {
  const core = await workshop();
  const kiln = ask(core, "repair/kiln", 3);
  expect(core.status().runsByItself).toBe(true);
  later(MINUTE);
  await core.pause();
  expect(core.notifications().automaticPause).toMatchObject({ device: "laptop" });
  expect(said(core)).toBe(null);
  await core.resume();
  expect(core.notifications().automaticPause).toBeNull();
  expect(said(core)).toBe("kiln");
  core.notifyFailed({ revisions: [version(core, kiln)] });
  const { open } = await core.overview();
  expect(open.items[0]?.notified?.error).toMatch(/Check notification permissions/);
  // The system would refuse it again.
  later(HOUR);
  expect(core.notifyHere({ inUse: true })).toEqual({ show: null, waiting: [version(core, kiln)] });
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
  await eventually(() =>
    expect(waiting(second)).toEqual([version(first, kiln), version(first, shelf)]),
  );
  second.seen({ revisions: [version(first, kiln)] });
  await eventually(() => expect(waiting(first)).toEqual([version(first, shelf)]));
  later(MINUTE);
  await eventually(() => expect(said(first)).toBe("shelf"));
  await eventually(async () =>
    expect((await second.overview()).open.items[1]?.notified).toMatchObject({ error: null }),
  );
  expect(said(second)).toBe(null);
  // It stays there until somebody has seen it.
  expect(waiting(first)).toEqual([version(first, shelf)]);

  // After its sleep, a device first asks what happened meanwhile.
  const late = ask(first, "repair/late", 9);
  await eventually(() => expect(waiting(second)).toContain(version(first, late)));
  later(6 * HOUR);
  expect(said(second)).toBe(null);
  await eventually(() => expect(said(second)).toBe("late"));
  const last = async () => (await first.overview()).open.items[0]?.notified;
  await eventually(async () => expect(await last()).toMatchObject({ error: null }));
  await second.stop();
  await first.revoke({ device: second.store.device.id });
  expect(await last()).toMatchObject({ error: null });
  later(90 * MINUTE);
  await first.sync();
  expect(said(first)).toBe(null);
  await first.stop();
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
  await expect(core.subscribe(pager)).rejects.toThrow("sowuu auto add workshop/pager");
  expect(await core.tryNotifier(pager)).toEqual({ readers: "The operator of 12" });
  expect(sent(dir)).toEqual([
    {
      from: "laptop",
      to: "12",
      title: "Test reminder · Can the plumber come on Friday?",
      text: expect.stringMatching(/The operator of 12 can read these reminders\..*Sowuu: \d{4}$/),
    },
  ]);
  for (const _ of [1, 2, 3])
    expect(() => core.confirmNotifier({ number: "no" })).toThrow("not the number");
  expect(() => core.confirmNotifier({ number: "no" })).toThrow("Add it again");
  expect(core.listSubscriptions()).toEqual([]);

  const all = await add(core, dir, { ...pager, params: { number: "1", shows: "all" } });
  expect(all.first.text).toMatch(/^Due today at 18:00\nThe water will be off for two hours/);
  const nothing = await add(core, dir, { ...pager, params: { number: "2", shows: "nothing" } });
  expect(nothing.first.title).toBe("Test reminder · A deadline is approaching");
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
  expect(sent(dir)).toEqual([
    { from: "laptop", to: "12", title: "kiln", text: "Due today at 13:00" },
  ]);
  const { open } = await core.overview();
  expect(open.items[0]?.notified).toMatchObject({ way: "Pager", error: null });
  expect(core.notifyHere({ inUse: true })).toEqual({ show: null, waiting: [version(core, kiln)] });

  await core.unsubscribe({ id });
  await add(core, dir, { ...pager, params: { ...pager.params, shows: "all" } });
  const shelf = ask(core, "repair/shelf", 3, "The left one.");
  const drill = ask(core, "loan/drill", 2, "With both batteries.");
  core.seen({ revisions: [version(core, shelf)] });
  later(11 * MINUTE);
  await core.pause();
  await core.tell();
  await core.resume();
  expect(sent(dir)).toHaveLength(0);
  await core.tell();
  expect(sent(dir)).toMatchObject([
    { title: "drill", text: "Due today at 12:19\nWith both batteries." },
  ]);
  expect(core.notifyHere({ inUse: false }).waiting).toContain(version(core, drill));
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
    expect(waiting(server)).toEqual([version(laptop, kiln)]);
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

  // Both wake up late, during the laptop's turn.
  const shelf = ask(laptop, "repair/shelf", 4);
  await eventually(() => expect(server.store.read(shelf)).not.toBeNull());
  later(65 * MINUTE);
  await Promise.all([tell(laptop), tell(server)]);
  expect(sent(dir).slice(1)).toMatchObject([{ from: "laptop", title: "shelf" }]);
  await server.stop();
  await laptop.stop();
});

test("only the settings tried by the person can send, even after an older device edits them", async () => {
  const dir = tempDir();
  const core = await workshop(dir);
  await core.pause();
  await expect(core.tryNotifier(pager)).rejects.toThrow(/paused/);
  expect(sent(dir)).toEqual([]);
  await core.resume();
  const forged = { ...pager, confirmed: true };
  await expect(core.subscribe(forged)).rejects.toThrow("auto add");
  const { id } = await add(core, dir);
  for (const params of [
    { number: "someone-else", shows: "title" },
    { number: "12", shows: "all" },
  ])
    expect(() => core.updateSubscription({ id, params })).toThrow("auto set");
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
  expect(core.status().needs).toMatchObject([{ id, message: expect.stringContaining("auto add") }]);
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

test("a fast writer cannot move a notification past its end", async () => {
  const core = await workshop();
  later(2 * HOUR);
  ask(core, "repair/kiln", 1);
  later(-2 * HOUR);
  expect(said(core)).toBe("kiln");
});

test("what is due in a month is due on its last day", async () => {
  const core = await workshop();
  const index = "---\ntitle: fence\nstage: asked\nby: 2027-02\n---\n";
  core.write({ uri: "personal/repair/fence", files: { "index.md": index } });
  vi.setSystemTime(new Date(2027, 1, 28, 19, 59));
  expect(said(core)).toBeNull();
  later(2 * MINUTE);
  expect(core.notifyHere({ inUse: true }).show?.text).toBe("Due today");
});

test("twenty 07:00 deadlines make one evening reminder, even across a restart", async () => {
  const dir = tempDir();
  const core = await workshop(dir);
  await add(core, dir);
  core.here({ zone: "Asia/Shanghai", language: "en" });
  vi.setSystemTime(new Date("2027-02-11T11:00Z"));
  for (let i = 0; i < 20; i++) ask(core, "repair/kiln-" + i, 12);
  later(59 * MINUTE);
  expect(said(core)).toBeNull();
  later(MINUTE);
  expect(core.notifyHere({ inUse: true }).show?.text).toBe("Due tomorrow at 07:00 · 19 more");
  later(9 * MINUTE);
  await core.tell();
  expect(sent(dir)).toEqual([]);
  later(MINUTE);
  await core.tell();
  expect(sent(dir)).toMatchObject([{ text: "Due tomorrow at 07:00 · 19 more" }]);
  await core.stop();
  const after = await restart(dir);
  later(7 * HOUR);
  await after.tell();
  expect(sent(dir)).toHaveLength(1);
  expect(said(after)).toBe(null);
});

test("an answer, a conflict, a new end or a mute cancels a message still on its way", async () => {
  const dir = tempDir();
  const core = await workshop(dir);
  await add(core, dir);
  fs.writeFileSync(join(dir, "hold"), "");
  const hold = async (name: string, change: () => unknown) => {
    const uri = ask(core, "repair/" + name, 3);
    later(12 * MINUTE);
    const sending = core.tell();
    await eventually(() => expect(fs.readFileSync(join(dir, "started"), "utf8")).toContain(name));
    await change();
    await sending;
    await eventually(() => expect(fs.readFileSync(join(dir, "cancelled"), "utf8")).toContain(name));
    expect(sent(dir)).toEqual([]);
    expect(
      (await core.overview()).open.items.find((i) => i.uri === uri)?.notified ?? null,
    ).toBeNull();
  };
  await hold("shelf", () => core.act({ target: "personal/repair/shelf", action: "done" }));
  await hold("door", () => {
    const other = ask(core, "repair/window", 3);
    core.seen({ revisions: [version(core, other)] });
    core.store.integrate({
      ...core.store.head("personal/repair/window")!,
      device: "shed",
      path: "personal/repair/door",
      id: "otherside",
    });
  });
  expect(core.status().conflicts.map(({ uri }) => uri)).toEqual(["sowuu://personal/repair/door"]);
  expect(core.notifyHere({ inUse: true })).toEqual({ show: null, waiting: [] });
  await hold("drill", () => ask(core, "repair/drill", 10));
  await hold("kiln", () => core.notify({ target: "repair", on: false }));
  fs.rmSync(join(dir, "hold"));
  await core.tell();
  expect(sent(dir)).toEqual([]);
  await core.stop();
  const after = await restart(dir);
  await after.tell();
  expect(sent(dir)).toEqual([]);
  after.notify({ target: "repair", on: true });
  await after.tell();
  expect(titles(dir)).toEqual(["kiln"]);
});

test("a removed device with a copy of the subscription does not send", async () => {
  const dir = tempDir();
  const { laptop, server, join: connect } = await twoDevices(dir);
  await connect();
  await met(laptop, server);
  await install(laptop, publish(dir, shape));
  await eventually(() => expect(server.extensions.get("workshop")).toBeDefined());
  await add(laptop, dir, { ...pager, devices: [server.store.device.id] });
  const uri = ask(laptop, "repair/kiln", 4);
  await eventually(() => expect(server.store.read(uri)).not.toBeNull());
  await eventually(() => expect(server.listSubscriptions()[0]?.here).toBe(true));
  await laptop.revoke({ device: server.store.device.id });
  await server.sync().catch(() => {});
  later(30 * MINUTE);
  await server.tell();
  expect(sent(dir)).toEqual([]);
  await server.stop();
  await laptop.stop();
});

test("a late click or failure for an earlier version cannot silence a new end", async () => {
  const core = await workshop();
  ask(core, "repair/pump", 3);
  later(MINUTE);
  const old = core.notifyHere({ inUse: true }).show!;
  ask(core, "repair/pump", 4);
  core.seen(old);
  core.notifyFailed(old);
  later(HOUR);
  expect(said(core)).toBe("pump");
});

test("a paused send stops and can finish once after a restart", async () => {
  const dir = tempDir();
  const core = await workshop(dir);
  await add(core, dir);
  fs.writeFileSync(join(dir, "hold"), "");
  ask(core, "repair/shelf", 4);
  later(12 * MINUTE);
  const sending = core.tell();
  await eventually(() => expect(fs.existsSync(join(dir, "started"))).toBe(true));
  await core.pause();
  await sending;
  await core.stop();
  fs.rmSync(join(dir, "hold"));
  const after = await restart(dir);
  await after.tell();
  expect(sent(dir)).toEqual([]);
  await after.resume();
  await Promise.all([after.tell(), after.tell()]);
  expect(titles(dir)).toEqual(["shelf"]);
});

test("after days asleep a sender skips expired items and sends only the confirmed fields", async () => {
  const dir = tempDir();
  const core = await workshop(dir);
  await add(core, dir, { ...pager, params: { number: "12", shows: "nothing" } });
  ask(core, "repair/expired", 2);
  ask(core, "repair/private", 75, "Private text");
  ask(core, "loan/muted", 75);
  core.notify({ target: "loan", on: false });
  later(72 * HOUR);
  await core.tell();
  expect(sent(dir)).toEqual([
    { from: "laptop", to: "12", title: "A deadline is approaching", text: "Due today at 12:00" },
  ]);
});

test("a pending phone message and the desktop cannot both claim the same reminder", async () => {
  const dir = tempDir();
  const core = await workshop(dir);
  await add(core, dir);
  ask(core, "repair/door", 4);
  later(12 * MINUTE);
  fs.writeFileSync(join(dir, "hold"), "");
  const sending = core.tell();
  await eventually(() => expect(fs.existsSync(join(dir, "started"))).toBe(true));
  expect(said(core)).toBeNull();
  await sending;
  expect(titles(dir)).toEqual(["door"]);
  expect(said(core)).toBeNull();
  fs.rmSync(join(dir, "hold"));
  later(10 * MINUTE);
  await core.tell();
  expect(titles(dir)).toEqual(["door"]);
});

test("the evening includes a 22:00 reminder but leaves 08:00 for the morning", async () => {
  const core = await workshop();
  vi.setSystemTime(new Date(2027, 1, 10, 21, 30));
  ask(core, "repair/early", 4.5);
  ask(core, "repair/noon", 14.5);
  expect(said(core)).toBe("early");
  later(10.5 * HOUR - MINUTE);
  expect(said(core)).toBeNull();
  later(MINUTE);
  expect(said(core)).toBe("noon");
});

test("overnight, only an active computer speaks before 07:00 and the phone skips what expired", async () => {
  const dir = tempDir();
  const core = await workshop(dir);
  await add(core, dir);
  vi.setSystemTime(new Date(2027, 1, 11, 1));
  ask(core, "repair/expired", 6);
  ask(core, "repair/early", 6.5);
  ask(core, "repair/later", 9);
  expect(core.notifyHere({ inUse: false }).show).toBeNull();
  expect(core.notifyHere({ inUse: true }).show?.text).toBe("Due today at 07:00 · 1 more");
  later(3 * HOUR);
  await core.tell();
  expect(sent(dir)).toEqual([]);
  later(3 * HOUR - 15 * MINUTE);
  ask(core, "repair/last", 20 / 60);
  later(14 * MINUTE);
  await core.tell();
  expect(sent(dir)).toEqual([]);
  later(MINUTE);
  await core.tell();
  expect(sent(dir)).toMatchObject([{ title: "last", text: "Due today at 07:05 · 1 more" }]);
  expect((await core.overview()).ended.items.map((i) => i.title)).toEqual(["expired"]);
  expect(said(core)).toBeNull();
  later(HOUR);
  expect(said(core)).toBe("later");
});

test("between 07:00 and 08:00, the phone still gives the computer its ten-minute head start", async () => {
  const dir = tempDir();
  const core = await workshop(dir);
  await add(core, dir);
  vi.setSystemTime(new Date(2027, 1, 11, 7, 30));
  ask(core, "repair/morning", 1);
  expect(core.notifyHere({ inUse: true }).show?.title).toBe("morning");
  await core.tell();
  expect(sent(dir)).toEqual([]);
  later(9 * MINUTE);
  await core.tell();
  expect(sent(dir)).toEqual([]);
  later(MINUTE);
  await core.tell();
  expect(sent(dir)).toMatchObject([{ title: "morning" }]);
});

test("a question at 21:55 can still reach the phone before the night", async () => {
  const dir = tempDir();
  const core = await workshop(dir);
  await add(core, dir);
  vi.setSystemTime(new Date(2027, 1, 11, 21, 55));
  ask(core, "repair/door", 9 + 5 / 60);
  expect(said(core)).toBe("door");
  later(3 * MINUTE);
  await core.tell();
  expect(sent(dir)).toEqual([]);
  later(MINUTE);
  await core.tell();
  expect(sent(dir)).toMatchObject([{ text: "Due tomorrow at 07:00" }]);
  later(MINUTE);
  await core.tell();
  expect(sent(dir)).toHaveLength(1);
});

test("a retry cannot cross 22:00, even if the deadline is the same evening", async () => {
  const dir = tempDir();
  const core = await workshop(dir);
  await add(core, dir);
  vi.setSystemTime(new Date(2027, 1, 11, 21, 39));
  ask(core, "repair/tonight", 2);
  fs.writeFileSync(join(dir, "refuse"), "");
  later(11 * MINUTE);
  await core.tell();
  expect((await core.overview()).open.items[0]?.notified?.error).toBe("HTTP 503");
  fs.rmSync(join(dir, "refuse"));
  later(10 * MINUTE);
  await core.tell();
  expect(sent(dir)).toEqual([]);
  expect(said(core)).toBeNull();
});

test("20:00 stays on the evening before a daylight saving change", async () => {
  const core = await workshop();
  core.here({ zone: "America/New_York", language: "en" });
  vi.setSystemTime(new Date("2027-03-14T00:59Z"));
  ask(core, "repair/door", 10 + 1 / 60);
  expect(said(core)).toBeNull();
  later(MINUTE);
  expect(core.notifyHere({ inUse: true }).show?.text).toBe("Due tomorrow at 07:00");
});

test("something in progress does not remind until it stalls or waits again", async () => {
  const dir = tempDir();
  const core = await workshop(dir);
  await add(core, dir);
  const by = at(Date.now() + 2 * HOUR);
  const workingUntil = new Date(Date.now() + 25 * MINUTE).toISOString();
  core.write({
    uri: "personal/repair/boiler",
    files: {
      "index.md": `---\ntitle: boiler\nstage: working\nby: ${by}\nworkingUntil: ${workingUntil}\n---\n`,
    },
  });
  expect(core.notifyHere({ inUse: true })).toEqual({ show: null, waiting: [] });
  await core.tell();
  expect(sent(dir)).toEqual([]);

  // Once the in-progress timeout passes while the deadline is still ahead, it reminds again.
  later(30 * MINUTE);
  expect(said(core)).toBe("boiler");
});

test("what a source takes up by itself does not remind, unless nobody did for a day", async () => {
  const core = await workshop();
  const { id } = await core.subscribe({ extension: "workshop", source: "plumber" });
  const by = at(Date.now() + 26 * HOUR);
  core.write({
    uri: "personal/repair/boiler",
    files: { "index.md": `---\ntitle: boiler\nstage: agreed\nby: ${by}\n---\n` },
  });
  later(30 * MINUTE);
  expect(core.notifyHere({ inUse: true })).toEqual({ show: null, waiting: [] });
  core.updateSubscription({ id, enabled: false });
  later(23 * HOUR);
  expect(core.notifyHere({ inUse: true })).toEqual({ show: null, waiting: [] });
  later(HOUR);
  expect(said(core)).toBe("boiler");
});

test("a notifier works as before until the change of it is confirmed", async () => {
  const dir = tempDir();
  const core = await workshop(dir);
  const first = await add(core, dir, { ...pager, params: { number: "12", shows: "title" } });
  expect(core.listSubscriptions()).toMatchObject([
    { id: first.id, values: [], params: { shows: "title" } },
  ]);

  // Only `shows` changes, so the message goes where they went before.
  await core.tryNotifier({
    extension: "workshop",
    source: "pager",
    params: { shows: "all" },
    replace: first.id,
  });
  const testMsg = sent(dir).at(-1)!;
  expect(testMsg.to).toBe("12");
  expect(testMsg.text).toMatch(/The water will be off/);
  expect(() => core.confirmNotifier({ number: "0" })).toThrow("not the number");
  expect(core.listSubscriptions()).toMatchObject([{ id: first.id, params: { shows: "title" } }]);
  const replaced = core.confirmNotifier({ number: /\d{4}/.exec(testMsg.text)![0] });
  expect(replaced.id).not.toBe(first.id);
  expect(replaced.replaced).toBe(first.id);
  expect(core.listSubscriptions()).toMatchObject([
    { id: replaced.id, values: [], params: { shows: "all" } },
  ]);
});

test("Tell me right away works on a plain folder with no extensions, ignores old items and own edits, and tracks single-page updates", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop", { builtinDir: join(dir, "none") });
  expect(core.status().runsByItself).toBe(false);
  // Pre-existing file before opting in must not ring.
  core.write({ uri: "personal/kiln-alerts/old", files: { "index.md": "# Old alarm\n" } });
  // Empty plain folder on disk can also be opted in before its first file arrives.
  fs.mkdirSync(join(core.store.root, "personal/deliveries"), { recursive: true });
  expect(core.notify({ target: "deliveries", on: true, now: true, why: "parcel arrived" })).toBe(
    "deliveries",
  );
  expect(core.notify({ target: "kiln-alerts", on: true, now: true, why: "kiln overheated" })).toBe(
    "kiln-alerts",
  );
  expect(core.status().runsByItself).toBe(true);
  later(2 * MINUTE);
  expect(said(core)).toBeNull();

  // An edit by the person themselves in the app does not ring.
  core.write({
    uri: "personal/kiln-alerts/own-note",
    files: { "index.md": "# My own test\n" },
    actor: "desktop",
  });
  later(2 * MINUTE);
  expect(said(core)).toBeNull();

  // A new file written by a script or agent rings after 1 minute.
  const { uri } = core.write({
    uri: "personal/kiln-alerts/overheat",
    files: { "index.md": "# Kiln overheated\nSensor 2 hit 1320 C.\n" },
  });
  expect(said(core)).toBeNull();
  later(MINUTE);
  expect(core.notifyHere({ inUse: true }).show).toMatchObject({
    uris: [uri],
    title: "Kiln overheated",
    text: "New\nSensor 2 hit 1320 C.",
  });
  expect(core.read({ uri })?.notified).toMatchObject({
    way: null,
    error: null,
    off: false,
    now: "kiln-alerts",
  });

  // Seeing it cancels further reminders, and a later edit to the same folder item does not ring again.
  core.seen({ revisions: [version(core, uri)] });
  later(2 * HOUR);
  core.write({ uri, files: { "index.md": "# Kiln overheated\nFixed relay.\n" } });
  later(2 * MINUTE);
  expect(said(core)).toBeNull();

  // A single-resource rule rings again on each new non-desktop revision, and skips desktop edits.
  const visa = core.write({
    uri: "personal/note/visa",
    files: { "index.md": "# Visa\nPending\n" },
  }).uri;
  core.notify({ target: visa, on: true, now: true, why: "visa status changed" });
  later(2 * MINUTE);
  expect(said(core)).toBeNull();
  core.write({ uri: visa, files: { "index.md": "# Visa\nApproved\n" } });
  later(MINUTE);
  expect(said(core)).toBe("Visa");
  core.seen({ revisions: [version(core, visa)] });
  later(2 * HOUR);
  core.write({ uri: visa, files: { "index.md": "# Visa\nMy note\n" }, actor: "desktop" });
  later(2 * MINUTE);
  expect(said(core)).toBeNull();
  later(HOUR);
  core.write({ uri: visa, files: { "index.md": "# Visa\nReady for pickup\n" } });
  later(MINUTE);
  expect(said(core)).toBe("Visa");

  // Turning off stops future items and removes `now` from `read()`.
  core.notify({ target: "kiln-alerts", on: true, now: false });
  expect(core.read({ uri })?.notified?.now).toBeUndefined();
  later(4 * HOUR);
  core.write({ uri: "personal/kiln-alerts/second", files: { "index.md": "# Second\n" } });
  later(2 * MINUTE);
  expect(said(core)).toBeNull();
});

test("Tell me right away on an Overview type keeps answered items silent, rings past tomorrowNoon, batches 20, and respects night and pause", async () => {
  const dir = tempDir();
  const core = await workshop(dir);
  await add(core, dir, { ...pager, params: { number: "12", shows: "title" } });
  core.notify({ target: "repair", on: true, now: true, why: "urgent repair" });
  core.notify({ target: "repair/noisy", on: false });

  // Undated Overview item rings right away; child mute overrides parent `now`.
  later(MINUTE);
  const leak = ask(core, "repair/leak", null, "Water on the floor.");
  ask(core, "repair/noisy", null, "Ignore me.");
  later(MINUTE);
  expect(core.notifyHere({ inUse: true }).show).toMatchObject({
    title: "leak",
    text: "New\nWater on the floor.",
  });
  expect((await core.overview()).open.items.find((i) => i.uri === leak)?.notified).toMatchObject({
    way: null,
    now: "repair",
  });
  // Answering/finishing it cancels phone delivery, and later edits to that answered item never ring.
  await core.act({ target: leak, action: "done" });
  later(15 * MINUTE);
  await core.tell();
  expect(sent(dir)).toEqual([]);
  later(2 * HOUR);
  core.write({
    uri: leak,
    files: { "index.md": "---\ntitle: leak\nstage: done\n---\nFollow-up note.\n" },
  });
  later(2 * MINUTE);
  expect(said(core)).toBeNull();

  // A dated item 48 hours away (past tomorrowNoon) still rings right away with its real deadline.
  const tuesday = ask(core, "repair/tuesday", 48, "Cancel parts before cutoff.");
  later(MINUTE);
  expect(said(core)).toBe("tuesday");
  // Already said for this deadline, so 4 hours before it does not duplicate-ring.
  later(44 * HOUR);
  expect(said(core)).toBeNull();
  await core.act({ target: tuesday, action: "done" });

  // Twenty at once batch into one message on desktop and phone, and pause silences them.
  vi.setSystemTime(new Date(2027, 1, 13, 10, 0));
  for (let i = 0; i < 20; i++) ask(core, `repair/burst-${i}`, null);
  later(MINUTE);
  await core.pause();
  expect(said(core)).toBeNull();
  await core.tell();
  expect(sent(dir)).toEqual([]);
  await core.resume();
  expect(core.notifyHere({ inUse: true }).show?.text).toBe("New · 19 more");
  later(10 * MINUTE);
  await core.tell();
  expect(sent(dir)).toMatchObject([{ text: "New · 19 more" }]);

  // Overnight (01:00): active desktop rings after 1 minute; phone waits until 07:00 and skips handled items.
  vi.setSystemTime(new Date(2027, 1, 14, 1, 0));
  const nightDone = ask(core, "repair/night-done", null);
  const nightOpen = ask(core, "repair/night-open", null);
  later(MINUTE);
  expect(core.notifyHere({ inUse: true }).show?.text).toBe("New · 1 more");
  await core.tell();
  expect(sent(dir)).toHaveLength(1);
  await core.act({ target: nightDone, action: "done" });
  later(5 * HOUR + 58 * MINUTE);
  await core.tell();
  expect(sent(dir)).toHaveLength(1);
  later(MINUTE);
  await core.tell();
  expect(sent(dir)).toHaveLength(2);
  expect(sent(dir)[1]).toMatchObject({ title: "night-open", text: "New" });
  expect(nightOpen).toContain("repair/night-open");
});

test("second device without a local extension still notifies, and stored values fit v0.9.1 and pre-now schemas", async () => {
  const dir = tempDir();
  const { laptop, server, join: connect } = await twoDevices(dir);
  await connect();
  await met(laptop, server);
  // Install `workshop` only on `laptop` as a local extension; `server` does not have it.
  await install(laptop, publish(dir, shape));
  await eventually(() => expect(laptop.extensions.get("workshop")).toBeDefined());
  expect(server.extensions.get("workshop")).toBeUndefined();

  laptop.notify({ target: "repair", on: true, now: true, why: "workshop alert" });
  await eventually(() =>
    expect(server.notifications().rules).toMatchObject([{ path: "repair", now: true }]),
  );
  later(MINUTE);
  const leak = ask(laptop, "repair/leak", null, "Pipe burst.");
  await eventually(() => expect(server.store.read(leak)).not.toBeNull());
  later(MINUTE);
  // Even without the local extension, the second device still notifies on desktop.
  expect(server.notifyHere({ inUse: true }).show).toMatchObject({
    title: "leak",
    text: "New\nPipe burst.",
  });
  // Seeing it on laptop silences it everywhere.
  laptop.seen({ revisions: [version(laptop, leak)] });
  await eventually(() => expect(server.notifyHere({ inUse: false }).waiting).toEqual([]));

  // Validate stored `notify` rule and `DeviceReport` against exact v0.9.1 and pre-`now` schemas.
  const { z } = await import("zod");
  const preNowRule = z.object({ on: z.boolean() });
  const storedRule = laptop.store.list("personal/system/notify", { system: true })[0]!.meta;
  expect(preNowRule.parse(storedRule)).toEqual({ on: true });
  const v091Trouble = z.object({
    kind: z
      .enum(["error", "unavailable", "off", "failed", "missing", "no-source", "nobody"])
      .catch("error"),
    message: z.string().optional(),
  });
  const v091Report = z.object({
    name: z.string(),
    slug: z.string().optional(),
    platform: z.string(),
    version: z.string(),
    left: z.boolean().default(false),
    extensions: z.record(z.string(), v091Trouble).default({}),
    subscriptions: z.record(z.string(), v091Trouble).default({}),
  });
  await eventually(() =>
    expect(laptop.store.list("personal/system/device", { system: true }).length).toBeGreaterThan(0),
  );
  for (const row of laptop.store.list("personal/system/device", { system: true })) {
    expect(v091Report.safeParse(row.meta).success).toBe(true);
  }
  await server.stop();
  await laptop.stop();
});

test("desktop reminders on this computer stay on at first and can be switched off", async () => {
  const dir = tempDir();
  const core = await workshop(dir);
  await add(core, dir);
  expect(core.notifications().here).toBe(true);
  ask(core, "repair/kiln", 3);
  later(MINUTE);

  core.setNotifyHere({ on: false });
  expect(core.notifications().here).toBe(false);
  expect(core.notifyHere({ inUse: true })).toEqual({ show: null, waiting: [] });

  // Setting persists across a restart, silences "Tell me right away" here too, and does not silence phone notifications.
  await core.stop();
  const after = await restart(dir);
  expect(after.notifications().here).toBe(false);
  expect(after.notifyHere({ inUse: true })).toEqual({ show: null, waiting: [] });
  later(11 * MINUTE);
  await after.tell();
  expect(titles(dir)).toEqual(["kiln"]);

  after.notify({ target: "repair", on: true, now: true, why: "urgent" });
  later(MINUTE);
  ask(after, "repair/burst", null);
  later(MINUTE);
  expect(after.notifyHere({ inUse: true })).toEqual({ show: null, waiting: [] });

  after.setNotifyHere({ on: true });
  expect(after.notifications().here).toBe(true);
  expect(said(after)).toBe("burst");
  later(HOUR);
  ask(after, "repair/shelf", 2);
  later(MINUTE);
  expect(said(after)).toBe("shelf");
});

test("a pending notifier confirmation survives a restart, hides the code in the database, and expires after a day", async () => {
  const dir = tempDir();
  const core = await workshop(dir);
  await core.tryNotifier(pager);
  const number = /\d{4}/.exec(sent(dir).at(-1)!.text)![0];
  expect(core.notifications().pending).toBe("workshop/pager");
  const stored = core.store.db.kv<Record<string, unknown>>("tryingNotifier");
  expect(stored).toBeDefined();
  expect("number" in stored!).toBe(false);
  expect(JSON.stringify(stored)).not.toContain(number);
  expect(() => core.confirmNotifier({ number: "0000" })).toThrow("not the number");

  await core.stop();
  const after = await restart(dir);
  expect(after.notifications().pending).toBe("workshop/pager");
  const added = after.confirmNotifier({ number });
  expect(added.notifies).toBe(true);
  expect(after.notifications().pending).toBeNull();

  await after.tryNotifier({ ...pager, params: { number: "2" } });
  const second = /\d{4}/.exec(sent(dir).at(-1)!.text)![0];
  expect(after.notifications().pending).toBe("workshop/pager");
  later(24 * 60 * MINUTE + MINUTE);
  expect(after.notifications().pending).toBeNull();
  expect(() => after.confirmNotifier({ number: second })).toThrow("No message waits");
});

test("immediate reminders ignore said.jsonl-only updates on synced content and ring on real edits", async () => {
  const dir = tempDir();
  const core = await workshop(dir);
  const path = "personal/agent-session/claude/laptop/s1";
  const index = "---\ntitle: Old session\n---\n\n### User\n\nEarlier question.\n";
  const origin = { extension: "agent-sessions", source: "claude", relation: "own" as const };
  core.store.put(path, { "index.md": index }, { kind: "synced", origin });
  later(HOUR);
  core.notify({ target: "agent-session", on: true, now: true, why: "watch folder" });
  core.notify({ target: `sowuu://${path}`, on: true, now: true, why: "watch session" });
  later(HOUR);

  // Adding said.jsonl (and dropping old revisions via GC) must not ring either rule.
  core.store.put(
    path,
    { "index.md": index, "said.jsonl": `${JSON.stringify({ text: "Earlier question." })}\n` },
    { kind: "synced", origin },
  );
  core.store.collectGarbage();
  later(MINUTE);
  expect(core.notifyHere({ inUse: true })).toEqual({ show: null, waiting: [] });

  // Continuing the session with new text rings the single-resource rule as before.
  core.store.put(
    path,
    {
      "index.md": `${index}\n### Assistant\n\nFollow-up.\n`,
      "said.jsonl": `${JSON.stringify({ text: "Earlier question." })}\n`,
    },
    { kind: "synced", origin },
  );
  later(MINUTE);
  expect(core.notifyHere({ inUse: true }).show?.title).toBe("Old session");
});

test("first sync on a joining device dates movedAt to written time so old items do not trigger immediate reminders", async () => {
  const dir = tempDir();
  const { laptop, server: home, join: connect } = await twoDevices(dir);
  await connect();
  await met(laptop, home);

  const oldTime = Date.now() - 60 * 24 * HOUR;
  laptop.write({ uri: "personal/kiln-alerts/ancient", files: { "index.md": "# Ancient alarm\n" } });
  laptop.store.db.run(
    "UPDATE revisions SET data = json_set(data, '$.time', ?) WHERE id = ?",
    oldTime,
    laptop.store.head("personal/kiln-alerts/ancient")!.id,
  );
  laptop.notify({ target: "kiln-alerts", on: true, now: true, why: "urgent alerts" });
  later(2 * MINUTE);
  laptop.write({ uri: "personal/kiln-alerts/fresh", files: { "index.md": "# Fresh alarm\n" } });
  await laptop.sync();

  // A new device joins and pulls both items in its first sync.
  const tablet = await startCore(dir, "tablet", { builtinDir: join(dir, "none") });
  await tablet.join({ invite: await laptop.invite() });
  await tablet.sync();

  expect(tablet.store.movedAt("personal/kiln-alerts/ancient", true)).toBe(oldTime);
  later(MINUTE);
  const shown = tablet.notifyHere({ inUse: true }).show;
  expect(shown?.title).toBe("Fresh alarm");
  expect(shown?.uris).toEqual(["sowuu://personal/kiln-alerts/fresh"]);
  await tablet.stop();
  await home.stop();
  await laptop.stop();
});

test("open overdue-typed items remind 4 hours before without waiting, and only seeing within the Overview window cancels them", async () => {
  const dir = tempDir();
  const loans = {
    name: "caretaker",
    owns: ["key-loan"],
    collector:
      'import { defineCollector } from "@sowuu/sdk"; export default defineCollector(() => {});',
    types: `
import { defineTypes } from "@sowuu/sdk";
export default defineTypes((ctx) => {
  ctx.type({
    id: "key-loan", title: "Key loan", plural: "Key loans",
    date: { field: "return_by", overdue: { returned: [false] } },
  });
});`,
  };
  const core = await startCore(dir, "laptop");
  await install(core, publish(dir, loans));
  await eventually(() => expect(core.extensions.get("caretaker")).toBeDefined());

  const save = (path: string, meta: Record<string, string | boolean>) => {
    core.store.put(`personal/${path}`, { "index.md": format(meta, "") });
    return `personal/${path}`;
  };

  // Built-in todo and custom key-loan both remind 4h before without entering open.waiting.
  save("todo/key", {
    title: "Bring back hall key",
    status: "open",
    due: at(Date.now() + 3.5 * HOUR),
  });
  save("key-loan/shed", {
    title: "Shed key",
    returned: false,
    return_by: at(Date.now() + 4 * HOUR),
  });
  save("key-loan/done", {
    title: "Already returned",
    returned: true,
    return_by: at(Date.now() + 4 * HOUR),
  });
  expect((await core.overview()).open.waiting).toBe(0);
  later(MINUTE);
  const first = core.notifyHere({ inUse: true });
  expect(first.show?.title).toBe("Bring back hall key");
  expect(first.show?.text).toContain("1 more");
  expect(first.show?.text).not.toContain("Already returned");

  // Muting or global pause suppresses reminders as for cards.
  later(2 * HOUR);
  core.notify({ target: "key-loan", on: false });
  save("key-loan/muted", {
    title: "Muted key",
    returned: false,
    return_by: at(Date.now() + 3 * HOUR),
  });
  later(MINUTE);
  expect(core.notifyHere({ inUse: true }).show).toBeNull();
  core.notify({ target: "key-loan", on: true });
  await core.pause();
  expect(core.notifyHere({ inUse: true }).show).toBeNull();
  await core.resume();
  expect(core.notifyHere({ inUse: true }).show?.title).toBe("Muted key");

  // Seeing a task days before its Overview window does NOT cancel its reminder;
  // seeing it once inside the today/tomorrow window DOES cancel it.
  const farEnd = new Date(2027, 1, 15, 18, 0).getTime();
  const earlyPath = save("todo/early-seen", {
    title: "Seen too early",
    status: "open",
    due: at(farEnd),
  });
  const windowPath = save("todo/window-seen", {
    title: "Seen in window",
    status: "open",
    due: at(farEnd),
  });
  const earlyRev = core.store.head(earlyPath)!.id;
  const windowRev = core.store.head(windowPath)!.id;

  // On Feb 10 (5 days ahead), opening the page must not cancel the Feb 15 reminder.
  core.seen({ revisions: [earlyRev] });

  // Advance to Feb 14 10:00 (inside the today/tomorrow window for Feb 15) and see window-seen.
  vi.setSystemTime(new Date(2027, 1, 14, 10, 0));
  core.seen({ revisions: [windowRev] });

  // Advance to Feb 15 14:00 (4 hours before 18:00): early-seen reminds, window-seen stays quiet.
  vi.setSystemTime(new Date(2027, 1, 15, 14, 0));
  const due = core.notifyHere({ inUse: true });
  expect(due.show?.title).toBe("Seen too early");
  expect(due.show?.text).not.toContain("1 more");
  expect(due.waiting).toEqual([earlyRev]);
});
