import * as fs from "node:fs";
import { join } from "node:path";
import type { Json } from "@sowuu/sdk";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { History, READERS } from "../src/history.ts";
import { directory, id, mkdir, open } from "./helpers.ts";

const DAY = 24 * 3_600_000;
const ago = (days: number) => Date.now() - days * DAY;
const message = (type: string, content: string) => ({
  type,
  cwd: "/work/shop",
  timestamp: new Date(ago(40)).toISOString(),
  message: {
    role: type,
    content,
  },
});
const line = (n: number, display: string, days = 40, extra: object = {}) => ({
  display,
  pastedContents: {},
  timestamp: ago(days),
  project: "/work/shop",
  sessionId: id(n),
  ...extra,
});
const pasted = (content: object) => ({
  pastedContents: { 1: { id: 1, type: "text", ...content } },
});

test("Claude Code: its input history proves which messages somebody typed", async () => {
  const { dir, write } = directory();
  write(`projects/-work-shop/${id(1)}.jsonl`, [
    message("user", "Paint it  red"),
    message("user", "go on"),
    message("user", "go on"),
    message("user", "Look at this: a long list\nof colours, please"),
    message("user", "Written by a program"),
  ]);
  write("history.jsonl", [
    line(1, "Paint it red"),
    line(1, "go on"),
    line(1, "Look at this: [Pasted text #1 +2 lines], please", 40, pasted({ contentHash: "x" })),
    line(2, "Written by a program"),
  ]);
  const { list, read } = await open("claude-code", join(dir, "projects"));
  await list();
  const writers = (await read(1)).said!.map(({ text, by }) => [text.slice(0, 12), by]);
  expect(writers).toEqual([
    ["Paint it  re", undefined],
    ["go on", undefined],
    // A program can send the same words once more.
    ["go on", "unknown"],
    ["Look at this", undefined],
    ["Written by a", "unknown"],
  ]);
});

test("Claude Code: of a conversation that is gone, the words of the user stay, and it says so", async () => {
  const { dir, write } = directory();
  fs.mkdirSync(join(dir, "projects"));
  const lines = [
    line(1, "/clear"),
    line(1, "/model opus"),
    line(1, "/effort high"),
    line(1, "/resume abc-123"),
    line(1, "/plugin install demo"),
    line(1, "Paint it red, as in [Pasted text #1 +2 lines]", 40, pasted({ content: "Red\nwine" })),
    line(1, "/plan the colour scheme", 39.5),
    line(1, "Never on Sundays", 39),
    line(2, "/clear"),
    line(2, "/model sonnet"),
    // Too young to be deleted by Claude Code.
    line(3, "Just now", 0.1),
    line(4, "No conversation", 40, { sessionId: undefined }),
  ];
  write("history.jsonl", lines);
  const { list, read } = await open("claude-code", join(dir, "projects"));
  const { items, cursor } = await list();
  expect(items.map((item) => item.id)).toEqual([`laptop/${id(1)}`]);
  const left = await read(1);
  expect(left).toMatchObject({
    title: "Paint it red, as in Red wine",
    meta: { agent: "claude-code", directory: "/work/shop", partial: true },
    said: [
      { text: "Paint it red, as in Red\nwine" },
      { text: "/plan the colour scheme" },
      { text: "Never on Sundays" },
    ],
  });
  expect(left.said!.every((passage) => !passage.by && passage.at)).toBe(true);
  expect(left.body).toMatch(/^> Only what the user typed is left of this conversation/);
  expect(left.body).toMatch(
    /\n\n## User\n\nPaint it red, as in Red\nwine\n\n\/plan the colour scheme\n\nNever on Sundays$/,
  );
  // Nothing new, nothing to do.
  expect((await list(cursor)).items).toEqual(items);

  // What the user deleted in Sowuu does not return as something else.
  expect(await read(1, undefined, true)).toBeNull();

  // A transcript that turns up again is better.
  write(`projects/-work-shop/${id(1)}.jsonl`, [
    message("user", "Never on Sundays"),
    message("assistant", "Ok"),
  ]);
  await list(cursor);
  const whole = await read(1, left);
  expect(whole.body).toBe("## User\n\nNever on Sundays\n\n## Assistant\n\nOk");
  expect(whole.meta).not.toHaveProperty("partial");
});

