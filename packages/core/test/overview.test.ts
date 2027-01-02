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

async function pottery(dir = tempDir()): Promise<Core> {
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
    off: [{ id: "kiln", title: "kiln", count: 1, titles: ["Fire the vase?"] }],
  });
  await core.extensions.setEnabled("kiln", true);
  expect(await count()).toBe(1);
  expect((await core.overview()).off).toEqual([]);

  // What is settled, or too late to answer, waits for nobody.
  ask(core, "bowl", { pickup: "1996-05-10" });
  await core.act({ target: "personal/firing/vase", action: "accept" });
  await core.extensions.setEnabled("kiln", false);
  expect((await core.overview()).off).toEqual([]);

  // Overdue items of a type without overview cards are also reported when their extension is off.
  const books = await shelf();
  lend(books, "Dune", "1996-05-10");
  expect((await books.overview()).overdue.count).toBe(1);
  await books.extensions.setEnabled("shelf", false);
  expect(await books.overview()).toMatchObject({
    overdue: { count: 0 },
    off: [{ id: "shelf", title: "shelf", kind: "overdue", count: 1, titles: ["Dune"] }],
  });
  lend(books, "Dune", "1996-05-10", "true");
  expect((await books.overview()).off).toEqual([]);
});

const LOANS = {
  name: "shelf",
  owns: ["book-loan"],
  collector: shape.collector,
  types: `
import { defineTypes } from "@sowuu/sdk";
export default defineTypes((ctx) => {
  ctx.type({
    id: "book-loan", title: "Book loan", plural: "Book loans",
    date: { field: "return_by", overdue: { returned: [false] } },
  });
});`,
};
async function shelf(dir = tempDir()): Promise<Core> {
  const core = await startCore(dir, "laptop");
  await install(core, publish(dir, LOANS));
  await eventually(() => expect(core.extensions.get("shelf")).toBeDefined());
  return core;
}
const lend = (core: Core, id: string, return_by: string, returned = "false") =>
  put(core, `book-loan/${id}`, { title: id, return_by, returned });

test("what is due soon or overdue is listed apart, soonest first then overdue, and does not wait", async () => {
  const dir = tempDir();
  const core = await shelf(dir);
  await install(core, publish(dir, shape));
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2027, 2, 10, 12, 0) });
  onTestFinished(() => void vi.useRealTimers());
  const none = { count: 0, upcoming: 0, items: [], places: [] };
  expect(await core.overview()).toMatchObject({ overdue: none, next: null });

  lend(core, "older", "2027-03-04");
  lend(core, "newer", "2027-03-08");
  lend(core, "done", "2027-03-01", "true");
  lend(core, "soon", "2027-03-10T18:00");
  lend(core, "tomorrow", "2027-03-11");
  lend(core, "later", "2027-03-15");
  lend(core, "undated", "one day");
  // The author of this type did not say that being late matters, and this one is a card already.
  put(core, "glaze/blue", { date: "2027-03-01" });
  put(core, "firing/order/late", { title: "Teapot", due: "2027-03-05", paid: "false" });

  const view = await core.overview({ limit: 1 });
  expect(view.overdue).toMatchObject({
    count: 4,
    upcoming: 2,
    items: [{ title: "soon", place: "personal/book-loan", isOverdue: false }],
    places: [{ place: "personal/book-loan", count: 4 }],
  });
  expect(ids((await core.overview()).overdue)).toEqual(["soon", "tomorrow", "newer", "older"]);
  expect(view.open).toMatchObject({ count: 1, waiting: 1, items: [{ title: "Teapot" }] });
  expect(view.next).toBe(new Date(2027, 2, 10, 18, 0).getTime());
  vi.setSystemTime(new Date(2027, 2, 10, 18, 0, 1));
  expect(ids((await core.overview()).overdue)).toEqual(["tomorrow", "soon", "newer", "older"]);
  // The list that the page opens has them at its top, overdue then upcoming.
  expect(core.list({ prefix: "personal/book-loan", limit: 3 }).map(({ title }) => title)).toEqual([
    "soon",
    "newer",
    "older",
  ]);

  // Turning the extension off hides its items from the list, while noting overdue ones behind the off extension.
  await core.extensions.setEnabled("shelf", false);
  expect(await core.overview()).toMatchObject({
    overdue: none,
    off: [{ id: "shelf", kind: "overdue", count: 3, titles: ["soon", "newer", "older"] }],
  });
});

test("a device that joins while an extension is off says what waits there, and can turn it on", async () => {
  const dir = tempDir();
  const { laptop, server, join: connect } = await twoDevices(dir);
  await install(laptop, publish(dir, shape));
  ask(laptop, "vase", { title: "Fire the vase?" });
  await laptop.extensions.setEnabled("kiln", false);
  await connect();
  await met(laptop, server);
  await eventually(async () =>
    expect((await server.overview()).off).toMatchObject([{ id: "kiln", count: 1 }]),
  );
  await server.enableExtension({ id: "kiln", enabled: true });
  expect(await server.overview()).toMatchObject({ open: { count: 1 }, off: [] });
  await eventually(async () =>
    expect(await laptop.overview()).toMatchObject({ open: { count: 1 }, off: [] }),
  );
});

