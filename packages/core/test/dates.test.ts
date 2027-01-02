import * as fs from "node:fs";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vite-plus/test";
import { localIso } from "@sowuu/sdk";
import { createConfig } from "../src/config.ts";
import { Core } from "../src/core.ts";
import { dateAt, dateOfType, localDay, localTime } from "../src/dates.ts";
import { eventually, read, startCore, tempDir } from "./helpers.ts";
import { install, publish } from "./mail.ts";

const TYPES = `
import { defineTypes } from "@sowuu/sdk";
export default defineTypes((ctx) => {
  ctx.type({ id: "bill", title: "Bill", filters: ["date", "paid"], date: { field: "截止", overdue: { paid: [false] } } });
  ctx.type({ id: "concert", title: "Concert", date: { field: "start" } });
  ctx.type({ id: "request", title: "Request", date: { field: "until" }, overview: [{ status: ["open"] }, { status: ["answered"], hasNext: [true] }] });
});`;
const collector = `import { defineCollector } from "@sowuu/sdk"; export default defineCollector(() => {});`;
const plans = { name: "plans", owns: ["bill", "concert", "request"], collector, types: TYPES };

const day = (offset: number) => localDay(new Date().setHours(12 + 24 * offset));

/** Each one is changed after those before it. */
function put(core: Core, type: string, resources: Record<string, string>): void {
  let at = 0;
  for (const [title, meta] of Object.entries(resources)) {
    const id = title.toLowerCase().replaceAll(" ", "-");
    core.store.put(`personal/${type}/${id}`, {
      "index.md": `---\ntitle: ${title}\ndate: 2026-01-01T00:00:${String(at++).padStart(2, "0")}Z\n${meta}\n---\n`,
    });
  }
  core.store.flush();
}
const titles = (core: Core, prefix: string, limit?: number) =>
  core.list({ prefix, limit }).map((r) => r.title);
const listFile = (core: Core, type: string) =>
  read(core.store, `personal/${type}/LIST.md`)!
    .split("\n")
    .flatMap((line) => /^- \[(.+?)\]\(.+?\) (.+)$/.exec(line)?.slice(1).join(" | ") ?? []);

test("what comes next is first, and what has passed is overdue or over, as its type says", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  await install(core, publish(dir, plans));
  await eventually(() => expect(core.dates().some(({ id }) => id === "bill")).toBe(true));

  put(core, "bill", {
    Gas: `截止: ${day(5)}\npaid: false`,
    Power: `截止: ${day(-5)}\npaid: false`,
    Water: `截止: ${day(-2)}\npaid: false`,
    Paid: `截止: ${day(1)}\npaid: true`,
    Rent: `截止: ${day(1)} 14:00\npaid: false`,
    Roof: "截止: next Friday\npaid: false",
    Phone: "paid: false",
  });
  const bills = ["Water", "Power", "Rent", "Gas", "Phone", "Roof", "Paid"];
  expect(titles(core, "bill")).toEqual(bills);
  expect(titles(core, "personal/bill", 2)).toEqual(bills.slice(0, 2));
  // The file stays the same when a day passes, so it does not say what is overdue.
  expect(listFile(core, "bill")).toEqual([
    `Water | 截止: ${day(-2)}`,
    `Power | 截止: ${day(-5)}`,
    `Rent | 截止: ${day(1)} 14:00`,
    `Gas | 截止: ${day(5)}`,
    `Phone | ${localDay(Date.parse("2026-01-01T00:00:06Z"))}`,
    "Roof | 截止: next Friday",
    `Paid | ${localDay(Date.parse("2026-01-01T00:00:03Z"))}`,
  ]);

  // Somebody who goes to concerts for years still sees the next one first.
  put(core, "concert", {
    Later: `start: ${day(40)}`,
    Next: `start: ${day(3)}T20:00`,
    "Long ago": `start: ${day(-400)}`,
    "Last week": `start: ${day(-7)}`,
    Tonight: `start: ${day(0)}`,
    Unplanned: "place: Hall",
  });
  const concerts = ["Tonight", "Next", "Later", "Unplanned", "Last week", "Long ago"];
  expect(titles(core, "concert")).toEqual(concerts);
  expect(titles(core, "concert", 1)).toEqual(["Tonight"]);

  // A type that names no date, and a list of several types, stay with the last change.
  put(core, "note", { First: `due: ${day(1)}`, Second: `due: ${day(-9)}` });
  expect(titles(core, "note")).toEqual(["Second", "First"]);
  expect(listFile(core, "note")[0]).toBe(
    `Second | ${localDay(Date.parse("2026-01-01T00:00:01Z"))}`,
  );
  expect(titles(core, "personal", 3)).not.toContain("Water");
});

