import * as fs from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import type { SourceContent } from "@sowuu/sdk";
import { expect, test } from "vite-plus/test";
import { withAgents } from "../src/agents.ts";
import { directory, id, names, OLD, open, unpack } from "./helpers.ts";

const timestamp = "2026-12-01T10:00:00.000Z";
const turns = ({ body }: SourceContent) => withAgents.read(body).text;
const agents = ({ body }: SourceContent) => withAgents.read(body).agents;
const originals = ({ files }: SourceContent) =>
  names(files).flatMap((name) => /^original\/(.+)\.zst$/.exec(name)?.[1] ?? []);

test("Pi: a session has its agents, which are in a directory beside it", async () => {
  const { dir, write } = directory();
  const say = (role: string, content: unknown, extra: object = {}) => ({
    type: "message",
    timestamp,
    message: { role, content, ...extra },
  });
  const file = `--work-shop--/2026-12-01T10-00-00-000Z_${id(1)}`;
  const start = { type: "session", version: 3, id: id(1), timestamp, cwd: "/work/shop" };
  write(`${file}.jsonl`, [
    start,
    say("system", "rules"),
    say("user", [
      { type: "text", text: '<skill name="plan" location="/x">long\n</skill>\n\nthe shop' },
    ]),
    say(
      "assistant",
      [
        { type: "thinking", thinking: "hm" },
        { type: "text", text: "Yes." },
        { type: "toolCall", id: "1", name: "bash", arguments: { command: "ls" } },
      ],
      { model: "m1" },
    ),
    say("toolResult", [{ type: "text", text: "secret" }]),
    { ...say("bashExecution", undefined, { command: "make", output: "no" }) },
  ]);
  write(`${file}/1d27250a/run-0/session.jsonl`, [
    start,
    { type: "session_info", name: "subagent-code-reviewer-1d27250a-1" },
    say("user", "Look at it"),
    say("assistant", [{ type: "text", text: "Fine" }], { model: "m2" }),
  ]);
  const { list, read } = await open("pi", dir);
  expect((await list()).items.map((i) => i.id)).toEqual([`laptop/${id(1)}`]);
  const whole = await read(1);
  expect(whole).toMatchObject({
    title: "/skill:plan the shop",
    meta: { agent: "pi", date: timestamp, directory: "/work/shop", model: "m1", agents: 1 },
  });
  expect(turns(whole)).toBe(
    '## User\n\n/skill:plan\n\nthe shop\n\n## Assistant\n\nYes.\n\n> bash: {"command":"ls"}\n\n## User\n\n`! make`',
  );
  expect(agents(whole)).toEqual([
    { file: "agents/1d27250a-0.md", title: "Look at it", detail: "code-reviewer · m2" },
  ]);
  expect(originals(whole)).toEqual(["1d27250a/run-0/session.jsonl", "session.jsonl"]);
});