test("says of a change whether anything is left to do, as the type sees it", async () => {
  const core = await shelf();
  const { mark: since } = core.changes({ since: "now" });
  lend(core, "out", "2027-03-04");
  lend(core, "back", "2027-03-04", "true");
  put(core, "note/plain", { title: "plain" });
  const settled = (overview?: { shown: string[]; cards: string[] }) =>
    core.changes({ since, overview }).changes.filter((c) => c.settled);
  expect(settled({ shown: [], cards: [] }).map(({ title }) => title)).toEqual(["back"]);
  expect(settled()).toEqual([]);
});

test("names of an extension that is off are those of its last version here, and go with it", async () => {
  const dir = tempDir();
  const core = await pottery(dir);
  const nameOf = (id: string) => core.knownTypes().find((type) => type.id === id)?.title;
  await core.extensions.setEnabled("kiln", false);
  expect(nameOf("glaze")).toBe("Glaze");
  // A new version gave one type up and named another anew.
  await core.extensions.setEnabled("kiln", true);
  const types = TYPES.replace('title: "Glaze"', 'title: "Colour"').replace(
    'ctx.type({ id: "firing/log", title: "Log" });',
    "",
  );
  await install(core, publish(dir, { ...shape, types }));
  await eventually(() => expect(nameOf("glaze")).toBe("Colour"));
  await core.extensions.setEnabled("kiln", false);
  expect([nameOf("glaze"), nameOf("firing/log")]).toEqual(["Colour", undefined]);

  await core.extensions.remove("kiln");
  expect(nameOf("glaze")).toBeUndefined();
  expect(core.store.db.kv("extensionTypes")).not.toHaveProperty("kiln");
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
    overview: { stage: ["asked", "agreed", "firing"] },
    date: { field: "pickup" },
    inProgress: {
      when: { stage: ["firing"] },
      until: "firingUntil",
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
  const left = open.items.filter(({ left }) => left);
  return { waiting: open.waiting, left: ids({ items: left }), order: ids(open) };
};

test("what the person agreed to needs them no more, and stands last only while a source here carries it on", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  await install(core, publish(dir, DELIVERY));
  await eventually(() => expect(core.extensions.get("kiln")).toBeDefined());
  put(core, "firing/vase", { stage: "asked", place: "laptop", date: "2026-05-01" });
  put(core, "firing/bowl", { stage: "asked", date: "2026-05-02" });
  put(core, "firing/plate", {
    stage: "firing",
    firingUntil: "2999-05-01T12:00:00Z",
    date: "2026-04-30",
  });
  expect(await waitingIn(core)).toEqual({
    waiting: 2,
    left: [],
    order: ["vase", "bowl", "plate"],
  });
  put(core, "firing/vase", { stage: "agreed", place: "laptop", date: "2026-05-01" });
  const left = { waiting: 1, left: ["vase"], order: ["bowl", "vase", "plate"] };
  const carriedOn = { waiting: 1, left: [], order: ["bowl", "plate", "vase"] };
  expect(await waitingIn(core)).toEqual(left);

  // With other values it does something else than what the card offers.
  const other = await core.subscribe({ ...COURIER, params: { round: "weekly" } });
  expect(await waitingIn(core)).toEqual(left);
  await core.unsubscribe({ id: other.id });

  const { id } = await core.subscribe(COURIER);
  await core.runSubscription({ id });
  expect(await waitingIn(core)).toEqual(carriedOn);
  put(core, "firing/vase", { stage: "agreed", place: "studio", date: "2026-05-01" });
  expect(await waitingIn(core)).toEqual(left);
  put(core, "firing/vase", { stage: "agreed", place: "laptop", date: "2026-05-01" });
  expect(await waitingIn(core)).toEqual(carriedOn);

  core.updateSubscription({ id, enabled: false });
  expect(await waitingIn(core)).toEqual(left);
  core.updateSubscription({ id, enabled: true });
  expect(await waitingIn(core)).toEqual(carriedOn);

  await core.pause();
  expect(await waitingIn(core)).toEqual(left);
  await core.resume();
  expect(await waitingIn(core)).toEqual(carriedOn);

  const tyre = join(dir, "flat tyre");
  writeFileSync(tyre, "");
  // It tries again after one failure, and nobody has to hear of it.
  await expect(core.runSubscription({ id })).rejects.toThrow("flat tyre");
  expect(await waitingIn(core)).toEqual(carriedOn);
  await expect(core.runSubscription({ id })).rejects.toThrow("flat tyre");
  expect(await waitingIn(core)).toEqual(left);
  rmSync(tyre);
  await core.runSubscription({ id });
  expect(await waitingIn(core)).toEqual(carriedOn);
});

test("what nobody goes on from counts again after a day, or at its end", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  await install(core, publish(dir, DELIVERY));
  await eventually(() => expect(core.extensions.get("kiln")).toBeDefined());
  const answered = Date.parse("2027-03-10T12:00:00Z");
  vi.useFakeTimers({ toFake: ["Date"], now: answered });
  onTestFinished(() => void vi.useRealTimers());
  put(core, "firing/vase", { stage: "agreed", place: "laptop" });
  put(core, "firing/bowl", { stage: "agreed", place: "studio", pickup: "2027-03-10T18:00:00Z" });
  const look = async (time: string) => {
    vi.setSystemTime(new Date(time));
    const { open, ended, next } = await core.overview();
    expect(ended.count).toBe(0);
    return { waiting: open.waiting, order: ids(open), next: next && new Date(next).toISOString() };
  };
  expect(await look("2027-03-10T17:59:59Z")).toEqual({
    waiting: 0,
    order: ["bowl", "vase"],
    next: "2027-03-10T18:00:00.000Z",
  });
  expect(await look("2027-03-10T18:00:00Z")).toMatchObject({ waiting: 1, order: ["bowl", "vase"] });
  expect(await look("2027-03-11T11:59:59Z")).toMatchObject({
    waiting: 1,
    next: "2027-03-11T12:00:00.000Z",
  });
  expect(await look("2027-03-11T12:00:00Z")).toMatchObject({ waiting: 2, next: null });
  // No agent knows how to go on here, so only the extension can.
  const { open } = await core.overview();
  const left = { since: answered, isLate: true, by: "kiln", why: "off" };
  expect(open.items.map((item) => item.left)).toEqual([
    { ...left, device: "studio" },
    { ...left, device: null },
  ]);
  // Also if the source could, and did not.
  const { id } = await core.subscribe(COURIER);
  await core.runSubscription({ id });
  const vase = (await core.overview()).open.items[1];
  expect(vase?.left).toMatchObject({ isLate: true, why: null });
});

