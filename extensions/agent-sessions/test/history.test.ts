import * as fs from "node:fs";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { History, READERS } from "../src/history.ts";
import { directory, id, open } from "./helpers.ts";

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
    // Its transcript can still come.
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
  write("history.jsonl", [
    { session_id: id(1), ts: ago(40) / 1000, text: "Count zebras" },
    { session_id: id(2), ts: ago(40) / 1000, text: "Count lions" },
  ]);
  fs.mkdirSync(join(dir, "sessions"));
  const elsewhere = new Map([[id(2), { dir: join(dir, "nothing") }]]);
  const { list, read } = await open("codex", join(dir, "sessions"), true, elsewhere);
  expect((await list()).items.map((item) => item.id)).toEqual([1, 2].map((n) => `laptop/${id(n)}`));
  const before = {
    title: "Zebras",
    meta: { agent: "codex", project: "acme/zoo" },
    body: "## User\n\nCount zebras\n\n## Assistant\n\nSeven",
  };
  const kept = { ...before, said: [{ text: "Count zebras" }], keepsFiles: true };
  expect(await read(1, before)).toMatchObject(kept);
  expect((await read(1)).meta).toMatchObject({ partial: true, directory: null });
  // This device had another name when it was stored.
  expect(await read(2)).toBeNull();
});

test("Antigravity and Grok: the same from their histories", async () => {
  const { dir, write } = directory();
  write("history.jsonl", [
    { display: "By train", timestamp: ago(40), workspace: "/work", conversationId: id(1) },
    { display: "No conversation", timestamp: ago(40), workspace: "/work" },
  ]);
  const antigravity = await open("antigravity", dir);
  expect((await antigravity.list()).items).toHaveLength(1);
  expect(await antigravity.read(1)).toMatchObject({
    meta: { directory: "/work" },
    said: [{ text: "By train" }],
  });
  const line = { session_id: id(2), timestamp: new Date(ago(40)).toISOString() };
  write("sessions/%2Fwork/prompt_history.jsonl", [
    { ...line, prompt: "By bus", is_bash: false },
    { ...line, prompt: "ls", is_bash: true },
  ]);
  const grok = await open("grok", dir);
  expect((await grok.list()).items).toHaveLength(1);
  expect((await grok.read(2)).said).toMatchObject([{ text: "By bus" }]);
});

test("custom directories do not read history outside them, and a live write is not cached partial", async () => {
  const { dir, write } = directory();
  write("history.jsonl", [line(1, "Outside the configured folder")]);
  fs.mkdirSync(join(dir, "subset"));
  const claude = await open("claude-code", join(dir, "subset"));
  expect((await claude.list()).items).toEqual([]);

  // Pointing Codex at its home directory still finds history inside it.
  write("codex-home/history.jsonl", [
    { session_id: id(2), ts: ago(40) / 1000, text: "Inside home" },
  ]);
  const codex = await open("codex", join(dir, "codex-home"));
  expect((await codex.list()).items.map((item) => item.id)).toEqual([`laptop/${id(2)}`]);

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
    { session_id: id(10), ts: ago(40) / 1000, text: "First gone" },
    { session_id: id(11), ts: ago(40) / 1000, text: "Second gone" },
    { session_id: id(12), ts: ago(40) / 1000, text: "Third gone" },
  ]);
  const multi = await open("codex", join(dir, "multi"));
  await multi.list({ form: 3 });
  await Promise.all([multi.read(10), multi.read(11), multi.read(12)]);
  expect(multi.listCalls()).toBe(1);
});
