import * as fs from "node:fs";
import { join } from "node:path";
import type { SourceContent } from "@sowuu/sdk";
import { expect, test } from "vite-plus/test";
import { withAgents } from "../src/agents.ts";
import { directory, id, names, OLD, open, unpack } from "./helpers.ts";

const claude = (type: string, content: unknown, extra: object = {}) => ({
  type,
  cwd: "/work/shop",
  timestamp: "2026-12-01T10:00:00Z",
  message: { role: type, content, model: "claude-x" },
  ...extra,
});

test("Claude Code: a session has its agents, those of workflows, and the outputs kept beside it", async () => {
  const { dir, write } = directory();
  const side = { isSidechain: true, agentId: "a1" };
  write(`-work-shop/${id(1)}.jsonl`, [claude("user", "Fix the shop"), claude("assistant", "Done")]);
  write(`-work-shop/${id(2)}.jsonl`, [claude("user", "Alone")]);
  write("-work-shop/memory/note.md", "not a session");
  const { list, read } = await open("claude-code", dir);
  const [before, alone] = (await list()).items;

  const beside = `-work-shop/${id(1)}`;
  write(`${beside}/subagents/agent-a1.jsonl`, [
    claude("user", "Look at [the] routes", side),
    claude("assistant", [{ type: "tool_use", name: "Read", input: { file: "r.ts" } }], side),
    claude("assistant", "Three zebras", side),
  ]);
  write(
    `${beside}/subagents/agent-a1.meta.json`,
    JSON.stringify({ agentType: "Explore", description: "Look at [the] routes" }),
  );
  write(`${beside}/subagents/workflows/wf_9/agent-b2.jsonl`, [
    claude("user", "Check prices", { ...side, timestamp: "2026-12-01T11:00:00Z" }),
  ]);
  write(`${beside}/subagents/workflows/wf_9/journal.jsonl`, [{ type: "started" }]);
  write(`${beside}/workflows/wf_9.json`, "{}");
  write(`${beside}/tool-results/out.txt`, "a long output");
  write(`-work-shop/${id(1)}.orphaned-5-x.jsonl`, [claude("user", "Set aside")]);

  const { items, absorbed } = await list();
  expect(items.map((i) => i.id).sort()).toEqual([`laptop/${id(1)}`, `laptop/${id(2)}`]);
  expect(absorbed).toEqual([]);
  const versionOf = (n: number) => items.find((i) => i.id.endsWith(id(n)))!.version;
  expect(versionOf(1)).not.toBe(before!.version);
  expect([before!.version, alone!.version]).toContain(versionOf(2));

  const whole = await read(1);
  expect(whole).toMatchObject({ title: "Fix the shop", meta: { agents: 2 }, keepsFiles: true });
  const { text, agents } = withAgents.read(whole.body);
  expect(text).toBe("## User\n\nFix the shop\n\n## Assistant\n\nDone");
  expect(agents).toEqual([
    { file: "agents/a1.md", title: "Look at the routes", detail: "Explore · claude-x" },
    { file: "agents/b2.md", title: "Check prices", detail: "wf_9 · claude-x" },
  ]);
  expect(whole.files!["agents/a1.md"]).toContain("Three zebras");
  expect(names(whole.files)).toEqual([
    "agents/a1.md",
    "agents/b2.md",
    `original/${id(1)}.orphaned-5-x.jsonl.zst`,
    "original/session.jsonl.zst",
    "original/subagents/agent-a1.jsonl.zst",
    "original/subagents/agent-a1.meta.json.zst",
    "original/subagents/workflows/wf_9/agent-b2.jsonl.zst",
    "original/subagents/workflows/wf_9/journal.jsonl.zst",
    "original/tool-results/out.txt.zst",
    "original/workflows/wf_9.json.zst",
  ]);
  expect(unpack(whole.files!["original/tool-results/out.txt.zst"])).toBe("a long output");
  expect(unpack(whole.files!["original/session.jsonl.zst"])).toContain("Fix the shop");
  expect((await read(2)).meta).not.toHaveProperty("agents");

  const readable = await open("claude-code", dir, false);
  await readable.list();
  expect(names((await readable.read(1)).files)).toEqual(["agents/a1.md", "agents/b2.md"]);

  // Claude Code cleans up after some weeks. A session can be in the directories of two projects.
  fs.rmSync(join(dir, `${beside}/subagents/agent-a1.jsonl`));
  write(`-work-shop-2/${id(1)}/subagents/workflows/wf_9/agent-b2.jsonl`, [claude("user", "Older")]);
  const long = new Date(OLD.getTime() - 1000);
  const copy = join(dir, `-work-shop-2/${id(1)}/subagents/workflows/wf_9/agent-b2.jsonl`);
  fs.utimesSync(copy, long, long);
  await list();
  const later = await read(1, whole);
  expect(later.meta).toMatchObject({ agents: 2 });
  expect(withAgents.read(later.body)).toEqual({ text, agents });
  expect(names(later.files)).not.toContain("agents/a1.md");
});

