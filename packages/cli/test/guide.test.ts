import { execFile } from "node:child_process";
import * as fs from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { promisify } from "node:util";
import { createClient } from "@sowuu/core/ipc";
import { afterAll, beforeAll, expect, test, vi } from "vite-plus/test";

// Installs every example of docs/extensions.md as a reader would, and checks what the text says.
const REPOSITORY = join(import.meta.dirname, "../../..");
const CLI = join(import.meta.dirname, "../dist/main.mjs");
const dir = fs.mkdtempSync(join(tmpdir(), "sowuu-guide-"));
const home = join(dir, "sowuu");
const root = join(dir, "context");
const bin = join(dir, "bin");
const run = promisify(execFile);
const env = {
  ...process.env,
  SOWUU_HOME: home,
  SOWUU_ACTOR: "tester",
  HOME: dir,
  USERPROFILE: dir,
  PATH: [bin, process.env.PATH].join(delimiter),
};

async function cli(...args: string[]): Promise<string> {
  return (await run(process.execPath, [CLI, ...args], { env, cwd: dir })).stdout.trim();
}
const json = async <T>(...args: string[]) => JSON.parse(await cli("--json", ...args)) as T;
const eventually = <T>(check: () => T | Promise<T>) =>
  vi.waitFor(check, { timeout: 20_000, interval: 100 });

interface Listed {
  uri: string;
  title: string;
  meta: Record<string, unknown>;
}

/** Code blocks with a file name after the language, such as "ts chat/index.ts". */
const guide = fs.readFileSync(join(REPOSITORY, "docs/extensions.md"), "utf8");
const examples = new Map(
  Array.from(guide.matchAll(/^```\w+ (\S+)\r?\n([\s\S]*?)^```/gm), (m) => [m[1]!, m[2]!]),
);

/** The answers of the services that the examples talk to. */
const answers = new Map<string, unknown>();
const requests: string[] = [];
const service = createServer((request, response) => {
  requests.push(`${request.url} ${request.headers.authorization ?? ""}`.trim());
  const answer = answers.get(request.url ?? "");
  response.writeHead(answer ? 200 : 404).end(JSON.stringify(answer ?? null));
});
let url = "";

