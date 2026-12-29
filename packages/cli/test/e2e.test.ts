import { execFile, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import type { Core } from "@sowuu/core";
import { serve } from "@sowuu/core/ipc";
import { afterAll, beforeAll, expect, test, vi } from "vite-plus/test";

// Real processes, real sockets, real files: what a user has after installing the package.
const CLI = join(import.meta.dirname, "../dist/main.mjs");
const dir = fs.mkdtempSync(join(tmpdir(), "sowuu-e2e-"));
const run = promisify(execFile);

class Device {
  readonly home: string;
  readonly root: string;
  readonly sessions: string;
  constructor(name: string) {
    this.sessions = join(dir, name, "codex/sessions");
    this.home = join(dir, name, "home");
    this.root = join(dir, name, "context");
  }
  get env() {
    // Never the sessions of whoever runs the tests.
    const { sessions } = this;
    return {
      ...process.env,
      SOWUU_HOME: this.home,
      SOWUU_ACTOR: "tester",
      CODEX_HOME: dirname(sessions),
    };
  }
  cli(...args: string[]): Promise<string> {
    return this.type("", ...args);
  }
  async type(input: string, ...args: string[]): Promise<string> {
    const running = run(process.execPath, [CLI, ...args], { env: this.env });
    running.child.stdin!.on("error", () => {}).end(input);
    return (await running).stdout.trim();
  }
  async json<T>(...args: string[]): Promise<T> {
    return JSON.parse(await this.cli("--json", ...args)) as T;
  }
  write(file: string, content: string): void {
    fs.mkdirSync(dirname(join(this.root, file)), { recursive: true });
    fs.writeFileSync(join(this.root, file), content);
  }
  read(file: string): string | null {
    const path = join(this.root, file);
    return fs.existsSync(path) ? fs.readFileSync(path, "utf8") : null;
  }
}

const laptop = new Device("laptop");
const devbox = new Device("devbox");
let server: ChildProcess;
let port = 0;
let token = "";

async function startServer(): Promise<void> {
  const args = [CLI, "server", "--data", join(dir, "server"), "--port", String(port)];
  server = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "inherit"] });
  let output = "";
  for await (const chunk of server.stdout!) {
    output += String(chunk);
    const match = /127\.0\.0\.1:(\d+)[\s\S]*space: (\S+)\n/.exec(output);
    if (!match) continue;
    [port, token] = [Number(match[1]), match[2] as string];
    return;
  }
  throw new Error(`The server did not start: ${output}`);
}

const eventually = (check: () => void | Promise<void>) =>
  vi.waitFor(check, { timeout: 20_000, interval: 100 });

beforeAll(async () => {
  await startServer();
  await laptop.cli("init", "--root", laptop.root, "--name", "Laptop");
  await laptop.cli("connect", `http://127.0.0.1:${port}`, "--token", token);
  const { invite } = await laptop.json<{ invite: string }>("invite");
  // Not as an argument, which other users of the computer could see.
  await devbox.type(`${invite}\n`, "join", "--root", devbox.root, "--name", "Dev Box");
});

