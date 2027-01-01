import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { createConfig } from "../src/config.ts";
import { Core } from "../src/core.ts";
import { eventually, files, startCore, tempDir } from "./helpers.ts";
import { install, met, publish, twoDevices } from "./mail.ts";

/** A pottery where people ask to have something fired. Sowuu knows nothing of it. */
const TYPES = `
import { defineTypes } from "@sowuu/sdk";
export default defineTypes((ctx) => {
  ctx.type({
    id: "firing", title: "Firing", date: { field: "pickup" },
    overview: [{ stage: ["asked", "firing", 2], paid: [true, null] }, { stage: ["review"], urgent: [true] }],
    inProgress: { when: { stage: ["firing"] }, until: "firingUntil" },
    create: { run: () => ({ title: "Firing", body: "" }) },
    actions: { accept: { title: "Accept", when: { stage: ["asked"] }, run: () => ({ set: { stage: "accepted" } }) } },
  });
  ctx.type({ id: "firing/order", title: "Order", date: { field: "due", overdue: { paid: [false] } }, overview: {} });
  ctx.type({ id: "firing/log", title: "Log" });
  ctx.type({ id: "glaze", title: "Glaze" });
});`;
const shape = {
  name: "kiln",
  owns: ["firing", "glaze"],
  types: TYPES,
  collector: `import { defineCollector } from "@sowuu/sdk"; export default defineCollector(() => {});`,
};

async function pottery(): Promise<Core> {
  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  await install(core, publish(dir, shape));
  await eventually(() => expect(core.extensions.get("kiln")).toBeDefined());
  return core;
}

function put(core: Core, path: string, fields: Record<string, string>, text = "") {
  const lines = Object.entries(fields).map(([name, value]) => `${name}: ${value}`);
  const index = `---\n${lines.join("\n")}\n---\n${text}\n`;
  core.write({ uri: `personal/${path}`, files: { "index.md": index } });
}
const ask = (core: Core, id: string, fields: Record<string, string> = {}) =>
  put(core, `firing/${id}`, { stage: "asked", ...fields });
const ids = ({ items }: { items: { uri: string }[] }) =>
  items.map(({ uri }) => uri.split("/").at(-1));

test("a type says which of its resources belong on the Overview", async () => {
  const core = await pottery();
  expect(await core.overview()).toMatchObject({ open: { count: 0, items: [] }, starting: false });
  put(core, "firing/vase", { stage: "asked", date: "2026-05-02" }, "Two vases, 40 cm high.");
  put(core, "firing/bowl", { stage: "2", paid: "true", date: "2026-05-01" });
  put(core, "firing/plate", { stage: "accepted" });
  put(core, "firing/cup", { stage: "asked", paid: "false" });
  put(core, "firing/text", { stage: '"2"' });
  // Nobody wrote that this one waits.
  put(core, "firing/byhand", { title: "Tiles", date: "2026-05-03" });
  // These types did not ask for it.
  put(core, "firing/log/may", { stage: "asked" });
  put(core, "glaze/blue", { stage: "asked" });
  put(core, "note/other", { stage: "asked" });

  const { open, ended } = await core.overview();
  expect(ids(open)).toEqual(["bowl", "vase"]);
  expect(open.items[1]).toMatchObject({ type: "firing", date: null, meta: { stage: "asked" } });
  expect(open.items[1]!.body).toContain("Two vases");
  expect(ended.count).toBe(0);
  const some = await core.overview({ limit: 1 });
  expect([some.open.count, ids(some.open)]).toEqual([2, ["bowl"]]);

  await core.act({ target: "personal/firing/vase", action: "accept" });
  expect(ids((await core.overview()).open)).toEqual(["bowl"]);
});