test("what another computer carries on is left once that computer has been away for a while", async () => {
  const dir = tempDir();
  const { laptop, server, join: connect } = await twoDevices(dir);
  await install(laptop, publish(dir, DELIVERY));
  await connect();
  await met(laptop, server);
  await laptop.subscribe(COURIER);
  put(laptop, "firing/vase", { stage: "agreed", place: "laptop" });
  await eventually(async () =>
    expect(await waitingIn(server)).toEqual({ waiting: 0, left: [], order: ["vase"] }),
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
  expect(await waitingIn(soon)).toEqual({ waiting: 0, left: [], order: ["vase"] });
  await soon.stop();

  const { again: later, lastSeen } = await reconnect(20);
  onTestFinished(() => later.stop());
  await eventually(async () =>
    expect(await waitingIn(later)).toEqual({ waiting: 0, left: ["vase"], order: ["vase"] }),
  );
  // Nothing that it brought in is old because of so short an absence.
  expect(later.listSubscriptions()).toMatchObject([
    { collectors: [{ id, away: lastSeen, stopped: null }] },
  ]);
  expect(later.status().unseen).toEqual([]);
});

test("a subscription instruction page stays out of Overview changes only while waiting for approval", async () => {
  const dir = tempDir();
  const extDir = join(dir, "watcher");
  files(extDir, {
    "package.json": {
      name: "watcher",
      version: "1.0.0",
      sowuu: {
        title: "Watcher",
        api: 1,
        collector: "collector.ts",
        owns: ["watch-out"],
      },
    },
    "collector.ts": `import { defineCollector, Unavailable } from "@sowuu/sdk";
export default defineCollector((ctx) => ctx.source({
  id: "watch",
  title: "Watch",
  interval: 3600,
  relation: "own",
  writes: "watch-out",
  params: {
    wish: { type: "resource", required: true },
    approved: { type: "text", hidden: true },
  },
  async changes({ params }) {
    const doc = await ctx.resources.read(params.wish as string);
    const words = doc ? doc.body.trim() : "";
    if (params.approved !== words) {
      throw new Unavailable("Needs approval", undefined, { approved: words });
    }
    return { items: [] };
  },
  fetch: async () => null,
}));`,
  });
  const core = await startCore(dir, "laptop", { builtinDir: join(dir, "none") });
  await install(core, extDir);
  const start = core.changes({ since: "now" }).mark;
  const uri = "sowuu://personal/note/rule";
  core.write({ uri, files: { "index.md": "# Night rule\n\nLock the gate at 22:00.\n" } });
  const sub = await core.subscribe({
    extension: "watcher",
    source: "watch",
    params: { wish: uri },
  });
  await core.runSubscription({ id: sub.id }).catch(() => {});

  // While waiting for approval, Overview changes omit the page, but plain changes still include it.
  const waiting = core.changes({ since: start, overview: { shown: [], cards: [] } });
  expect(waiting.changes.map((c) => c.uri)).not.toContain(uri);
  expect(core.changes({ since: start }).changes.map((c) => c.uri)).toContain(uri);

  // Once approved, the page is no longer hidden from Overview changes (never hidden by author).
  await core.updateSubscription({
    id: sub.id,
    params: { approved: "# Night rule\n\nLock the gate at 22:00." },
  });
  await core.runSubscription({ id: sub.id });
  const approved = core.changes({ since: start, overview: { shown: [], cards: [] } });
  expect(approved.changes.map((c) => c.uri)).toContain(uri);
});
