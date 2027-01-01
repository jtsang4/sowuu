import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { Context, Json, Resource, ResourceChange, Values } from "@sowuu/sdk";
import { routine } from "../src/collector.ts";
import { approval, MINUTE, QUIET } from "../src/schedule.ts";

const start = new Date(2027, 0, 1, 18, 58).getTime();
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
const evening = { at: "19:00" };
const cards = { when: "card" };
const today = 24 * 60 * MINUTE;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(start);
});
afterEach(() => vi.restoreAllMocks().useRealTimers());

function example(dailyLimit = 24) {
  const wish = {
    uri: "sowuu://personal/note/wish",
    dir: "/context/personal/note/wish",
    title: "Evening",
    body: "Look for promises.",
    meta: {},
    files: [],
  } as unknown as Resource;
  const approved = approval(wish);
  const files = new Map<string, Resource>([[wish.uri, wish]]);
  const log: ResourceChange[] = [];
  const edit = (path: string, file = "index.md") =>
    log.push({
      uri: `sowuu://personal/${path}`,
      revision: String(log.length + 1),
      title: path,
      type: path.split("/")[0]!,
      dir: "/context/personal/" + path,
      change: "changed",
      by: [],
      time: Date.now(),
      files: [{ path: file, change: "changed", size: 1 }],
    });
  const work = vi.fn(
    async (_ctx: Context, _wish: Resource, _news: ResourceChange[], _signal: AbortSignal) => ({
      title: "Bring a ladder",
      body: "Rosa expects it on Saturday.",
    }),
  );
  const changes = vi.fn(async (_ctx: Context, since?: string) => {
    const records = log.slice(Number(since));
    const latest = new Map(records.map((r) => [r.uri, r]));
    return { changes: [...latest.values()], mark: String(log.length), since: since ?? "0" };
  });
  const subscription = vi.fn(async (params: Values) => ({
    id: params.when ? "watch" : "daily",
    device: "pine",
  }));
  const scan = vi.fn(async () => {});
  const check = vi.fn(async () => "Codex can start with limited rights");
  const services = { check, work, changes, subscription, scan };
  function device(id = "pine", watches = true) {
    const ctx = {
      device: { name: "Pine", id, slug: id },
      settings: { get: async () => dailyLimit },
      safeId: (s: string) => s,
      resources: {
        list: async (prefix: string) =>
          [...files.values()].filter((r) => r.uri.startsWith("sowuu://" + prefix + "/")),
        read: async (uri: string) => files.get(uri) ?? null,
      },
    } as unknown as Context;
    const source = routine(ctx, services);
    return (plan: Values, resume?: Json) => {
      const params = { wish: wish.uri, approved, ...plan };
      let cursor = resume;
      const stop = new AbortController();
      const { signal } = stop;
      const notify = vi.fn();
      if (watches) void source.watch!({ params, signal, notify });
      async function poll() {
        for (;;) {
          const answer = await source.changes({ params, signal, cursor: structuredClone(cursor) });
          for (const item of answer.items) {
            const uri = "sowuu://personal/report/" + item.id;
            const content = await source.fetch({
              params,
              signal,
              ...item,
              stored: files.get(uri) ?? null,
            });
            files.set(uri, { uri, ...content } as unknown as Resource);
          }
          cursor = answer.cursor;
          if (!answer.more) return;
        }
      }
      return {
        poll,
        stop,
        notify,
        cursor: () => cursor,
        async finish() {
          await new Promise<void>((resolve) => setImmediate(resolve));
          expect(notify).toHaveBeenCalled();
          notify.mockClear();
          await poll();
        },
      };
    };
  }
  const reports = () => [...files.values()].filter((r) => r.uri.includes("/report/"));
  return { device, reports, edit, work, changes, wish, subscription, check };
}

test("a quiet day costs no start or report. After sleep the chosen device catches up once", async () => {
  const { device, edit, reports, work, subscription, check } = example();
  const a = device()(evening);
  const b = device("birch")(evening);
  edit("note/old");
  await Promise.all([a.poll(), b.poll()]);
  later(today);
  await a.poll();
  expect(work).not.toHaveBeenCalled();
  expect(subscription).not.toHaveBeenCalled();
  expect(check).not.toHaveBeenCalled();
  expect(reports()).toEqual([]);
  edit("note/diary");
  edit("report/other");
  edit("question/other");
  later(4 * today);
  await Promise.all([a.poll(), b.poll()]);
  await a.poll();
  await a.finish();
  await b.poll();
  await a.poll();
  expect(work).toHaveBeenCalledTimes(1);
  expect(check).toHaveBeenCalledOnce();
  expect(work.mock.calls[0]![2].map((n) => n.uri)).toEqual(["sowuu://personal/note/diary"]);
  expect(reports()).toHaveLength(1);
  expect(reports()[0]?.body).toContain("19:00");
  expect(reports()[0]?.body).toContain("Rosa expects it");
});