test("an id that is also the name of a nested type still uses the actions of its own type", async () => {
  const core = await pottery();
  put(core, "firing/log", { stage: "asked" });
  const { open } = await core.overview();
  expect(ids(open)).toEqual(["log"]);
  await core.act({ target: "personal/firing/log", action: "accept" });
  expect((await core.overview()).open.count).toBe(0);
});

test("an action does not apply to a version that the person has not seen", async () => {
  const core = await pottery();
  const target = "personal/firing/vase";
  put(core, "firing/vase", { stage: "asked" }, "It costs 20 €.");
  const shown = (await core.overview()).open.items[0]!.revision;
  put(core, "firing/vase", { stage: "asked" }, "It costs 200 €.");
  const accept = (version?: string) =>
    core.act({ target, action: "accept", ...(version && { seen: version }) });
  await expect(accept(shown)).rejects.toThrow("The latest version is not what you saw");
  expect(core.read({ uri: target })!.meta.stage).toBe("asked");
  await accept((await core.overview()).open.items[0]!.revision);
  expect(core.read({ uri: target })!.meta.stage).toBe("accepted");
  // A script or an older program says nothing about what it saw.
  put(core, "firing/bowl", { stage: "asked" });
  await core.act({ target: "personal/firing/bowl", action: "accept" });
});

test("what ends first is first, then the oldest, and what has ended is apart", async () => {
  const core = await pottery();
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-03-10T12:00") });
  onTestFinished(() => void vi.useRealTimers());
  ask(core, "old", { date: "2026-01-01" });
  ask(core, "new", { date: "2026-02-01" });
  ask(core, "vague", { date: "2026-03-01", pickup: "soon" });
  ask(core, "today", { date: "2027-03-09", pickup: "2027-03-10" });
  ask(core, "evening", { date: "2027-03-09", pickup: "2027-03-10T18:00" });
  ask(core, "week", { date: "2025-01-01", pickup: "2027-03-17" });
  ask(core, "noon", { pickup: "2027-03-10T11:59" });
  ask(core, "yesterday", { pickup: "2027-03-09" });

  const { open, ended } = await core.overview();
  expect(ids(open)).toEqual(["evening", "today", "week", "old", "new", "vague"]);
  expect(open.items.map(({ date }) => date?.end ?? null)).toEqual([
    new Date("2027-03-10T18:00").getTime(),
    new Date("2027-03-11T00:00").getTime(),
    new Date("2027-03-18T00:00").getTime(),
    null,
    null,
    null,
  ]);
  expect(ids(ended)).toEqual(["noon", "yesterday"]);
  vi.setSystemTime(new Date("2027-03-10T18:01"));
  expect(ids((await core.overview()).ended)).toEqual(["evening", "noon", "yesterday"]);
});

test("only the date of the type counts, and some dates pass without ending the wait", async () => {
  const core = await pottery();
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-03-10T16:00:00Z") });
  onTestFinished(() => void vi.useRealTimers());
  put(core, "firing/order/old", { date: "1990-01-01", until: "1991-01-01", pickup: "1992-01-01" });
  ask(core, "wrong", { date: "2026-01-01", pickup: "2027-02-30" });
  ask(core, "soon", { pickup: "2027-03-10T12:01-04:00" });
  ask(core, "missed", { pickup: "2027-03-11T00:00+09:00" });
  put(core, "firing/order/over", { due: "2027-03-11T00:00+09:00", paid: "false" });
  // Its type says that the date of a paid order does not count, and still wants it here.
  put(core, "firing/order/paid", { date: "2026-06-01", due: "2027-03-01", paid: "true" });
  const { open, ended, next } = await core.overview();
  expect(ids(open)).toEqual(["over", "soon", "old", "wrong", "paid"]);
  expect(open.items[0]?.date).toMatchObject({ isOverdue: true, hasTime: true });
  expect(ids(ended)).toEqual(["missed"]);
  expect(next).toBe(Date.parse("2027-03-10T16:01Z"));
});