beforeAll(async () => {
  fs.mkdirSync(bin);
  await new Promise<void>((resolve) => service.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(service.address() as AddressInfo).port}`;
  for (const [file, text] of examples) {
    fs.mkdirSync(dirname(join(dir, "extensions", file)), { recursive: true });
    fs.writeFileSync(join(dir, "extensions", file), text);
  }
  await cli("init", "--root", root, "--name", "Laptop");
});
afterAll(async () => {
  await cli("daemon", "stop");
  service.close();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

test("the first example is the one in examples/ and follows a feed", async () => {
  const example = join(REPOSITORY, "examples/json-feed");
  const read = (file: string) => fs.readFileSync(join(example, file), "utf8");
  expect(examples.get("json-feed/collector.ts")).toBe(
    read("collector.ts").replaceAll("\r\n", "\n"),
  );
  const { sowuu } = JSON.parse(examples.get("json-feed/package.json")!);
  expect(sowuu).toEqual(JSON.parse(read("package.json")).sowuu);

  const item = { id: "https://example.com/1", title: "First", url: "https://example.com/1" };
  answers.set("/feed.json", { items: [{ ...item, content_text: "Hello" }] });
  await cli("ext", "add", example, "--yes");
  await cli("sub", "add", "json-feed/articles", `url=${url}/feed.json`);
  const [article] = await eventually(async () => {
    const list = await json<Listed[]>("ls", "feed");
    expect(list).toHaveLength(1);
    return list;
  });
  expect(article!.uri).toMatch(/^sowuu:\/\/personal\/feed\/[0-9a-f]{16}$/);
  const index = join(root, article!.uri.slice("sowuu://".length), "index.md");
  expect(fs.readFileSync(index, "utf8")).toBe(
    "---\ntitle: First\nrelation: followed\nurl: https://example.com/1\n---\nHello\n",
  );

  answers.set("/feed.json", { items: [{ ...item, content_text: "Changed" }] });
  const [subscription] = await json<{ id: string }[]>("sub", "ls");
  await cli("sub", "run", subscription!.id);
  expect(await cli("read", article!.uri)).toContain("Changed");
});

test("the chat example asks for its token, then reads all pages and only once", async () => {
  await cli("ext", "add", join(dir, "extensions/chat"), "--yes");
  await cli("sub", "add", "chat/messages", `server=${url}`);
  await eventually(async () => {
    expect(await cli("sub", "ls")).toContain("No token. Run `sowuu ext secret chat token`");
  });

  const message = (id: string) => ({
    id,
    edited: "1",
    sent: "2026-01-02T03:04:05Z",
    author: "Ann",
    text: `Text ${id}`,
  });
  answers.set("/messages?after=0", {
    messages: [message("m1")],
    removed: [],
    next: 1,
    more: true,
  });
  answers.set("/messages?after=1", {
    messages: [message("m2")],
    removed: [],
    next: 2,
    more: false,
  });
  answers.set("/messages?after=2", { messages: [], removed: ["m1"], next: 2, more: false });
  const secret = run(process.execPath, [CLI, "ext", "secret", "chat", "token"], { env });
  secret.child.stdin!.end("t0ken\n");
  await secret;

  const subscriptions = await json<{ id: string; extension: string }[]>("sub", "ls");
  const { id } = subscriptions.find((s) => s.extension === "chat")!;
  await cli("sub", "run", id);
  const list = await json<Listed[]>("ls", "chat");
  expect(list.map((m) => m.title).sort()).toEqual(["Ann: Text m1", "Ann: Text m2"]);
  expect(list[0]!.meta).toMatchObject({ date: "2026-01-02T03:04:05Z" });
  expect(requests).toContain("/messages?after=1 Bearer t0ken");
  await cli("sub", "run", id);
  expect(requests.at(-1)).toBe("/messages?after=2 Bearer t0ken");
  expect(await json("read", "sowuu://personal/chat/message/m1")).toMatchObject({
    gone: true,
  });
});

test("the script of the chat example uses its settings and credentials", async () => {
  const script = join(root, "skills/chat/scripts/search.ts");
  const search = (...args: string[]) => cli("run", script, ...args);
  expect(await cli("skills")).toContain("chat\n    Messages from the chat of the user's team.");
  expect(await search("--help")).toContain(
    "--query  string  Words that a message contains (required)",
  );
  await expect(search()).rejects.toThrow('"query" is required');
  await expect(search("--query", "invoice")).rejects.toThrow(
    "Not logged in. Run `sowuu ext secret",
  );
  expect(await cli("status")).toContain("Not logged in. Run `sowuu ext secret");
  await search("--help");
  expect(await cli("status")).toContain("Not logged in. Run `sowuu ext secret");

  const secret = run(process.execPath, [CLI, "ext", "secret", "chat", "server"], { env });
  secret.child.stdin!.end(`${url}\n`);
  await secret;
  await cli("ext", "set", "chat", "most=2");
  const found = { sent: "2026-01-02", author: "Ann", text: "The invoice — 发票" };
  answers.set("/search?query=%E5%8F%91%E7%A5%A8&most=2", { messages: [found] });
  const printed = await search("--query", "发票");
  expect(printed).toBe("- 2026-01-02 **Ann**: The invoice — 发票");
  expect(printed).not.toContain("t0ken");
  expect(await cli("--json", "status")).not.toMatch(/Not logged in|t0ken/);
  expect(requests.at(-1)).toBe("/search?query=%E5%8F%91%E7%A5%A8&most=2 Bearer t0ken");

  // Relative to whoever runs it, and not to the script or the background process.
  expect(await search("--query", "发票", "--out", "./found.md")).toContain("Wrote 1 messages");
  expect(fs.readFileSync(join(dir, "found.md"), "utf8")).toBe(`${printed}\n`);
  await expect(search("--query", "gone")).rejects.toThrow("The chat server answered 404");
});