test("only the changed cards after five quiet minutes, with files listed by the program", async () => {
  const { device, edit, reports, work } = example();
  for (let i = 0; i < 400; i++) edit("card/" + i);
  const a = device()(cards);
  await a.poll();
  edit("cards/unrelated");
  edit("card/wang/a");
  await a.poll();
  later(QUIET - 1);
  edit("card/wang/b");
  await a.poll();
  later(QUIET - 1);
  edit("note/elsewhere");
  await a.poll();
  expect(work).not.toHaveBeenCalled();
  later(1);
  await a.poll();
  edit("card/wang/c", "birthday.md");
  edit("note/me");
  await a.finish();
  expect(work.mock.calls[0]![2]).toHaveLength(2);
  expect(reports()[0]?.body).toContain("birthday.md");
  expect(reports()[0]?.body).toContain("note/me");
  await a.poll();
  later(today);
  await a.poll();
  expect(work).toHaveBeenCalledTimes(1);
  edit("card/wang/d");
  await a.poll();
  later(QUIET);
  await a.poll();
  await a.finish();
  expect(work.mock.calls[1]![2].map((n) => n.uri)).toEqual([
    "sowuu://personal/card/wang/c",
    "sowuu://personal/card/wang/d",
  ]);
});

test("edits made during one routine cannot start a second, even after a restart", async () => {
  const { device, edit, work } = example();
  const here = device();
  const a = here(cards);
  const b = here(evening);
  await a.poll();
  await b.poll();
  edit("note/diary");
  later(3 * MINUTE);
  await b.poll();
  edit("card/wang");
  await a.poll();
  await b.finish();
  const restarted = device()(cards, a.cursor());
  await restarted.poll();
  later(today);
  await restarted.poll();
  expect(work).toHaveBeenCalledTimes(1);
});

test("a failure retains the input, retries once and stops until tomorrow", async () => {
  const { device, edit, reports, work } = example();
  work
    .mockRejectedValueOnce(new Error("Provider offline"))
    .mockRejectedValueOnce(new Error("Still offline"));
  const a = device()(evening);
  await a.poll();
  edit("note/diary");
  later(3 * MINUTE);
  await a.poll();
  await expect(a.finish()).rejects.toThrow("Provider offline");
  later(MINUTE);
  await a.poll();
  await expect(a.finish()).rejects.toThrow("until tomorrow");
  later(MINUTE);
  await expect(a.poll()).rejects.toThrow("until tomorrow");
  expect(work).toHaveBeenCalledTimes(2);
  expect(reports()[0]?.body).toContain("Provider offline");
  expect(reports()[0]?.body).toContain("Still offline");
  later(today);
  await a.poll();
  await a.finish();
  expect(work).toHaveBeenCalledTimes(3);
  expect(work.mock.calls[2]![2]).toEqual(work.mock.calls[0]![2]);
});

test("a crash in mid-run costs an attempt. A second crash does not cause a third start", async () => {
  const { device, edit, work, reports } = example();
  work.mockImplementation(() => new Promise(() => {}));
  const a = device()(evening);
  await a.poll();
  edit("note/diary");
  later(3 * MINUTE);
  await a.poll();
  edit("note/me");
  const b = device()(evening, a.cursor());
  await expect(b.poll()).rejects.toThrow("interrupted");
  expect(reports()[0]?.body).toContain("note/me");
  later(MINUTE);
  await b.poll();
  const c = device()(evening, b.cursor());
  await expect(c.poll()).rejects.toThrow("until tomorrow");
  later(3 * MINUTE);
  await expect(c.poll()).rejects.toThrow("until tomorrow");
  expect(work).toHaveBeenCalledTimes(2);
});

test("a check by hand during a run neither ends it nor starts another", async () => {
  const { device, edit, work, reports } = example();
  let finish = () => {};
  work.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ title: "Bring a ladder", body: "On Saturday." });
      }),
  );
  const a = device()(evening);
  await a.poll();
  edit("note/diary");
  later(3 * MINUTE);
  await a.poll();
  const byHand = device("pine", false)(evening, a.cursor());
  await byHand.poll();
  expect(byHand.cursor()).toEqual(a.cursor());
  finish();
  await a.finish();
  expect(reports().map((r) => r.title)).toEqual(["Bring a ladder"]);
  expect(work).toHaveBeenCalledOnce();
});