test("a request with two versions waits for comparison before it asks for an answer", async () => {
  const core = await pottery();
  ask(core, "cup", { title: "Fire at six?" });
  ask(core, "other", { title: "Fire at nine?" });
  const path = "personal/firing/cup";
  core.store.integrate({
    ...core.store.head("personal/firing/other")!,
    device: "shed",
    path,
    id: "otherside",
  });
  expect(core.status().conflicts.map(({ uri, files }) => ({ uri, files }))).toEqual([
    { uri: `sowuu://${path}`, files: ["index.md"] },
  ]);
  expect(ids((await core.overview()).open)).toEqual(["other"]);

  // A conflict inside a multi-file folder names the conflicted file, not only the folder.
  core.write({
    uri: "sowuu://personal/archive/choir",
    files: { "index.md": "# Choir\n", "piano.md": "Tuesday\n" },
  });
  const choir = core.store.head("personal/archive/choir")!;
  const otherPiano = core.store.blobs.putFile("piano.md", Buffer.from("Wednesday\n"));
  core.store.integrate({
    ...choir,
    id: "otherpiano",
    device: "shed",
    files: choir.files.map((f) => (f.path === "piano.md" ? otherPiano : f)),
  });
  expect(core.status().conflicts).toContainEqual(
    expect.objectContaining({ uri: "sowuu://personal/archive/choir", files: ["piano.md"] }),
  );
});

test("names all that waits, also what the page does not show yet", async () => {
  const core = await pottery();
  for (let n = 0; n < 5; n++) ask(core, `cup${n}`, {});
  const { open } = await core.overview({ limit: 2 });
  expect([open.items.length, open.revisions.length]).toEqual([2, 5]);
});

test("what waits is gone while its extension is off, and there again after that", async () => {
  const core = await pottery();
  ask(core, "vase", { title: "Fire the vase?", date: "1996-05-10" });
  const count = async () => (await core.overview()).open.count;
  expect(await count()).toBe(1);
  await core.extensions.setEnabled("kiln", false);
  expect(await core.overview()).toMatchObject({
    open: { count: 0 },
    disabled: [
      { extension: "kiln", title: "kiln", open: 1, overdue: 0, sample: ["Fire the vase?"] },
    ],
  });
  await core.extensions.setEnabled("kiln", true);
  expect(await count()).toBe(1);
  expect((await core.overview()).disabled).toEqual([]);

  // Once settled, turning the extension off leaves no disabled notice.
  await core.act({ target: "personal/firing/vase", action: "accept" });
  await core.extensions.setEnabled("kiln", false);
  expect((await core.overview()).disabled).toEqual([]);
  await core.extensions.setEnabled("kiln", true);
});

