import { expect, test } from "vite-plus/test";
import {
  compareByTypeDate,
  isOverdue,
  isPast,
  localDay,
  parseDate,
  typeForName,
  typeForPrefix,
} from "../src/dates.ts";
import { eventually, read, startCore, tempDir } from "./helpers.ts";
import { install, publish } from "./mail.ts";

const TYPES = `
import { defineTypes } from "@sowuu/sdk";
export default defineTypes((ctx) => {
  ctx.type({
    id: "invoice",
    title: "Invoice",
    date: { field: "due", order: "asc", overdue: { status: ["unpaid"] } },
  });
  ctx.type({
    id: "event",
    title: "Event",
    date: { field: "start", order: "asc" },
  });
  ctx.type({
    id: "article",
    title: "Article",
    date: { field: "published" },
  });
});`;

test("a type can declare which date field lists and LIST.md order and display by", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  const source = publish(dir, {
    name: "schedule",
    owns: ["invoice", "event", "article"],
    types: TYPES,
    collector: `import { defineCollector } from "@sowuu/sdk"; export default defineCollector(() => {});`,
  });
  await install(core, source);
  await eventually(() =>
    expect(core.actions.types().find((t) => t.id === "invoice")?.date).toEqual({
      field: "due",
      order: "asc",
      overdue: { status: ["unpaid"] },
    }),
  );

  const put = async (path: string, meta: Record<string, string>, title: string) => {
    const front = Object.entries({ title, ...meta })
      .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
      .join("\n");
    core.store.put(path, { "index.md": `---\n${front}\n---\n` });
    await new Promise((resolve) => setTimeout(resolve, 5));
  };

  // Write older urgent items first and newer undated/paid items last.
  await put("personal/invoice/late", { status: "unpaid", due: "2026-12-20" }, "Late bill");
  await put("personal/invoice/soon", { status: "unpaid", due: "2027-01-05" }, "Soon bill");
  await put("personal/invoice/far", { status: "unpaid", due: "2027-03-01" }, "Far bill");
  await put("personal/invoice/paid", { status: "paid", due: "2026-12-01" }, "Paid bill");
  await put("personal/invoice/bad", { status: "unpaid", due: "2027-02-30" }, "Invalid date");
  await put("personal/invoice/none", { status: "unpaid" }, "Undated bill");
  core.store.flush();

  // Earliest unpaid due first, then unpaid without a valid date (newest first), then paid.
  expect(core.list({ prefix: "invoice" }).map((r) => r.title)).toEqual([
    "Late bill",
    "Soon bill",
    "Far bill",
    "Undated bill",
    "Invalid date",
    "Paid bill",
  ]);
  // `limit` applies after date ordering, not before.
  expect(core.list({ prefix: "invoice", limit: 2 }).map((r) => r.title)).toEqual([
    "Late bill",
    "Soon bill",
  ]);

  // LIST.md follows the same order and shows the declared date field instead of last change.
  const listMd = read(core.store, "personal/invoice/LIST.md")!;
  const lines = listMd.split("\n").filter((line) => line.startsWith("- "));
  expect(lines.map((line) => /^-\s+\[(.+?)\]/.exec(line)?.[1])).toEqual([
    "Late bill",
    "Soon bill",
    "Far bill",
    "Undated bill",
    "Invalid date",
    "Paid bill",
  ]);
  expect(lines[0]).toContain("due: 2026-12-20");
  expect(lines[3]).not.toContain("due:");
  expect(lines[5]).toContain("due: 2026-12-01");

  // Overview stays anchored to when resources changed, not future due dates.
  expect(core.overview().latest[0]?.title).toBe("Undated bill");

  // An ascending type without `overdue` orders by its field and never marks past items overdue.
  await put("personal/event/second", { start: "2027-02-10" }, "Second");
  await put("personal/event/past", { start: "2026-12-15" }, "Past");
  await put("personal/event/first", { start: "2027-01-03" }, "First");
  await put("personal/event/none", {}, "Unscheduled");
  core.store.flush();
  const events = core.list({ prefix: "event" });
  expect(events.map((r) => r.title)).toEqual(["Past", "First", "Second", "Unscheduled"]);
  const eventDate = core.actions.types().find((t) => t.id === "event")!.date;
  expect(isOverdue(events[0]!.meta, eventDate, new Date(2027, 0, 1))).toBe(false);

  // A descending type orders newest declared date first, then undated.
  await put("personal/article/old", { published: "2026-06-01" }, "Old");
  await put("personal/article/new", { published: "2026-11-15" }, "New");
  await put("personal/article/draft", {}, "Draft");
  expect(core.list({ prefix: "article" }).map((r) => r.title)).toEqual(["New", "Old", "Draft"]);

  // A type without `date` stays ordered by last change and prints plain dates in LIST.md.
  await put("personal/note/first", {}, "First note");
  await put("personal/note/second", {}, "Second note");
  core.store.flush();
  expect(core.list({ prefix: "note" }).map((r) => r.title)).toEqual(["Second note", "First note"]);
  const noteLines = read(core.store, "personal/note/LIST.md")!
    .split("\n")
    .filter((line) => line.startsWith("- "));
  expect(noteLines[0]).toContain(`[Second note](second/index.md) ${localDay()}`);
});