test("Claude Code: a summary that it wrote itself is no message of the user, also where only Sowuu has the transcript", async () => {
  const { dir, write } = directory();
  const summary = claude("user", "This session is being continued. The user wants blue.", {
    isCompactSummary: true,
  });
  const records = [claude("user", "Paint it red"), summary, claude("assistant", "Red it is")];
  const text = "## User\n\nPaint it red\n\n## Assistant\n\nRed it is";
  write(`-work-shop/${id(1)}.jsonl`, records);
  write("sowuu/original/session.jsonl.zst", records);
  const sowuu = new Map([[id(2), { dir: join(dir, "sowuu") }]]);
  sowuu.set(id(3), { dir: join(dir, "nothing") });
  const { list, read } = await open("claude-code", dir, true, sowuu);
  const { items, cursor } = await list();
  expect(items.map((item) => item.id)).toEqual([1, 2, 3].map((n) => `laptop/${id(n)}`));
  expect((await read(1)).body).toBe(text);

  // Its agents are still there, and their files are not written again.
  const before = {
    title: "Paint it red",
    meta: { directory: "/work/shop", project: "acme/shop" },
    body: `## User\n\nPaint it red\n\nThis session is being continued.\n\n## Agents\n\n- [Look](agents/a1.md)`,
    files: { "agents/a1.md": "" },
  };
  const again = await read(2, before);
  expect(again).toMatchObject({ meta: { project: "acme/shop", agents: 1 }, keepsFiles: true });
  expect(again.body).toBe(`${text}\n\n## Agents\n\n- [Look](agents/a1.md)`);
  expect(again.files).toEqual({});
  // Without the transcript, what is stored stays.
  const words = "Paint it red";
  expect(again.said).toEqual([{ text: words, at: "2026-12-01T10:00:00.000Z", by: "unknown" }]);
  const body = before.body.replace("is being continued", "$& from a previous conversation");
  expect(await read(3, { ...before, body })).toMatchObject({
    title: words,
    meta: before.meta,
    body,
    said: [
      {
        text: words,
        by: "unknown",
      },
    ],
    keepsFiles: true,
  });
  // Once is enough.
  expect((await list(cursor)).items).toHaveLength(1);
});

const said = (ordinal: number, role: string, text: string) => ({
  timestamp: "2026-12-01T10:00:00Z",
  ordinal,
  type: "response_item",
  payload: { type: "message", role, content: [{ type: "input_text", text }] },
});
const meta = (n: number, extra: object = {}, ordinal = 0) => ({
  timestamp: "2026-12-01T09:00:00Z",
  ordinal,
  type: "session_meta",
  payload: { id: id(n), cwd: "/work", source: "cli", ...extra },
});
const spawnedBy = (n: number, extra: object = {}) => ({
  source: { subagent: { thread_spawn: { parent_thread_id: id(n), depth: 1, ...extra } } },
});
const rollout = (time: string, n: number, rest = "") =>
  `2026/12/01/rollout-2026-12-01T${time}-${id(n)}${rest}.jsonl`;