test("types with date.overdue surface late items on Overview and mark settled items in changes", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-03-10T12:00:00Z") });
  onTestFinished(() => void vi.useRealTimers());
  await install(core, publish(dir, shape));
  await install(
    core,
    publish(dir, {
      name: "shelf",
      owns: ["book-loan"],
      collector: shape.collector,
      types: `
import { defineTypes } from "@sowuu/sdk";
export default defineTypes((ctx) => {
  ctx.type({
    id: "book-loan",
    title: "Book loan",
    plural: "Book loans",
    date: { field: "return_by", overdue: { returned: [false] } },
    create: { run: () => ({ title: "Loan", body: "" }) },
  });
});`,
    }),
  );
  await eventually(() => {
    expect(core.extensions.get("kiln")).toBeDefined();
    expect(core.extensions.get("shelf")).toBeDefined();
  });

  const { mark: since } = core.changes({ since: "now" });
  // Nothing overdue yet.
  expect((await core.overview()).overdue).toEqual({ count: 0, items: [] });

  put(core, "book-loan/older", { title: "Atlas", return_by: "2027-03-04", returned: "false" });
  put(core, "book-loan/newer", { title: "Scores", return_by: "2027-03-08", returned: "false" });
  put(core, "book-loan/done", { title: "Manual", return_by: "2027-03-01", returned: "true" });
  put(core, "book-loan/soon", {
    title: "Guide",
    return_by: "2027-03-10T18:00:00Z",
    returned: "false",
  });
  // Already has overview: {}, so it stays in open and is not duplicated in overdue.
  put(core, "firing/order/late", { title: "Teapot", due: "2027-03-05", paid: "false" });
  put(core, "note/plain", { title: "Bench log" }, "Checked kiln bricks.");
  put(core, "firing/closed", { title: "Bowl firing", stage: "accepted" });

  const view = await core.overview();
  expect(view.overdue.count).toBe(2);
  expect(ids(view.overdue)).toEqual(["older", "newer"]);
  expect(ids(view.open)).toEqual(["late"]);
  // Upcoming loan deadline schedules the next Overview refresh.
  expect(view.next).toBe(Date.parse("2027-03-10T18:00:00Z"));

  const diff = core.changes({ since, overview: { shown: [], cards: [] } });
  const settledBy = Object.fromEntries(diff.changes.map((c) => [c.title, Boolean(c.settled)]));
  expect(settledBy).toMatchObject({
    "Bowl firing": true,
    Manual: true,
    Atlas: false,
    "Bench log": false,
  });

  // Turning off the custom extension still reports its overdue items and keeps its remembered type names.
  await core.extensions.setEnabled("shelf", false);
  expect((await core.overview()).disabled).toEqual([
    { extension: "shelf", title: "shelf", open: 0, overdue: 2, sample: ["Atlas", "Scores"] },
  ]);
  expect(core.knownTypes().find((t) => t.id === "book-loan")).toMatchObject({
    title: "Book loan",
    plural: "Book loans",
  });
  await core.extensions.remove("shelf");
  expect(core.knownTypes().find((t) => t.id === "book-loan")).toMatchObject({
    title: "Book loan",
    plural: "Book loans",
  });
});

test("the first scan cannot report an all clear before it reaches the last folder", async () => {
  const dir = tempDir();
  const root = join(dir, "context");
  createConfig(dir, { root, name: "laptop" });
  files(join(dir, "builtin/kiln"), {
    "package.json": {
      name: "kiln",
      version: "1.0.0",
      sowuu: { title: "Kiln", api: 1, types: "types.ts", owns: shape.owns },
    },
    "types.ts": TYPES,
  });
  const core = new Core(dir, { builtinDir: join(dir, "builtin") });
  files(root, { "personal/firing/vase/index.md": "---\nstage: asked\n---\nFire the vase?" });
  const gate = Promise.withResolvers<void>();
  const scan = core.store.scan.bind(core.store);
  vi.spyOn(core.store, "scan").mockImplementationOnce(async (options) => {
    await gate.promise;
    await scan(options);
  });
  const starting = core.start();
  onTestFinished(async () => {
    gate.resolve();
    await starting;
    await core.stop();
  });
  await core.extensions.started();
  expect(await core.overview()).toMatchObject({ starting: true, open: { count: 0 } });
  const changed = vi.fn();
  core.events.on("status", changed);
  gate.resolve();
  await starting;
  expect(changed).toHaveBeenCalled();
  expect(await core.overview()).toMatchObject({ starting: false, open: { count: 1 } });
});

test("an extension that does not start is named, because what it would show is missing", async () => {
  const dir = tempDir();
  const sowuu = { title: "Kiln", api: 1, types: "types.ts", owns: ["firing"] };
  files(join(dir, "builtin/kiln"), {
    "package.json": { name: "kiln", version: "1.0.0", sowuu },
    "types.ts": `throw new Error("no clay");`,
  });
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => log.mockRestore());
  const core = await startCore(dir, "laptop", { builtinDir: join(dir, "builtin") });
  const { starting } = await core.overview({ complete: true });
  expect(starting).toBe(false);
  expect(core.status().needs).toEqual([
    {
      subject: "extension",
      id: "kiln",
      title: "Kiln",
      device: null,
      kind: "failed",
      message: expect.stringContaining("no clay"),
    },
  ]);
});