test("a list keeps its order while the extension of its type cannot start", async () => {
  const dir = tempDir();
  const home = join(dir, "laptop");
  createConfig(home, { root: join(dir, "context"), name: "laptop" });
  const first = new Core(home);
  await first.start();
  put(first, "concert", { Next: `start: ${day(3)}`, Later: `start: ${day(9)}` });
  expect(listFile(first, "concert")[0]).toContain("Later");
  // What was there before the extension gets its order too.
  await install(first, publish(dir, plans));
  await eventually(() => expect(first.dates().some(({ id }) => id === "concert")).toBe(true));
  await eventually(() => expect(listFile(first, "concert")[0]).toContain("Next"));
  const before = listFile(first, "concert");
  await first.stop();

  fs.rmSync(join(dir, "repos"), { recursive: true });
  fs.rmSync(join(home, "extensions"), { recursive: true });
  const second = new Core(home);
  onTestFinished(() => second.stop());
  await second.start();
  expect(second.actions.types().some(({ id }) => id === "concert")).toBe(false);
  expect(titles(second, "concert")).toEqual(["Next", "Later"]);
  fs.appendFileSync(join(second.store.root, "personal/concert/later/index.md"), "More\n");
  await second.scan();
  second.store.flush();
  expect(listFile(second, "concert")).toEqual(before);

  // Without the extension, nobody says any more which date matters.
  await second.removeExtension({ id: "plans" });
  await eventually(() =>
    expect(listFile(second, "concert")[0]).toBe(
      `Later | ${localDay(Date.parse("2026-01-01T00:00:01Z"))}`,
    ),
  );
});

test("a period filters by the date that a type names, not when the resource was opened or saved", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  await install(core, publish(dir, plans));
  await eventually(() => expect(core.dates().some(({ id }) => id === "bill")).toBe(true));

  // All resources share meta.date in 2026-01-01, while their declared dates are in 2027.
  put(core, "bill", {
    June: "截止: 2027-06-15\npaid: false",
    July: "截止: 2027-07-02 14:00\npaid: false",
    Paid: "截止: 2027-06-20\npaid: true",
    Undated: "paid: false",
    Rough: "截止: next Friday\npaid: false",
  });
  const june = { prefix: "bill", from: "2027-06-01", to: "2027-06-30" };
  expect(core.list(june).map((r) => r.title)).toEqual(["June", "Paid"]);
  expect(core.countOf(june)).toBe(2);
  expect(core.addresses(june)).toEqual([
    "sowuu://personal/bill/june",
    "sowuu://personal/bill/paid",
  ]);
  expect(core.search({ ...june, query: "June" }).map((r) => r.title)).toEqual(["June"]);
  // All that was written about a link follows the same date as the list and the search for words.
  const link = "https://harbour.example/berth";
  const files = (text: string) => ({
    "index.md": `---\npaid: false\n${text}\n---\n# Berth\n\n${link}\n`,
  });
  core.write({ uri: "sowuu://personal/bill/berth", files: files("截止: 2027-06-10") });
  core.write({ uri: "sowuu://personal/bill/mooring", files: files("note: none") });
  const about = (filter: object) =>
    core.about({ things: [{ link }], prefix: "bill", ...filter }).others.map(({ uri }) => uri);
  expect(about(june)).toEqual(["sowuu://personal/bill/berth"]);
  expect(about({})).toHaveLength(2);
  for (const id of ["berth", "mooring"]) core.remove({ uri: `sowuu://personal/bill/${id}` });
  expect(core.filters(june).fields).toEqual([
    {
      field: "paid",
      values: [
        { value: "false", count: 1, latest: expect.any(Number) },
        { value: "true", count: 1, latest: expect.any(Number) },
      ],
    },
  ]);
  // Filtering by when they were opened (2026-01-01) does not match bills due in 2027.
  expect(core.list({ prefix: "bill", from: "2026-01-01", to: "2026-01-01" })).toEqual([]);
  expect(core.list({ prefix: "bill", from: "2027-07-01" }).map((r) => r.title)).toEqual(["July"]);
  expect(core.list({ prefix: "bill", to: "2027-06-15" }).map((r) => r.title)).toEqual(["June"]);

  // A concert with an ISO timestamp with a zone also matches its local day.
  put(core, "concert", {
    Hall: "start: 2027-08-10T12:00:00Z",
    Later: "start: 2027-09-01",
  });
  expect(
    core.list({ prefix: "concert", from: "2027-08-01", to: "2027-08-31" }).map((r) => r.title),
  ).toEqual(["Hall"]);

  // A list of several types stays with the content/save time (2026-01-01).
  expect(
    core.list({ prefix: "personal", from: "2026-01-01", to: "2026-01-01" }).map((r) => r.title),
  ).toContain("June");
});