afterAll(async () => {
  server.kill();
  await Promise.all([laptop, devbox].map((device) => device.cli("daemon", "stop")));
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

test("files written on one device appear on the other, both ways", async () => {
  laptop.write("personal/note/plan/index.md", "# Plan\n\nfrom the laptop\n");
  await eventually(() => {
    expect(devbox.read("personal/note/plan/index.md")).toContain("from the laptop");
  });
  devbox.write("personal/note/reply/index.md", "# Reply\n\nsee sowuu://personal/note/plan\n");
  await eventually(() => {
    expect(laptop.read("personal/note/LIST.md")).toContain("[Reply](reply/index.md)");
  });
  expect(await laptop.cli("read", "sowuu://personal/note/plan")).toContain(
    "referred to by: sowuu://personal/note/reply Reply",
  );
  expect(await devbox.cli("search", "laptop")).toContain("sowuu://personal/note/plan");
});

test("work continues offline, survives a killed process and arrives later", async () => {
  server.kill();
  laptop.write("personal/note/offline/index.md", "# Written offline\n");
  await eventually(async () => {
    const status = await laptop.json<{ spaces: { state: string; unsent: number }[] }>("status");
    expect(status.spaces[0]).toMatchObject({ state: "offline", unsent: 1 });
  });
  const pid = (await laptop.json<{ pid: number }>("status")).pid;
  process.kill(pid, "SIGKILL");
  laptop.write("personal/note/later/index.md", "# Written while nothing was running\n");
  await laptop.cli("status");
  await startServer();
  await eventually(() => {
    expect(devbox.read("personal/note/offline/index.md")).toContain("offline");
    expect(devbox.read("personal/note/later/index.md")).toContain("nothing was running");
  });
});

test("collected content is cleared on all devices, and a deleted item stays away until wanted", async () => {
  const { sessions } = laptop;
  const write = (n: number) => {
    const id = `00000000-0000-4000-8000-00000000000${n}`;
    const say = (role: string, text: string) =>
      JSON.stringify({
        timestamp: "2026-12-01T10:00:00.000Z",
        type: "response_item",
        payload: { type: "message", role, content: [{ type: "text", text }] },
      });
    const text = [say("user", `Question ${n}`), say("assistant", `Answer ${n}`)].join("\n");
    fs.mkdirSync(sessions, { recursive: true });
    fs.writeFileSync(join(sessions, `rollout-${id}.jsonl`), text);
    fs.utimesSync(join(sessions, `rollout-${id}.jsonl`), 1_700_000_000, 1_700_000_000);
    return `sowuu://personal/agent-session/codex/laptop/${id}`;
  };
  const [first, ...others] = [write(1), write(2), write(3)];
  const add = () => laptop.json<{ id: string }>("sub", "add", "agent-sessions/codex");
  const listed = async (device: Device) =>
    (await device.json<{ uri: string }[]>("ls", "agent-session/codex")).map((r) => r.uri).sort();
  const { id } = await add();
  await eventually(async () => expect(await listed(devbox)).toEqual([first, ...others]));

  expect(await laptop.cli("rm", first!)).toContain("Undo it with");
  await expect(laptop.cli("rm", first!)).rejects.toThrow("No resource at");
  await expect(laptop.cli("sub", "rm", id, "--clear")).rejects.toThrow("Pass --yes");
  await eventually(async () => expect(await listed(devbox)).toEqual(others));
  expect(await laptop.cli("sub", "rm", id)).toBe("");
  // The subscription is gone already, and the content is cleared later, on the other device.
  expect(await devbox.cli("clear", "agent-session/codex", "--yes")).toBe("Deleted 2 resources");
  await eventually(async () => expect(await listed(laptop)).toEqual([]));
  await eventually(() =>
    expect(fs.existsSync(join(laptop.root, "personal/agent-session"))).toBe(false),
  );
  expect(await devbox.cli("clear", "agent-session/codex")).toContain("No source brought in");
  const deleted = await devbox.json<{ items: { uri: string }[]; waiting: number }>(
    "ls",
    "--deleted",
  );
  expect(deleted.items.map((r) => r.uri)).toContain(first);
  expect(deleted.waiting).toBe(2);

  const again = await add();
  await eventually(async () => expect(await listed(devbox)).toEqual(others));
  await laptop.cli("undelete", first!);
  await eventually(async () => expect(await listed(devbox)).toEqual([first, ...others]));
  await expect(laptop.cli("undelete", first!)).rejects.toThrow("Nothing was deleted");
  expect(await laptop.cli("sub", "rm", again.id, "--clear", "--yes")).toBe(
    "Unsubscribed. Deleted 3 resources",
  );
  await eventually(async () => expect(await listed(devbox)).toEqual([]));
  expect(await laptop.cli("storage")).toMatch(/files in[^]*on http:.*deletes in a day/);
});

test("many resources are narrowed down, deleted and brought back through a pipe", async () => {
  for (let n = 0; n < 12; n++) {
    const place = n % 3 === 0 ? "shop" : "home";
    laptop.write(
      `personal/memo/m${n}/index.md`,
      `---\nplace: ${place}\n---\n# Memo ${n}\n\nzebra\n`,
    );
  }
  await laptop.cli("scan");
  const some = ["memo", "--where", "place=home"];
  expect(await laptop.json<object[]>("ls", ...some)).toHaveLength(8);
  const found = await laptop.cli("search", "zebra", "--in", ...some, "--limit", "3");
  expect(found.match(/^sowuu:/gm)).toHaveLength(3);

  expect(await laptop.json<object[]>("ls", ...some, "--until", "2020-01-01")).toEqual([]);
  expect(await laptop.json<object[]>("ls", ...some, "--since", "2020-01-01")).toHaveLength(8);
  await expect(laptop.cli("ls", "memo", "--since", "soon")).rejects.toThrow("Write a date like");

  const list = await laptop.cli("ls", ...some);
  expect(await laptop.type(list, "rm", "-")).toContain("Deleted 8 resources");
  expect(await laptop.json<object[]>("ls", "memo")).toHaveLength(4);
  const deleted = await laptop.cli("ls", "--deleted", "memo", "--limit", "2");
  expect(await laptop.type(deleted, "undelete", "-")).toBe("2 resources restored.");
  expect(await laptop.cli("undelete", "personal/memo")).toBe("6 resources restored.");
  expect(await laptop.json<object[]>("ls", ...some)).toHaveLength(8);
  expect(await laptop.type("nothing here\n", "rm", "-")).toBe("Nothing to delete");

  // What somebody wrote cannot pass for an address in what goes through the pipe.
  const other = "sowuu://personal/memo/m1";
  const title = JSON.stringify(`Trap\n${other}  Memo 1`);
  laptop.write("personal/trap/t/index.md", `---\ntitle: ${title}\n---\nyak\n${other}\n`);
  await laptop.cli("scan");
  const traps = await laptop.cli("search", "yak", "--in", "trap");
  expect(await laptop.type(traps, "rm", "-")).toContain("Undo it with");
  expect(await laptop.json<object[]>("ls", "memo")).toHaveLength(12);

  // Without a type, the other options narrow down everything.
  expect(await laptop.cli("ls", "--where", "place=shop")).toMatch(/^sowuu:.*\n(sowuu:.*\n?){3}$/);
  await expect(laptop.cli("ls", "--deleted", "--where", "place=shop")).rejects.toThrow(
    "--deleted takes no other filter",
  );
});

test("an agent without file access works through MCP", async () => {
  const child = spawn(process.execPath, [CLI, "mcp"], {
    env: devbox.env,
    stdio: ["pipe", "pipe", "inherit"],
  });
  const answers = new Map<number, { result: { content: { text: string }[]; isError?: boolean } }>();
  let buffer = "";
  child.stdout.on("data", (chunk: Buffer) => {
    const lines = (buffer + chunk.toString()).split("\n");
    buffer = lines.pop() as string;
    for (const line of lines) {
      const message = JSON.parse(line);
      if (message.id) answers.set(message.id, message);
    }
  });
  let id = 0;
  const request = async (method: string, params: object) => {
    const mine = ++id;
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: mine, method, params })}\n`);
    await eventually(() => expect(answers.has(mine)).toBe(true));
    return answers.get(mine)!.result;
  };
  const tool = async (name: string, args: object) =>
    (await request("tools/call", { name, arguments: args })).content[0]!.text;
  await request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test-agent", version: "1" },
  });
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);

  expect(await tool("overview", {})).toContain("sowuu://personal/note (4)");
  expect(await tool("search", { query: "laptop" })).toContain("sowuu://personal/note/plan");
  expect(await tool("read", { uri: "sowuu://personal/note/plan" })).toContain("from the laptop");
  await tool("write", { uri: "sowuu://personal/note/mcp", content: "# By an agent\n" });
  await eventually(() =>
    expect(laptop.read("personal/note/mcp/index.md")).toContain("By an agent"),
  );
  expect(await devbox.cli("history", "sowuu://personal/note/mcp")).toContain("test-agent");
  child.kill();
});

test("status counts refused resources by reason and keeps the details in JSON", async () => {
  const device = new Device("reader");
  fs.mkdirSync(device.home, { recursive: true });
  const status = await laptop.json<ReturnType<Core["status"]>>("status");
  const rejected = [
    { resource: "opaque-1", message: "Update this device." },
    { resource: "opaque-2", message: "Invalid change." },
    { resource: "opaque-3", message: "Update this device." },
  ];
  status.spaces[0]!.rejected = rejected;
  const core = { home: device.home, status: () => status } as Core;
  const ipc = await serve(core, () => {});
  try {
    expect(await device.json("status")).toMatchObject({ spaces: [{ rejected }] });
    const text = await device.cli("status");
    expect(text).not.toContain("opaque-");
    expect(text.match(/.*Update this device./g)).toEqual([
      "  Refused changes to 2 resources: Update this device.",
    ]);
    expect(text).toContain("Refused changes to 1 resource: Invalid change.");
  } finally {
    await new Promise((resolve) => ipc.close(resolve));
  }
});

test("connect accepts an existing token beginning with -V and -V still prints the version", async () => {
  const other = new Device("legacy");
  await other.cli("init", "--root", other.root, "--name", "Legacy");
  const file = join(dir, "server/access-token");
  const saved = fs.readFileSync(file);
  try {
    fs.writeFileSync(file, "-Vabc");
    const version = await other.cli("-V");
    expect(version).toBe(await other.cli("--version"));
    const result = await other.cli("connect", `http://127.0.0.1:${port}`, "--token", "-Vabc");
    expect(result).not.toBe(version);
    expect(await other.cli("invite")).toMatch(/^sowuu-invite-/);
  } finally {
    fs.writeFileSync(file, saved);
    await other.cli("daemon", "stop");
  }
});