test("in-progress items stay on the Overview without counting as waiting until they stall", async () => {
  const core = await pottery();
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-03-10T12:00:00Z") });
  onTestFinished(() => void vi.useRealTimers());
  put(core, "firing/kiln1", {
    stage: "firing",
    firingUntil: "2027-03-10T12:30:00Z",
    pickup: "2027-03-10T12:15:00Z",
  });
  const during = await core.overview();
  expect(during.open.count).toBe(1);
  expect(during.open.waiting).toBe(0);
  expect(ids(during.open)).toEqual(["kiln1"]);
  expect(during.open.items[0]?.inProgress).toBe(true);
  expect(during.next).toBe(Date.parse("2027-03-10T12:30:00Z"));

  // Waiting items appear ahead of in-progress ones.
  ask(core, "next", { date: "2027-03-10" });
  const mixed = await core.overview();
  expect(mixed.open.count).toBe(2);
  expect(mixed.open.waiting).toBe(1);
  expect(ids(mixed.open)).toEqual(["next", "kiln1"]);

  // Passing the original deadline while running does not mark it missed.
  vi.setSystemTime(new Date("2027-03-10T12:20:00Z"));
  const stillRunning = await core.overview();
  expect(stillRunning.open.waiting).toBe(1);
  expect(stillRunning.ended.count).toBe(0);

  // Once firingUntil passes, it stalls and waits again (or moves to ended if pickup passed).
  put(core, "firing/kiln1", { stage: "firing", firingUntil: "2027-03-10T12:30:00Z" });
  vi.setSystemTime(new Date("2027-03-10T12:31:00Z"));
  const stalled = await core.overview();
  expect(stalled.open.waiting).toBe(2);
  expect(stalled.open.items.every((item) => !item.inProgress)).toBe(true);

  // Missing timestamp counts as waiting, never hidden.
  put(core, "firing/kiln1", { stage: "firing" });
  expect((await core.overview()).open.waiting).toBe(2);
});

test("an array overview condition matches any clause without duplicates", async () => {
  const core = await pottery();
  put(core, "firing/normal", { stage: "review", date: "2026-05-01" });
  put(core, "firing/rush", { stage: "review", urgent: "true", date: "2026-05-01" });
  put(core, "firing/both", { stage: "asked", urgent: "true", date: "2026-05-02" });
  const { open } = await core.overview();
  expect(ids(open)).toEqual(["rush", "both"]);
  expect(open.count).toBe(2);
});

/** A courier fetches what somebody agreed to, if the computer at that place lets them. */
const DELIVERY = {
  ...shape,
  types: `
import { defineTypes } from "@sowuu/sdk";
export default defineTypes((ctx) => {
  ctx.type({
    id: "firing", title: "Firing",
    overview: { stage: ["asked", "agreed"] },
    inProgress: {
      when: { stage: ["firing"] },
      source: { id: "courier", when: { stage: ["agreed"] }, device: "place" },
    },
  });
  ctx.type({ id: "glaze", title: "Glaze" });
});`,
  collector: `
import { existsSync } from "node:fs";
import { join } from "node:path";
import { defineCollector } from "@sowuu/sdk";
export default defineCollector((ctx) => ctx.source({
  id: "courier", title: "Courier", interval: 300, relation: "own", writes: "firing",
  params: { round: { type: "string", default: "daily" } },
  async changes() {
    if (existsSync(join(DIR, "flat tyre"))) throw new Error("The courier has a flat tyre");
    return { items: [] };
  },
  fetch: async () => null,
}));`,
};
const COURIER = { extension: "kiln", source: "courier" };
const waitingIn = async (core: Core) => {
  const { open } = await core.overview();
  return { waiting: open.waiting, order: ids(open) };
};