test("the transcripts example notices a new file on this device", async () => {
  fs.mkdirSync(join(dir, "Transcripts"));
  await cli("ext", "add", join(dir, "extensions/transcripts"), "--yes");
  await cli("sub", "add", "transcripts/files");
  // The interval is ten minutes, so only the watcher can explain a quick arrival.
  await eventually(async () => {
    const subscriptions = await json<{ extension: string; state: { lastRun: number | null } }[]>(
      "sub",
      "ls",
    );
    expect(subscriptions.find((s) => s.extension === "transcripts")!.state.lastRun).not.toBeNull();
  });
  fs.writeFileSync(join(dir, "Transcripts/Call.txt"), "We agreed on Friday.");
  await eventually(async () => {
    const [file] = await json<Listed[]>("ls", "transcript");
    expect(file).toMatchObject({ title: "Call.txt" });
    expect(file!.uri).toMatch(/^sowuu:\/\/personal\/transcript\/laptop\/[0-9a-f]{16}$/);
  });
});

test("the bookmarks example has actions, a processor and pages that compile", async () => {
  await cli("ext", "add", join(dir, "extensions/bookmarks"), "--yes");
  const script = (name: string, ...args: string[]) =>
    cli("run", join(root, `skills/bookmarks/scripts/${name}.ts`), ...args);
  await expect(script("add")).rejects.toThrow('"url" is required');
  const bookmark = await script("add", "--url", "https://example.com", "--tags", "a,b");
  expect(await json("read", bookmark)).toMatchObject({
    title: "https://example.com",
    meta: { status: "open", tags: ["a", "b"] },
  });
  const { uri } = await json<Listed>("read", bookmark);
  const list = "sowuu://personal/reading-list/open";
  await eventually(async () => expect(await cli("read", list)).toContain(uri));

  // The buttons of the app follow the same rules.
  const client = createClient(home);
  const press = (action: string, input = {}) => client.act({ target: uri, action, input });
  await press("comment", { text: "Good" });
  expect(await cli("read", bookmark)).toContain("user: Good");
  expect(await script("finish", "--bookmark", bookmark)).toContain("Marked as read");
  const refusal = 'is not possible while status is "done"';
  await expect(script("finish", "--bookmark", bookmark)).rejects.toThrow(`This ${refusal}`);
  await expect(press("finish")).rejects.toThrow(`"Mark as read" ${refusal}`);
  await eventually(async () => expect(await cli("read", list)).toContain("Reading list (0)"));

  const page = await client.extensionUi({ id: "bookmarks" });
  expect(page).toContain("Nothing to read");
  const info = async () => (await client.listExtensions()).find((e) => e.id === "bookmarks");
  expect((await info())?.translations.zh).toMatchObject({ Bookmarks: "书签" });

  // The author hears of a mistake in a page at once.
  fs.appendFileSync(join(dir, "extensions/bookmarks/ui.ts"), "const = 1;");
  await expect(cli("ext", "reload", "bookmarks")).rejects.toThrow("does not compile");
  expect(await info()).toMatchObject({ state: "failed" });
});

test.skipIf(process.platform === "win32")(
  "the follow-ups example gives its task to the agent of the user",
  async () => {
    const program = (name: string, text: string) =>
      fs.writeFileSync(join(bin, name), text, { mode: 0o755 });
    program("sowuu", `#!/bin/sh\nexec "${process.execPath}" "${CLI}" "$@"\n`);
    await cli(
      "ext",
      "set",
      "agent-providers",
      "agent=claude-code",
      `program=${join(bin, "claude")}`,
    );
    await cli("ext", "add", join(dir, "extensions/follow-ups"), "--yes");
    const client = createClient(home);
    const trouble = async () => JSON.stringify(await client.status());
    await eventually(async () => expect(await trouble()).toContain("Claude Code"));

    program(
      "claude",
      `#!${process.execPath}
const task = require("fs").readFileSync(0, "utf8").trim().split("\\n").at(-1);
console.log(JSON.stringify({ is_error: false, result: process.cwd() + ": " + task }));`,
    );
    await cli("ext", "reload", "follow-ups");
    await eventually(async () => {
      const text = await cli("read", "sowuu://personal/follow-up/today");
      expect(text).toContain(`${fs.realpathSync(root)}: Which notes in personal/note need`);
    });
  },
);