test("Codex: agents belong to the session that started them, without what they copied from it", async () => {
  const { dir, write } = directory();
  const start = [said(1, "user", "Plan"), said(2, "assistant", "I will ask others")];
  write(rollout("10-00-00", 1), [meta(1), ...start]);
  write(`${rollout("10-01-00", 2)}.zst`, [
    meta(2, {
      ...spawnedBy(1, { agent_role: "explorer" }),
      forked_from_id: id(1),
      // As in files that Codex converted from an earlier version: the end of all records.
      subagent_history_start_ordinal: 5,
    }),
    ...start,
    said(3, "user", "Count zebras"),
    said(4, "assistant", "Seven"),
  ]);
  const deeper = spawnedBy(2, { agent_path: "/root/count/stripes", agent_nickname: "Ada" });
  write(rollout("10-02-00", 3), [meta(3, deeper), said(1, "assistant", "Many stripes")]);
  write(rollout("10-03-00", 4), [
    meta(4, { source: { subagent: { other: "guardian" } }, parent_thread_id: id(1) }),
    // Not a copy, even if the other one has the same words.
    said(1, "user", "Plan"),
  ]);
  const call = { type: "function_call", name: "shell", arguments: "ls" };
  write(rollout("10-03-30", 6), [
    meta(6, {
      ...spawnedBy(1, { agent_path: "/root/quiet" }),
      forked_from_id: id(1),
      subagent_history_start_ordinal: 3,
    }),
    ...start,
    { ordinal: 3, type: "response_item", payload: call },
    said(4, "assistant", "Done"),
  ]);
  // The session that started this one is gone, so it stands for itself.
  write(rollout("10-04-00", 5), [meta(5, spawnedBy(99)), said(1, "user", "Left alone")]);

  const { list, read } = await open("codex", dir);
  const { items, absorbed } = await list();
  expect(items.map((i) => i.id).sort()).toEqual([`laptop/${id(1)}`, `laptop/${id(5)}`]);
  expect(absorbed!.toSorted((a, b) => (a.id < b.id ? -1 : 1))).toEqual(
    [2, 3, 4, 6].map((n) => ({ id: `laptop/${id(n)}`, into: `laptop/${id(1)}` })),
  );

  const whole = await read(1);
  const { text, agents } = withAgents.read(whole.body);
  expect(text).toBe("## User\n\nPlan\n\n## Assistant\n\nI will ask others");
  expect(Object.fromEntries(agents.map((a) => [a.title, a.detail]))).toEqual({
    "Count zebras": "explorer",
    stripes: "Ada",
    Plan: "guardian",
    quiet: "",
  });
  const zebras = whole.files![`agents/${id(2)}.md`] as string;
  expect(zebras).toContain("## User\n\nCount zebras\n\n## Assistant\n\nSeven");
  expect(zebras).not.toContain("Plan");
  const quiet = whole.files![`agents/${id(6)}.md`] as string;
  expect(quiet.split("---\n")[2]).toBe("## Assistant\n\n> shell: ls\n\nDone\n");
  expect(names(whole.files).filter((n) => n.startsWith("original/"))).toEqual([
    ...["01-00", "02-00", "03-00", "03-30"].map(
      (time, i) =>
        `original/agents/rollout-2026-12-01T10-${time}-${id([2, 3, 4, 6][i]!)}.jsonl.zst`,
    ),
    "original/session.jsonl.zst",
  ]);
});

