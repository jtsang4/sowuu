import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import type { CollectorContext, SourceDefinition } from "@sowuu/sdk";
import { expect, onTestFinished, test } from "vite-plus/test";
import { withAgents } from "../src/agents.ts";
import setup from "../src/collector.ts";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const OLD = new Date(Date.now() - 3_600_000);

function directory() {
  const dir = fs.mkdtempSync(join(tmpdir(), "sowuu-sessions-"));
  onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (name: string, records: unknown[] | string) => {
    const file = join(dir, name);
    const text =
      typeof records === "string" ? records : records.map((r) => `${JSON.stringify(r)}\n`).join("");
    fs.mkdirSync(dirname(file), { recursive: true });
    fs.writeFileSync(file, name.endsWith(".zst") ? zstdCompressSync(text) : text);
    fs.utimesSync(file, OLD, OLD);
  };
  return { dir, write };
}

async function open(source: string, directory: string, keepOriginal = true) {
  const sources: SourceDefinition[] = [];
  const context = {
    device: { slug: "laptop" },
    safeFileName: (name: string) => name,
    source: (definition: SourceDefinition) => void sources.push(definition),
  };
  await setup(context as unknown as CollectorContext);
  const definition = sources.find((s) => s.id === source)!;
  const { signal } = new AbortController();
  const params = { directory, keepOriginal };
  const list = () => definition.changes({ params, signal, cursor: undefined });
  const read = async (n: number) =>
    (await definition.fetch({ params, signal, id: `laptop/${id(n)}`, version: "" }))!;
  return { list, read };
}
const names = (files: object = {}) => Object.keys(files).sort();
const unpack = (content: unknown) => zstdDecompressSync(content as Uint8Array).toString();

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
  const own = fs.statSync(join(dir, `-work-shop/${id(1)}.jsonl`));
  expect(before!.version).toBe(`${own.size}-${Math.round(own.mtimeMs)}`);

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
    meta(2, { ...spawnedBy(1, { agent_role: "explorer" }), forked_from_id: id(1) }),
    ...start,
    said(3, "user", "Count zebras"),
    said(4, "assistant", "Seven"),
  ]);
  const deeper = spawnedBy(2, { agent_path: "/root/count/stripes", agent_nickname: "Ada" });
  write(rollout("10-02-00", 3), [meta(3, deeper), said(1, "assistant", "Many stripes")]);
  write(rollout("10-03-00", 4), [
    meta(4, { source: { subagent: { other: "guardian" } }, parent_thread_id: id(1) }),
    said(1, "user", "May it?"),
  ]);
  const call = { type: "function_call", name: "shell", arguments: "ls" };
  write(rollout("10-03-30", 6), [
    meta(6, spawnedBy(1, { agent_path: "/root/quiet" })),
    ...start,
    { type: "response_item", payload: call },
  ]);
  // The session that started this one is gone, so it stands for itself.
  write(rollout("10-04-00", 5), [meta(5, spawnedBy(99)), said(1, "user", "Left alone")]);

  const { list, read } = await open("codex", dir);
  const { items, absorbed } = await list();
  expect(items.map((i) => i.id).sort()).toEqual([`laptop/${id(1)}`, `laptop/${id(5)}`]);
  expect(absorbed!.sort()).toEqual([2, 3, 4, 6].map((n) => `laptop/${id(n)}`));

  const whole = await read(1);
  const { text, agents } = withAgents.read(whole.body);
  expect(text).toBe("## User\n\nPlan\n\n## Assistant\n\nI will ask others");
  expect(Object.fromEntries(agents.map((a) => [a.title, a.detail]))).toEqual({
    "Count zebras": "explorer",
    stripes: "Ada",
    "May it?": "guardian",
    quiet: "",
  });
  const zebras = whole.files![`agents/${id(2)}.md`] as string;
  expect(zebras).toContain("## User\n\nCount zebras\n\n## Assistant\n\nSeven");
  expect(zebras).not.toContain("Plan");
  const quiet = whole.files![`agents/${id(6)}.md`] as string;
  expect(quiet.split("---\n")[2]).toBe("## Assistant\n\n> shell: ls\n");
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
    `original/earlier/rollout-2026-12-01T10-00-00-${id(1)}.jsonl.zst`,
    "original/session.jsonl.zst",
  ]);
  expect(unpack(first.files!["original/session.jsonl.zst"])).toContain("Instead");
  expect((await read(2)).body).toBe("## User\n\nFinal");
});