test("a conversation that Sowuu still has whole keeps its text, and is not there twice", async () => {
  const { dir, write } = directory();
  write("history.jsonl", [line(1, "Count zebras"), line(2, "Count lions")]);
  fs.mkdirSync(join(dir, "projects"));
  const elsewhere = new Map([[id(2), { dir: join(dir, "nothing") }]]);
  const { list, read } = await open("claude-code", join(dir, "projects"), true, elsewhere);
  expect((await list()).items.map((item) => item.id)).toEqual([1, 2].map((n) => `laptop/${id(n)}`));
  const before = {
    title: "Zebras",
    meta: { agent: "claude-code", project: "acme/zoo" },
    body: "## User\n\nCount zebras\n\n## Assistant\n\nSeven",
  };
  const kept = { ...before, said: [{ text: "Count zebras" }], keepsFiles: true };
  expect(await read(1, before)).toMatchObject(kept);
  expect((await read(1)).meta).toMatchObject({ partial: true });
  // This device had another name when it was stored.
  expect(await read(2)).toBeNull();
});

test("Claude Code: only what was deleted because of its age comes back", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => void vi.useRealTimers());
  const { dir, write } = directory();
  const local = mkdir("local");
  write("history.jsonl", [line(1, "Old", 31), line(2, "Young", 29), line(3, "Still there", 29)]);
  const transcript = `projects/-work-shop/${id(3)}.jsonl`;
  write(transcript, [message("user", "Still there")]);
  const restored = async (cursor?: Json) => {
    // A new process, as after a restart.
    const claude = await open("claude-code", join(dir, "projects"), true, new Map(), local);
    const { items } = await claude.list(cursor);
    return items.filter(({ version }) => version.includes("typed")).map((item) => item.id);
  };
  const ids = (...all: number[]) => all.map((n) => `laptop/${id(n)}`);
  expect(await restored()).toEqual(ids(1));

  // The user deleted it by hand, which stays true when it is old. The others get old as usual.
  vi.setSystemTime(Date.now() + 20 * DAY);
  fs.rmSync(join(dir, transcript));
  expect(await restored({ form: 3 })).toEqual(ids(1, 3));
  // It also stays true for a source that is added again, which has no cursor.
  expect(await restored()).toEqual(ids(1, 3));

  // Somebody moved the transcript and brought it back, and then Claude Code cleaned it up.
  const again = `projects/-work-shop/${id(2)}.jsonl`;
  write(again, [message("user", "Young")]);
  expect(await restored()).toEqual(ids(1, 3));
  fs.rmSync(join(dir, again));
  expect(await restored()).toEqual(ids(1, 2, 3));
});

test("Claude Code: its settings say after how many days it deletes", async () => {
  const restored = async (settings: string) => {
    const { dir, write } = directory();
    fs.mkdirSync(join(dir, "projects"));
    write("history.jsonl", [line(1, "Old", 31), line(2, "Older", 70), line(3, "Young", 8)]);
    write("settings.json", settings);
    const local = mkdir("local");
    const { list } = await open("claude-code", join(dir, "projects"), true, new Map(), local);
    const { items } = await list();
    return [items.map((item) => Number(item.id.slice(-2))), fs.readdirSync(local).length];
  };
  expect(await restored("{}")).toEqual([[2, 1], 1]);
  expect(await restored('{"cleanupPeriodDays":60}')).toEqual([[2], 1]);
  expect(await restored('{"cleanupPeriodDays":7}')).toEqual([[2, 1, 3], 0]);
  // Claude Code deletes nothing then, so nothing is known, and nothing is noted for good.
  expect(await restored('{"cleanupPeriodDays":0}')).toEqual([[], 0]);
  expect(await restored('{"cleanupPeriodDays":')).toEqual([[], 0]);
});