test("what a source here carries on does not wait, and waits again when that source does not run", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  await install(core, publish(dir, DELIVERY));
  await eventually(() => expect(core.extensions.get("kiln")).toBeDefined());
  put(core, "firing/vase", { stage: "agreed", place: "laptop", date: "2026-05-01" });
  put(core, "firing/bowl", { stage: "asked", date: "2026-05-02" });
  const everything = { waiting: 2, order: ["vase", "bowl"] };
  const carriedOn = { waiting: 1, order: ["bowl", "vase"] };
  expect(await waitingIn(core)).toEqual(everything);

  // With other values it does something else than what the card offers.
  const other = await core.subscribe({ ...COURIER, params: { round: "weekly" } });
  expect(await waitingIn(core)).toEqual(everything);
  await core.unsubscribe({ id: other.id });

  const { id } = await core.subscribe(COURIER);
  await core.runSubscription({ id });
  expect(await waitingIn(core)).toEqual(carriedOn);
  put(core, "firing/vase", { stage: "agreed", place: "studio", date: "2026-05-01" });
  expect(await waitingIn(core)).toEqual(everything);
  put(core, "firing/vase", { stage: "agreed", place: "laptop", date: "2026-05-01" });
  expect(await waitingIn(core)).toEqual(carriedOn);

  core.updateSubscription({ id, enabled: false });
  expect(await waitingIn(core)).toEqual(everything);
  core.updateSubscription({ id, enabled: true });
  expect(await waitingIn(core)).toEqual(carriedOn);

  await core.pause();
  expect(await waitingIn(core)).toEqual(everything);
  await core.resume();
  expect(await waitingIn(core)).toEqual(carriedOn);

  const tyre = join(dir, "flat tyre");
  writeFileSync(tyre, "");
  await expect(core.runSubscription({ id })).rejects.toThrow("flat tyre");
  expect(await waitingIn(core)).toEqual(everything);
  rmSync(tyre);
  await core.runSubscription({ id });
  expect(await waitingIn(core)).toEqual(carriedOn);
});

test("what another computer carries on waits once that computer has been away for a while", async () => {
  const dir = tempDir();
  const { laptop, server, join: connect } = await twoDevices(dir);
  await install(laptop, publish(dir, DELIVERY));
  await connect();
  await met(laptop, server);
  await laptop.subscribe(COURIER);
  put(laptop, "firing/vase", { stage: "agreed", place: "laptop" });
  await eventually(async () =>
    expect(await waitingIn(server)).toEqual({ waiting: 0, order: ["vase"] }),
  );

  const { id } = laptop.store.device;
  await laptop.stop();
  const db = new DatabaseSync(join(dir, "sync", "server.db"));
  onTestFinished(() => db.close());
  /** It hears of contacts when it connects, and then every few minutes. */
  const reconnect = async (minutes: number) => {
    const lastSeen = Date.now() - minutes * 60_000;
    db.prepare("UPDATE devices SET last_seen = ? WHERE id = ?").run(lastSeen, id);
    const again = new Core(server.home);
    await again.start();
    await again.extensions.started();
    await again.sync();
    return { again, lastSeen };
  };
  await server.stop();
  const { again: soon } = await reconnect(6);
  await soon.devices();
  expect(await waitingIn(soon)).toEqual({ waiting: 0, order: ["vase"] });
  await soon.stop();

  const { again: later, lastSeen } = await reconnect(20);
  onTestFinished(() => later.stop());
  await eventually(async () =>
    expect(await waitingIn(later)).toEqual({ waiting: 1, order: ["vase"] }),
  );
  // Nothing that it brought in is old because of so short an absence.
  expect(later.listSubscriptions()).toMatchObject([
    { collectors: [{ id, away: lastSeen, stopped: null }] },
  ]);
  expect(later.status().unseen).toEqual([]);
});