test("Factory Droid: agents belong to the session that called them", async () => {
  const { dir, write } = directory();
  const start = (n: number, title: string, extra: object = {}) => ({
    type: "session_start",
    id: id(n),
    title,
    cwd: "/work/shop",
    ...extra,
  });
  const say = (key: string, role: string, content: unknown, visibility?: string) => ({
    type: "message",
    id: key,
    timestamp,
    message: { role, content, visibility },
  });
  const text = (words: string) => [{ type: "text", text: words }];
  write(`-work-shop/${id(1)}.jsonl`, [
    start(1, "New Session"),
    say("a", "user", text("rules"), "llm_only"),
    say("b", "user", text("<system-reminder>today</system-reminder>Build it")),
    say("c", "assistant", [{ type: "tool_use", name: "Task", input: { x: 1 } }]),
    say("c", "assistant", [{ type: "tool_use", name: "Task", input: { x: 1 } }]),
  ]);
  write(`-work-shop/${id(1)}.settings.json`, JSON.stringify({ model: "m1" }));
  write(`-work-shop/${id(2)}.jsonl`, [
    start(2, "worker: Look at routes: all", { callingSessionId: id(1) }),
    say("a", "user", text("Look")),
  ]);
  write(`-work-shop/${id(3)}.jsonl`, [
    start(3, "New Session", { callingSessionId: id(2) }),
    say("a", "user", text("fix: the door")),
  ]);
  write(`-work-shop/${id(4)}.jsonl`, [start(4, "New Session")]);
  const { list, read } = await open("droid", dir);
  const { items, absorbed } = await list();
  expect(items.map((i) => i.id).sort()).toEqual([`laptop/${id(1)}`, `laptop/${id(4)}`]);
  expect(absorbed!.map((a) => a.into)).toEqual([`laptop/${id(1)}`, `laptop/${id(1)}`]);
  const whole = await read(1);
  expect(whole).toMatchObject({
    title: "Build it",
    meta: { model: "m1", directory: "/work/shop" },
  });
  expect(turns(whole)).toBe('## User\n\nBuild it\n\n## Assistant\n\n> Task: {"x":1}');
  expect(agents(whole).map((a) => [a.title, a.detail])).toEqual([
    ["Look at routes: all", "worker"],
    ["fix: the door", ""],
  ]);
  expect(originals(whole)).toEqual([
    `agents/${id(2)}.jsonl`,
    `agents/${id(3)}.jsonl`,
    "session.jsonl",
    "session.settings.json",
  ]);
  expect(await read(4)).toBeNull();
});

test("Kimi Code: a session is what was said, without the notes that Kimi adds", async () => {
  const { dir, write } = directory();
  const time = Date.parse(timestamp);
  const say = (kind: string, words: string) => ({
    type: "context.append_message",
    time,
    message: { role: "user", content: [{ type: "text", text: words }], origin: { kind } },
  });
  const part = (event: object) => ({ type: "context.append_loop_event", time, event });
  const session = `wd_shop_1/session_${id(1)}`;
  write(`${session}/state.json`, JSON.stringify({ title: "The shop", workDir: "/work/shop" }));
  write(`${session}/agents/main/wire.jsonl`, [
    { type: "metadata", protocol_version: "1.5" },
    { type: "turn.prompt", time, input: [{ type: "text", text: "Open it" }] },
    say("user", "Open it"),
    say("injection", "Today is Monday"),
    { type: "llm.request", model: "k1" },
    part({ type: "content.part", part: { type: "think", think: "hm" } }),
    part({ type: "content.part", part: { type: "text", text: "Reading." } }),
    part({ type: "tool.call", name: "Read", args: { path: "a" } }),
    part({ type: "tool.result", result: { output: "secret" } }),
  ]);
  write(`${session}/agents/agent-1/wire.jsonl`, [
    { type: "profile.bind", profileName: "explore" },
    say("user", "Find the door"),
  ]);
  write(`${session}/logs/kimi.log`, "noise");
  write(`wd_shop_1/session_${id(2)}/state.json`, "{}");
  const { list, read } = await open("kimi-code", dir);
  expect((await list()).items.map((i) => i.id)).toEqual([`laptop/${id(1)}`]);
  const whole = await read(1);
  expect(whole).toMatchObject({
    title: "The shop",
    meta: { date: timestamp, directory: "/work/shop", model: "k1" },
  });
  expect(turns(whole)).toBe(
    '## User\n\nOpen it\n\n## Assistant\n\nReading.\n\n> Read: {"path":"a"}',
  );
  expect(agents(whole)).toEqual([
    { file: "agents/agent-1.md", title: "Find the door", detail: "explore" },
  ]);
  expect(originals(whole)).toEqual(["agents/agent-1/wire.jsonl", "session.jsonl", "state.json"]);
});