test("Codex: a session that goes on in another file is complete", async () => {
  const { dir, write } = directory();
  write(rollout("10-00-00", 1), [
    meta(1),
    said(1, "user", "First"),
    said(2, "assistant", "Answer"),
    said(3, "user", "Taken back"),
  ]);
  const base = { history_base: { thread_id: id(1), end_ordinal_exclusive: 3 } };
  write(`${rollout("10-30-00", 1, `_${id(8)}`)}.zst`, [
    meta(1, base, 3),
    said(4, "user", "Instead"),
    said(5, "assistant", "Better"),
  ]);
  // Without a reference to the earlier file, the later one has everything.
  write(rollout("11-00-00", 2), [meta(2), said(1, "user", "Draft")]);
  write(rollout("11-00-09", 2, `_${id(9)}`), [meta(2), said(1, "user", "Final")]);
  // Moving a file to the archive can leave a copy.
  write(rollout("11-00-09", 2, `_${id(9)}`).replace("2026/12/01", "old"), [meta(2)]);

  const { list, read } = await open("codex", dir);
  expect((await list()).items).toHaveLength(2);
  const first = await read(1);
  expect(first.title).toBe("First");
  expect(first.body).toBe(
    "## User\n\nFirst\n\n## Assistant\n\nAnswer\n\n## User\n\nInstead\n\n## Assistant\n\nBetter",
  );
  expect(names(first.files)).toEqual([
    `original/later/rollout-2026-12-01T10-30-00-${id(1)}_${id(8)}.jsonl.zst`,
    "original/session.jsonl.zst",
  ]);
  expect(unpack(first.files!["original/session.jsonl.zst"])).not.toContain("Instead");
  expect((await read(2)).body).toBe("## User\n\nFinal");
});

test("Codex: a session goes on from any earlier file, and keeps what is gone there", async () => {
  const { dir, write } = directory();
  const goesOnFrom = (rolloutId: string, end: number) => ({
    history_base: { thread_id: rolloutId, end_ordinal_exclusive: end },
  });
  const first = rollout("10-00-00", 1);
  const second = rollout("10-30-00", 1, `_${id(8)}`);
  write(first, [
    meta(1),
    said(1, "user", "One"),
    said(2, "assistant", "Two"),
    said(3, "user", "X"),
  ]);
  write(second, [
    meta(1, goesOnFrom(id(1), 3), 3),
    said(4, "user", "Three"),
    said(5, "assistant", "Four"),
    said(6, "user", "Y"),
  ]);
  // The user went back a second time, and another thread began with a part of this one.
  write(rollout("11-00-00", 1, `_${id(9)}`), [
    meta(1, goesOnFrom(id(8), 6), 6),
    said(7, "assistant", "Five"),
  ]);
  write(rollout("12-00-00", 2), [meta(2, goesOnFrom(id(8), 5), 5), said(6, "user", "Other")]);
  const loop = goesOnFrom(id(3), 9);
  write(rollout("13-00-00", 3), [meta(3, loop, 9), said(10, "user", "Endless")]);

  const { list, read } = await open("codex", dir);
  await list();
  const words = ({ body }: SourceContent) =>
    body
      .replace(/## \w+/g, "")
      .trim()
      .split(/\s+/);
  const whole = await read(1);
  expect(words(whole)).toEqual(["One", "Two", "Three", "Four", "Five"]);
  const other = await read(2);
  expect(words(other)).toEqual(["One", "Two", "Three", "Other"]);
  expect(words(await read(3))).toEqual(["Endless"]);

  fs.rmSync(join(dir, second));
  await list();
  expect((await read(1, whole)).body).toBe(whole.body);
  const kept = await read(2, other);
  expect(kept.said!.map(({ text }) => text)).toEqual(["One", "Three", "Other"]);
  const unmarked = { ...other, said: undefined };
  expect((await read(2, unmarked)).said!.map(({ text }) => text)).toEqual([
    "One",
    "Three",
    "Other",
  ]);
  expect(kept).toMatchObject({ title: "One", body: other.body, meta: { date: other.meta!.date } });
  expect(words(await read(2))).toEqual(["Other"]);

  // Only the resource that an agent had by itself can still have its beginning.
  const spawned = { source: { subagent: { thread_spawn: { parent_thread_id: id(2) } } } };
  write(rollout("14-00-00", 4), [meta(4, spawned), said(1, "user", "Task")]);
  write(rollout("14-30-00", 5), [
    meta(5, { ...spawned, ...goesOnFrom(id(6), 5) }, 5),
    said(6, "user", "Rest"),
  ]);
  const { items, absorbed } = await list();
  expect(items.map((i) => i.id)).not.toContain(`laptop/${id(5)}`);
  expect(absorbed).toEqual([{ id: `laptop/${id(4)}`, into: `laptop/${id(2)}` }]);
});