test("overdue and sort order stay monotonic across calendar days and timestamps", () => {
  const now = new Date(2027, 0, 1, 13, 0, 0);
  const typeDate = {
    field: "due",
    order: "asc" as const,
    overdue: { status: ["open", "doing"] },
  };
  const morning = new Date(2027, 0, 1, 9, 0, 0).toISOString();
  const evening = new Date(2027, 0, 1, 18, 0, 0).toISOString();

  const items = [
    { path: "a", updated: 10, meta: { status: "open", due: "2027-01-01" } },
    { path: "b", updated: 20, meta: { status: "open", due: morning } },
    { path: "c", updated: 30, meta: { status: "open", due: evening } },
    { path: "d", updated: 40, meta: { status: "open", due: "2026-12-31" } },
    { path: "e", updated: 50, meta: { status: "done", due: "2026-12-01" } },
  ];
  const sorted = items.toSorted((a, b) => compareByTypeDate(a, b, typeDate));
  expect(sorted.map((x) => x.path)).toEqual(["d", "b", "c", "a", "e"]);

  // Every overdue item comes strictly before every non-overdue item.
  expect(sorted.map((x) => isOverdue(x.meta, typeDate, now))).toEqual([
    true,
    true,
    false,
    false,
    false,
  ]);
  expect(isPast(parseDate("2027-01-01")!, now)).toBe(false);
  expect(isPast(parseDate(morning)!, now)).toBe(true);
  expect(isPast(parseDate(evening)!, now)).toBe(false);
});

test("typeForName and typeForPrefix match bare types, subtypes, and space-prefixed paths", () => {
  const types = [{ id: "todo" }, { id: "agent-session" }, { id: "note" }, { id: "chat/message" }];
  expect(typeForPrefix(types, "")).toBeUndefined();
  expect(typeForPrefix(types, "personal")).toBeUndefined();
  expect(typeForPrefix(types, "todo")?.id).toBe("todo");
  expect(typeForPrefix(types, "personal/todo")?.id).toBe("todo");
  expect(typeForPrefix(types, "agent-session/codex")?.id).toBe("agent-session");
  expect(typeForPrefix(types, "personal/agent-session/codex")?.id).toBe("agent-session");
  expect(typeForPrefix(types, "chat/message")?.id).toBe("chat/message");
  expect(typeForPrefix(types, "personal/chat/message")?.id).toBe("chat/message");
  expect(typeForName(types, "todo/note")?.id).toBe("todo");
  expect(typeForName(types, "chat/message")?.id).toBe("chat/message");
});

test("existing LIST.md is rewritten when an extension declares a date field later", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  core.store.put("personal/invoice/first", {
    "index.md": "---\ntitle: Early\nstatus: unpaid\ndue: 2027-01-02\n---\n",
  });
  core.store.put("personal/invoice/second", {
    "index.md": "---\ntitle: Later\nstatus: unpaid\ndue: 2027-01-20\n---\n",
  });
  core.store.flush();
  // Before the extension loads, LIST.md uses last-changed order without a `due:` label.
  expect(read(core.store, "personal/invoice/LIST.md")).not.toContain("due: 2027-01-02");

  const source = publish(dir, {
    name: "schedule",
    owns: ["invoice", "event", "article"],
    types: TYPES,
    collector: `import { defineCollector } from "@sowuu/sdk"; export default defineCollector(() => {});`,
  });
  await install(core, source);
  await eventually(() => {
    const listMd = read(core.store, "personal/invoice/LIST.md") ?? "";
    expect(listMd).toContain("due: 2027-01-02");
    expect(listMd.indexOf("[Early]")).toBeLessThan(listMd.indexOf("[Later]"));
  });
});