test("Grok: sessions of the command line program", async () => {
  const { dir, write } = directory();
  const session = `sessions/%2Fwork%2Fshop/${id(1)}`;
  const about = {
    info: { id: id(1), cwd: "/work/shop" },
    generated_title: "Open the shop",
    created_at: timestamp,
    updated_at: "2026-12-01T11:00:00Z",
  };
  write(`${session}/summary.json`, JSON.stringify(about));
  const query = "<user_query>\nWhat does <user_query> mean?\n</user_query>";
  const call = { id: "1", name: "read_file", arguments: '{"path":"a"}' };
  write(`${session}/chat_history.jsonl`, [
    { type: "system", content: "rules" },
    { type: "user", content: [{ type: "text", text: "<system-reminder>x</system-reminder>" }] },
    { type: "user", content: [{ type: "text", text: query }] },
    { type: "assistant", content: "A mark.", tool_calls: [call], model_id: "g1" },
    { type: "tool_result", content: "secret" },
    { type: "user", synthetic_reason: "task_completed", content: query },
  ]);
  write("sessions/%2Fwork%2Fshop/prompt_history.jsonl", "{}");
  const { list, read } = await open("grok", dir);
  expect((await list()).items).toHaveLength(1);
  const whole = await read(1);
  expect(whole).toMatchObject({
    title: "Open the shop",
    meta: {
      date: timestamp,
      updated: "2026-12-01T11:00:00Z",
      directory: "/work/shop",
      model: "g1",
    },
  });
  expect(turns(whole)).toBe(
    '## User\n\nWhat does <user_query> mean?\n\n## Assistant\n\nA mark.\n\n> read_file: {"path":"a"}',
  );
  expect(originals(whole)).toEqual(["session.jsonl", "summary.json"]);
});

/** Fields of bytes in the format of Protocol Buffers, with one number before them. */
const message = (...fields: [field: number, value: Buffer][]) =>
  Buffer.concat([
    Buffer.from([2 << 3, 200, 1]),
    ...fields.flatMap(([field, value]) => [Buffer.from([(field << 3) | 2, value.length]), value]),
  ]);

test("Grok: sessions of the app, with what it moved into an archive", async () => {
  const { dir, write } = directory();
  let last = 0;
  const create = (path: string, meta: object, fill: (put: Put) => object) => {
    write(`${path}/meta.json`, "{}");
    const file = join(dir, path, "session.sqlite");
    const db = new DatabaseSync(file);
    db.exec("CREATE TABLE cursorDiskKV (key TEXT UNIQUE, value BLOB)");
    const insert = db.prepare("INSERT INTO cursorDiskKV VALUES (?, ?)");
    const put: Put = (value, key) => {
      if (key) insert.run(key, value as Buffer);
      const hash = Buffer.alloc(32, ++last);
      if (!key) insert.run(`agentKv:blob:${hash.toString("hex")}`, value as Buffer);
      return hash;
    };
    const more = fill(put);
    db.close();
    fs.utimesSync(file, OLD, OLD);
    write(`${path}/meta.json`, JSON.stringify({ title: "Shop", ...meta, ...more }));
  };
  type Put = (value: Buffer | string, key?: string) => Buffer;
  const said = (role: string, ...content: object[]) => JSON.stringify({ role, content });
  const user = (text: string) =>
    said("user", { type: "text", text: `<user_query>${text}</user_query>` });
  const reply = (text: string) =>
    said(
      "assistant",
      { type: "reasoning", text: "hm" },
      { type: "text", text },
      { type: "tool-call", toolName: "Shell", args: { command: "ls" } },
    );
  const meta = {
    createdAtMs: Date.parse(timestamp),
    updatedAtMs: Date.parse(timestamp) + 1000,
    workspacePaths: ["/work/shop"],
  };
  create(`agent-host-daemon/sessions/${id(1)}`, meta, (put) => {
    const kept = put(reply("Two"));
    const archive = put(message([1, put(user("One"))], [1, kept], [2, Buffer.from("summary")]));
    put(Buffer.concat([archive, Buffer.alloc(10)]), "agentHost:archives:000000000000");
    put(kept, "agentHost:prompt:000000000000");
    put(put('{"role":"user","content":"a summary"}'), "agentHost:prompt:000000000001");
    put(put(user("Three")), "agentHost:prompt:000000000002");
    return {};
  });
  // In the other place, the state of the conversation has the lists.
  create(`agent-host/sessions/${id(2)}`, meta, (put) => {
    const archive = put(message([1, put(user("Early"))]));
    const root = put(message([1, put(user("Late"))], [13, archive]));
    return { latestRootBlobIdHex: root.toString("hex") };
  });
  create(`agent-host/sessions/${id(3)}`, meta, () => ({ latestRootBlobIdHex: "" }));

  const before = fs.readdirSync(join(dir, `agent-host/sessions/${id(2)}`));
  const { list, read } = await open("grok", dir);
  expect((await list()).items).toHaveLength(3);
  const whole = await read(1);
  expect(whole).toMatchObject({
    title: "Shop",
    meta: { date: timestamp, directory: "/work/shop" },
  });
  expect(turns(whole)).toBe(
    '## User\n\nOne\n\n## Assistant\n\nTwo\n\n> Shell: {"command":"ls"}\n\n## User\n\nThree',
  );
  expect(turns(await read(2))).toBe("## User\n\nEarly\n\nLate");
  expect(await read(3)).toBeNull();
  // The database has every message many times, so only the messages are kept.
  expect(originals(whole)).toEqual(["meta.json", "session.jsonl"]);
  expect(unpack(whole.files!["original/session.jsonl.zst"]).trim().split("\n")).toHaveLength(4);
  expect(fs.readdirSync(join(dir, `agent-host/sessions/${id(2)}`))).toEqual(before);
});