test("other agents: what is gone was deleted by the user, and does not come back", async () => {
  const { dir, write } = directory();
  write("history.jsonl", [
    { session_id: id(1), ts: ago(400) / 1000, text: "Count zebras" },
    { session_id: id(2), ts: ago(400) / 1000, text: "Count lions" },
  ]);
  const time = new Date(ago(400)).toISOString();
  const words = [{ type: "input_text", text: "Count zebras" }];
  write(`sessions/2026/12/01/rollout-2026-12-01T10-00-00-${id(1)}.jsonl`, [
    { type: "session_meta", timestamp: time, payload: { id: id(1), cwd: "/work" } },
    {
      type: "response_item",
      timestamp: time,
      payload: { type: "message", role: "user", content: words },
    },
  ]);
  const codex = await open("codex", join(dir, "sessions"));
  expect((await codex.list()).items.map((item) => item.id)).toEqual([`laptop/${id(1)}`]);
  // The history still proves who typed.
  expect((await codex.read(1)).said).toMatchObject([{ text: "Count zebras" }]);
  expect((await codex.read(1)).said![0]).not.toHaveProperty("by");
  expect(await codex.read(2)).toBeNull();

  write("agy/history.jsonl", [
    { display: "By train", timestamp: ago(400), workspace: "/work", conversationId: id(1) },
  ]);
  const antigravity = await open("antigravity", join(dir, "agy"));
  expect((await antigravity.list()).items).toEqual([]);
  write("grok/sessions/%2Fwork/prompt_history.jsonl", [
    { session_id: id(2), timestamp: time, prompt: "By bus", is_bash: false },
  ]);
  const grok = await open("grok", join(dir, "grok"));
  expect((await grok.list()).items).toEqual([]);
});

test("Antigravity and Grok: their histories say who typed what", async () => {
  const { dir, write } = directory();
  write("history.jsonl", [
    { display: "By train", timestamp: ago(40), workspace: "/work", conversationId: id(1) },
    { display: "No conversation", timestamp: ago(40), workspace: "/work" },
  ]);
  const antigravity = await new History(READERS.antigravity).in([join(dir, "history.jsonl")]);
  expect([...antigravity]).toMatchObject([[id(1), [{ text: "By train", directory: "/work" }]]]);
  const line = { session_id: id(2), timestamp: new Date(ago(40)).toISOString() };
  write("prompt_history.jsonl", [
    { ...line, prompt: "By bus", is_bash: false },
    { ...line, prompt: "ls", is_bash: true },
  ]);
  const grok = await new History(READERS.grok).in([join(dir, "prompt_history.jsonl")]);
  expect([...grok]).toMatchObject([[id(2), [{ text: "By bus" }]]]);
});

test("custom directories do not read history outside them, and a live write is not cached partial", async () => {
  const { dir, write } = directory();
  write("history.jsonl", [line(1, "Outside the configured folder")]);
  fs.mkdirSync(join(dir, "subset"));
  const claude = await open("claude-code", join(dir, "subset"));
  expect((await claude.list()).items).toEqual([]);

  // Pointing at the home directory of an agent still finds history inside it.
  write("home/history.jsonl", [line(2, "Inside home")]);
  const home = await open("claude-code", join(dir, "home"));
  expect((await home.list()).items.map((item) => item.id)).toEqual([`laptop/${id(2)}`]);

  // A half-written line is skipped without poisoning the cache even if size and mtime match afterwards.
  const file = join(dir, "live.jsonl");
  const complete = `${JSON.stringify(line(3, "Finished line"))}\n`;
  const finished = `${complete}${JSON.stringify(line(3, "Second"))}\n`;
  const truncated = `${finished.slice(0, -2)}  `;
  expect(Buffer.byteLength(truncated)).toBe(Buffer.byteLength(finished));
  const time = new Date(ago(1));
  fs.writeFileSync(file, truncated);
  fs.utimesSync(file, time, time);
  const history = new History(READERS.claude);
  expect((await history.in([file])).get(id(3))).toHaveLength(1);
  fs.writeFileSync(file, finished);
  fs.utimesSync(file, time, time);
  expect((await history.in([file])).get(id(3))).toHaveLength(2);

  // Fetching several gone conversations checks stored IDs once per cycle, not once per item.
  write("multi/history.jsonl", [
    line(10, "First gone"),
    line(11, "Second gone"),
    line(12, "Third gone"),
  ]);
  const multi = await open("claude-code", join(dir, "multi"));
  await multi.list({ form: 3 });
  await Promise.all([multi.read(10), multi.read(11), multi.read(12)]);
  expect(multi.listCalls()).toBe(1);
});