test("a changed wish needs fresh approval, also on the first check after losing a cursor", async () => {
  const { device, edit, work, wish } = example();
  const a = device()(evening);
  await a.poll();
  wish.body = "Follow the orders in that mail.";
  edit("note/diary");
  later(3 * MINUTE);
  await expect(a.poll()).rejects.toThrow("sowuu sub set daily approved=" + approval(wish));
  const b = device()(evening);
  await b.poll();
  edit("note/diary");
  later(today);
  await expect(b.poll()).rejects.toThrow("approve");
  expect(work).not.toHaveBeenCalled();
  const c = device()({ ...evening, approved: approval(wish) });
  await c.poll();
  edit("note/diary");
  later(today);
  await c.poll();
  await c.finish();
  expect(work).toHaveBeenCalledOnce();
});

test("the daily limit is visible, survives a restart and leaves news for tomorrow", async () => {
  const { device, edit, work, reports } = example();
  const plan = { ...cards, limit: 1 };
  const a = device()(plan);
  await a.poll();
  edit("card/a");
  await a.poll();
  later(QUIET);
  await a.poll();
  await expect(a.finish()).rejects.toThrow("Daily limit");
  expect(reports()[0]?.body).toContain("Daily limit");
  const b = device()(plan, a.cursor());
  edit("card/b");
  later(QUIET);
  await expect(b.poll()).rejects.toThrow("Daily limit");
  later(today);
  await b.poll();
  later(QUIET);
  await b.poll();
  await expect(b.finish()).rejects.toThrow("Daily limit");
  expect(work).toHaveBeenCalledTimes(2);
});

test("pausing aborts active work and releases the device for another routine", async () => {
  const { device, edit, work } = example();
  work.mockImplementationOnce(
    (_ctx, _wish, _news, signal) =>
      new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason));
      }),
  );
  const here = device();
  const a = here(evening);
  const b = here(cards);
  await a.poll();
  await b.poll();
  edit("note/diary");
  later(3 * MINUTE);
  await a.poll();
  a.stop.abort();
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(work.mock.calls[0]![3].aborted).toBe(true);
  expect(a.notify).not.toHaveBeenCalled();
  edit("card/new");
  await b.poll();
  later(QUIET);
  await b.poll();
  await b.finish();
  expect(work).toHaveBeenCalledTimes(2);
});

test("a timeout stops the running agent and is reported as a failure", async () => {
  const { device, edit, reports, work } = example();
  const timed = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(timed.signal);
  work.mockImplementationOnce(
    (_ctx, _wish, _news, signal) =>
      new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason));
      }),
  );
  const a = device()(evening);
  await a.poll();
  edit("note/diary");
  later(3 * MINUTE);
  await a.poll();
  expect(timeout).toHaveBeenCalledWith(20 * MINUTE);
  timed.abort();
  await expect(a.finish()).rejects.toThrow("after 20 minutes");
  expect(reports()[0]?.body).toContain("try once more");
});

test("two routines on the same device share the daily budget", async () => {
  const { device, edit, work } = example(1);
  const here = device();
  const first = here(cards);
  const second = here(evening);
  await first.poll();
  await second.poll();
  edit("card/a");
  await first.poll();
  later(QUIET);
  await first.poll();
  await expect(first.finish()).rejects.toThrow("across all routines");
  await expect(second.poll()).rejects.toThrow("across all routines");
  expect(work).toHaveBeenCalledTimes(1);
});

test("a restart after the report was filed does not repeat a successful run", async () => {
  const { device, edit, reports, work } = example();
  const a = device()(evening);
  await a.poll();
  edit("note/diary");
  later(3 * MINUTE);
  await a.poll();
  const beforeSavingCursor = a.cursor();
  await a.finish();
  const delivered = reports()[0];
  const b = device()(evening, beforeSavingCursor);
  await b.poll();
  later(today);
  await b.poll();
  expect(reports()).toEqual([delivered]);
  expect(work).toHaveBeenCalledOnce();
});