test("Antigravity: a session has its agents and documents, and not what they worked with", async () => {
  const { dir, write } = directory();
  const step = (n: number, type: string, content: string, extra: object = {}) => ({
    step_index: n,
    type,
    content,
    created_at: timestamp,
    ...extra,
  });
  const file = (n: number, path: string) => `brain/${id(n)}/${path}`;
  const log = ".system_generated/logs/transcript_full.jsonl";
  const ask = (words: string) =>
    `<USER_REQUEST>\n${words}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>time</ADDITIONAL_METADATA>`;
  const long = "a long output\n".repeat(400);
  const records = [
    step(0, "USER_INPUT", ask("Open the shop")),
    step(1, "PLANNER_RESPONSE", "On it.", {
      model: "g1",
      tool_calls: [{ name: "run_command", args: { CommandLine: "ls" } }],
    }),
    step(2, "GENERIC", "secret"),
    step(3, "PLANNER_RESPONSE", "Done."),
    step(3, "PLANNER_RESPONSE", "Done."),
  ];
  write(file(1, log), records);
  write(file(1, ".system_generated/logs/transcript.jsonl"), "short form");
  write(
    file(1, `.system_generated/subagents/${id(2)}.json`),
    JSON.stringify({
      subagentDescriptor: { role: "Door expert", typeName: "research" },
    }),
  );
  write(file(1, ".system_generated/steps/2/output.txt"), long);
  write(file(1, ".system_generated/steps/3/output.txt"), "short");
  write(file(1, "plan.md"), "# Plan");
  write(file(1, "scratch/node_modules/x/index.js"), "code");
  const mail = (from: string, words: string) =>
    `Note\n<SYSTEM_MESSAGE>\n[Message] timestamp=1 sender=${from} priority=high content=${words}\n</SYSTEM_MESSAGE>`;
  write(file(2, log), [
    step(0, "SYSTEM_MESSAGE", mail(id(1), "Look at\nthe door")),
    step(1, "SYSTEM_MESSAGE", mail("task-7", "finished")),
    step(2, "PLANNER_RESPONSE", "It is open."),
  ]);
  write(file(3, "scratch/x"), "empty conversation");
  // A task of the extension `agent-providers`, with an agent that it started.
  write(file(4, log), [step(0, "USER_INPUT", ask("[sowuu:background]\nFind it"))]);
  write(file(4, `.system_generated/subagents/${id(5)}.json`), "{}");
  write(file(5, log), [step(0, "SYSTEM_MESSAGE", mail(id(4), "Find it"))]);
  // The user only talks about one.
  write(file(6, log), [step(0, "USER_INPUT", ask("What does [sowuu:background] mean?"))]);
  const shop = resolve("/work/my shop");
  const db = new DatabaseSync(join(dir, "conversation_summaries.db"));
  db.exec("CREATE TABLE conversation_summaries (conversation_id, title, workspace_uris)");
  db.prepare("INSERT INTO conversation_summaries VALUES (?, ?, ?)").run(
    id(1),
    "Shop day",
    JSON.stringify([pathToFileURL(shop).href]),
  );
  db.close();

  const { list, read } = await open("antigravity", dir);
  const { items, absorbed } = await list();
  expect(items.map((i) => i.id)).toEqual([`laptop/${id(1)}`, `laptop/${id(6)}`]);
  expect(absorbed).toEqual([{ id: `laptop/${id(2)}`, into: `laptop/${id(1)}` }]);
  const whole = await read(1);
  expect(whole).toMatchObject({
    title: "Shop day",
    meta: { date: timestamp, directory: shop, model: "g1", agents: 1 },
  });
  const text =
    '## User\n\nOpen the shop\n\n## Assistant\n\nOn it.\n\n> run_command: {"CommandLine":"ls"}\n\nDone.';
  expect(turns(whole)).toBe(text);
  expect(agents(whole)).toEqual([
    { file: `agents/${id(2)}.md`, title: "Door expert", detail: "research" },
  ]);
  const door = whole.files![`agents/${id(2)}.md`] as string;
  expect(withAgents.said(door)).toBe("## User\n\nLook at\nthe door\n\n## Assistant\n\nIt is open.");
  expect(originals(whole)).toEqual([
    `agents/${id(2)}/session.jsonl`,
    "plan.md",
    "session.jsonl",
    "steps/2/output.txt",
    `subagents/${id(2)}.json`,
  ]);

  // Antigravity can remove the first steps of a long conversation.
  write(file(1, log), [...records.slice(3), step(4, "USER_INPUT", ask("Close it"))]);
  expect((await list()).items[0]!.version).not.toBe(items[0]!.version);
  const later = await read(1, whole);
  expect(turns(later)).toBe(`${text}\n\n## User\n\nClose it`);
  expect(originals(later)).toContain("session-from-3.jsonl");
  expect(originals(later)).not.toContain("session.jsonl");

  // The same can happen to one of its agents. What was stored of it stays.
  write(file(2, log), [step(2, "PLANNER_RESPONSE", "It is open."), step(3, "GENERIC", "x")]);
  await list();
  const shorter = await read(1, whole);
  expect(agents(shorter).map((a) => a.file)).toEqual([
    `agents/${id(2)}.md`,
    `agents/${id(2)}-from-2.md`,
  ]);
  expect(names(shorter.files)).not.toContain(`agents/${id(2)}.md`);
  expect(originals(shorter)).toContain(`agents/${id(2)}/session-from-2.jsonl`);

  // Neither a new title nor a new document changes the transcript.
  const before = (await list()).items[0]!.version;
  write(file(1, "notes.md"), "# Notes");
  const documented = (await list()).items[0]!.version;
  expect(documented).not.toBe(before);
  const again = new DatabaseSync(join(dir, "conversation_summaries.db"));
  again.exec("UPDATE conversation_summaries SET title = 'Another day'");
  again.close();
  expect((await list()).items[0]!.version).not.toBe(documented);
  expect((await read(1)).title).toBe("Another day");
});

test("the newest of two copies of a session counts", async () => {
  const { dir, write } = directory();
  const say = (words: string) => ({
    type: "message",
    timestamp,
    message: { role: "user", content: words },
  });
  const later = new Date(OLD.getTime() + 60_000);
  for (const [source, path] of [
    ["droid", (place: string) => `${place}/${id(1)}.jsonl`],
    ["pi", (place: string) => `${place}/2026_${id(1)}.jsonl`],
  ] as const) {
    for (const [newer, older] of ["ab", "ba"]) {
      write(`${source}${newer}${older}/${path(newer!)}`, [say("One"), say("Two")]);
      write(`${source}${newer}${older}/${path(older!)}`, [say("One")]);
      fs.utimesSync(join(dir, `${source}${newer}${older}`, path(newer!)), later, later);
      const { list, read } = await open(source, join(dir, `${source}${newer}${older}`));
      expect((await list()).items).toHaveLength(1);
      expect(turns(await read(1))).toBe("## User\n\nOne\n\nTwo");
    }
  }
});