test("the most specific type says which date matters", () => {
  const types = [
    { extension: "chat", id: "chat", date: { field: "sent" } },
    { extension: "chat", id: "chat/draft" },
    { extension: "mail", id: "draft", date: { field: "due" } },
  ];
  expect(dateOfType(types, "chat/room")?.field).toBe("sent");
  expect(dateOfType(types, "chat/draft")).toBeUndefined();
  expect(dateOfType(types, "chats")).toBeUndefined();
  expect(dateAt(types, "personal/chat/room")?.field).toBe("sent");
  expect(dateAt(types, "chat/draft")).toBeUndefined();
  expect(dateAt(types, "personal")).toBeUndefined();
});

test("localIso writes local time with offset across DST, and old Z pages sort beside new ones", async () => {
  const prev = process.env.TZ;
  try {
    process.env.TZ = "Asia/Shanghai";
    expect(localIso(Date.UTC(2027, 0, 1, 19, 48, 12, 345))).toBe("2027-01-02T03:48:12.345+08:00");
    expect(Date.parse(localIso(Date.UTC(2027, 0, 1, 19, 48, 12, 345)))).toBe(
      Date.UTC(2027, 0, 1, 19, 48, 12, 345),
    );
    expect(localTime(Date.UTC(2027, 0, 1, 19, 48, 12))).toBe("2027-01-02 03:48");

    process.env.TZ = "America/New_York";
    expect(localIso(Date.UTC(2027, 0, 2, 1, 15, 0))).toBe("2027-01-01T20:15:00.000-05:00");
    expect(localIso(Date.UTC(2027, 6, 2, 1, 15, 0))).toBe("2027-07-01T21:15:00.000-04:00");

    process.env.TZ = "Europe/Berlin";
    expect(localIso(Date.UTC(2027, 2, 28, 0, 30, 0))).toBe("2027-03-28T01:30:00.000+01:00");
    expect(localIso(Date.UTC(2027, 2, 28, 1, 30, 0))).toBe("2027-03-28T03:30:00.000+02:00");
  } finally {
    if (prev === undefined) delete process.env.TZ;
    else process.env.TZ = prev;
  }

  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  await install(core, publish(dir, plans));
  await eventually(() => expect(core.dates().some(({ id }) => id === "concert")).toBe(true));
  // 03:45+08:00 is 19:45Z (earlier than 20:00Z, later than 19:30Z).
  put(core, "concert", {
    First: "start: 2029-01-01T19:30:00Z",
    Middle: "start: 2029-01-02T03:45:00+08:00",
    Last: "start: 2029-01-01T20:00:00Z",
  });
  expect(titles(core, "concert")).toEqual(["First", "Middle", "Last"]);
});

test("for a dated type with overview, open items come before settled ones even when settled dates are sooner", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  await install(core, publish(dir, plans));
  await eventually(() => expect(core.dates().some(({ id }) => id === "request")).toBe(true));

  put(core, "request", {
    "Settled earlier": `until: ${day(0)}\nstatus: done`,
    "Open missed": `until: ${day(-1)}\nstatus: open`,
    "Open later": `until: ${day(5)}\nstatus: open`,
    "Open undated": "status: open",
    "Settled later": `until: ${day(2)}\nstatus: withdrawn`,
    "Answered with next": `until: ${day(3)}\nstatus: answered\nhasNext: true`,
  });

  // Open items come first (soonest ahead, then undated, then open past), followed by settled items newest-first by date.
  expect(titles(core, "request")).toEqual([
    "Answered with next",
    "Open later",
    "Open undated",
    "Open missed",
    "Settled later",
    "Settled earlier",
  ]);
  // Settled items omit their declared deadline in LIST.md and show their own date instead.
  expect(listFile(core, "request")).toEqual([
    `Answered with next | until: ${day(3)} · status: answered`,
    `Open later | until: ${day(5)} · status: open`,
    `Open undated | ${localDay(Date.parse("2026-01-01T00:00:03Z"))} · status: open`,
    `Open missed | until: ${day(-1)} · status: open`,
    `Settled later | ${localDay(Date.parse("2026-01-01T00:00:04Z"))} · status: withdrawn`,
    `Settled earlier | ${localDay(Date.parse("2026-01-01T00:00:00Z"))} · status: done`,
  ]);
});