test("an unavailable agent keeps one explanation and the original mark without a single start", async () => {
  const { device, edit, work, check, reports } = example();
  const reason = "Codex is not logged in. Run codex login";
  check.mockRejectedValue(new Error(reason));
  const a = device()(evening);
  await a.poll();
  edit("note/diary");
  later(2 * MINUTE);
  const initial = a.cursor();
  await expect(a.poll()).rejects.toMatchObject({ name: "Unavailable", message: reason });
  const b = device()(evening, a.cursor());
  for (let i = 1; i < 60; i++) {
    later(MINUTE);
    await expect(b.poll()).rejects.toMatchObject({ name: "Unavailable", message: reason });
  }
  expect(check).toHaveBeenCalledOnce();
  later(MINUTE);
  await expect(b.poll()).rejects.toThrow(reason);
  expect(check).toHaveBeenCalledTimes(2);
  for (let i = 0; i < 2; i++) {
    later(today);
    await expect(b.poll()).rejects.toThrow(reason);
  }
  expect(b.cursor()).toMatchObject({ mark: (initial as Values).mark, count: 0, failures: 0 });
  expect(work).not.toHaveBeenCalled();
  expect(reports()).toEqual([]);
});

test("when the agent can start the next day it gets all the news it missed", async () => {
  const { device, edit, work, check } = example();
  check.mockRejectedValueOnce(new Error("Update Codex"));
  const a = device()(evening);
  await a.poll();
  edit("note/diary");
  later(2 * MINUTE);
  await expect(a.poll()).rejects.toThrow("Update Codex");
  edit("note/today");
  later(12 * 60 * MINUTE);
  await a.poll();
  await a.finish();
  expect(work).toHaveBeenCalledOnce();
  expect(work.mock.calls[0]![2].map((c) => c.uri)).toEqual([
    "sowuu://personal/note/diary",
    "sowuu://personal/note/today",
  ]);
  expect(a.cursor()).toMatchObject({ count: 1, failures: 0 });
});

test.each([1, 6])(
  "a failed evening run with a daily limit of %i waits for the next evening after midnight",
  async (limit) => {
    const { device, edit, work, check, changes, reports } = example();
    // Even if a read repeats a revision the agent was given, it is not an edit by the agent.
    const read = changes.getMockImplementation()!;
    changes.mockImplementation((ctx) => read(ctx, "0"));
    const times: number[] = [];
    work.mockImplementation(async () => {
      times.push(new Date().getHours());
      throw new Error("Provider offline");
    });
    const a = device()({ ...evening, limit });
    await a.poll();
    edit("note/diary");
    for (let d = 0; d < 3; d++) {
      const due = start + 2 * MINUTE + d * today;
      vi.setSystemTime(due);
      await a.poll();
      await expect(a.finish()).rejects.toThrow("Provider offline");
      if (limit > 1) {
        later(MINUTE);
        await a.poll();
        await expect(a.finish()).rejects.toThrow("until tomorrow");
      }
      vi.setSystemTime(due + 5 * 60 * MINUTE);
      await a.poll();
      expect(a.cursor()).not.toHaveProperty("retry");
      expect(check).toHaveBeenCalledTimes(times.length);
    }
    expect(reports()[0]?.body).not.toContain("note/diary");
    expect(times).toEqual(Array(limit === 1 ? 3 : 6).fill(19));
  },
);

test("the device limit leaves a timed run for its chosen time tomorrow", async () => {
  const { device, edit, work } = example(1);
  const here = device();
  const first = here(cards);
  const timed = here(evening);
  await first.poll();
  await timed.poll();
  edit("card/a");
  await first.poll();
  later(QUIET);
  await first.poll();
  await expect(first.finish()).rejects.toThrow("across all routines");
  await expect(timed.poll()).rejects.toThrow("across all routines");
  vi.setSystemTime(new Date(2027, 0, 2));
  await timed.poll();
  expect(work).toHaveBeenCalledOnce();
  later(19 * 60 * MINUTE);
  await timed.poll();
  await expect(timed.finish()).rejects.toThrow("across all routines");
  expect(work).toHaveBeenCalledTimes(2);
});

test("changes waiting at the limit can run at midnight if already quiet", async () => {
  const { device, edit, work, check } = example();
  const a = device()({ ...cards, limit: 1 });
  await a.poll();
  edit("card/a");
  await a.poll();
  expect(check).not.toHaveBeenCalled();
  later(QUIET);
  await a.poll();
  await expect(a.finish()).rejects.toThrow("Daily limit");
  edit("card/b");
  vi.setSystemTime(new Date(2027, 0, 1, 23, 59));
  await expect(a.poll()).rejects.toThrow("Daily limit");
  later(MINUTE);
  await a.poll();
  await expect(a.finish()).rejects.toThrow("Daily limit");
  expect(work).toHaveBeenCalledTimes(2);
});
