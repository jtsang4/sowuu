import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import { dirname, join } from "node:path";
import { prepareAgentHome, programOf, removeLogin, sandboxProfile } from "./login.ts";
import type { Choice } from "./login.ts";

/** An agent that plays a role and is no part of the story: the person, or the judge. */
export interface Task {
  choice: Choice;
  system: string;
  prompt: string;
  /** JSON Schema of the answer. Every property has to be required, because Codex refuses others. */
  schema: object;
  /** The address of a server with its tools. Without one, it has those of an ordinary agent. */
  tools?: string;
  /** A directory that it may read, in which it works. */
  directory?: string;
  minutes: number;
}

export interface Answer<T> {
  value: T;
  /** Everything that it said and did, as its program writes it. */
  log: string;
  milliseconds: number;
}

/** It cannot go on for now, such as at a limit of the account. The run can continue later. */
export class Interrupted extends Error {}

export const isInterruption = (text: string): boolean =>
  /hit your .*limit|usage limit|rate.?limit|overloaded|failed to authenticate|not logged in|log in again|ENOTFOUND|ECONNRE|connection error|API Error: 5\d\d/i.test(
    text,
  );

const BASE = "/private/tmp/o";
const working = new Map<ChildProcess, string>();

/** What is left of a program that was killed and could not clear up. The name holds the number of its process. */
export function clearLeftovers(): void {
  for (const name of fs.readdirSync(dirname(BASE))) {
    const pid = Number(/^o(\d+)-\w{6}$/.exec(name)?.[1]);
    if (!pid || isRunning(pid)) continue;
    fs.rmSync(join(dirname(BASE), name), { recursive: true, force: true });
  }
}

function isRunning(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

/** When somebody stops this program. */
export function abandonOutside(): void {
  for (const [child, root] of working) {
    child.kill("SIGKILL");
    removeLogin(join(root, "home"));
    fs.rmSync(root, { recursive: true, force: true });
  }
}

export async function askOutside<T>(task: Task): Promise<Answer<T>> {
  const began = Date.now();
  const root = fs.mkdtempSync(`${BASE}${process.pid}-`);
  const home = join(root, "home");
  fs.mkdirSync(home);
  try {
    const env = prepareAgentHome(home);
    const profile = join(root, "profile");
    const read = task.directory ? [task.directory] : [];
    fs.writeFileSync(profile, sandboxProfile({ read, write: [root] }));
    const schema = join(root, "schema.json");
    fs.writeFileSync(schema, JSON.stringify(task.schema));
    const args = task.choice.kind === "claude" ? claudeArgs(task) : codexArgs(task, schema);
    const prompt =
      task.choice.kind === "claude" ? task.prompt : `${task.system}\n\n---\n\n${task.prompt}`;
    const child = spawn(
      "/usr/bin/sandbox-exec",
      ["-f", profile, programOf(task.choice.kind), ...args],
      {
        cwd: task.directory ?? home,
        env: {
          ...env,
          PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
          USER: process.env.USER ?? "",
          TERM: "dumb",
          LANG: "en_US.UTF-8",
          TMPDIR: root,
          CLAUDE_CODE_TMPDIR: root,
          MCP_TOOL_TIMEOUT: String(20 * 60_000),
        },
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    working.set(child, root);
    child.once("close", () => working.delete(child));
    let out = "";
    let log = "";
    child.stdout.setEncoding("utf8").on("data", (data: string) => (out += data));
    child.stderr.setEncoding("utf8").on("data", (data: string) => (log += data));
    child.stdin.on("error", () => {}).end(prompt);
    let isLate = false;
    const timer = setTimeout(() => {
      isLate = true;
      child.kill("SIGTERM");
    }, task.minutes * 60_000);
    const code = await new Promise<number | null>((resolve, reject) =>
      child.once("error", reject).once("close", resolve),
    );
    clearTimeout(timer);
    if (isLate) throw new Error(`${task.choice.model} took longer than ${task.minutes} minutes`);
    const text = task.choice.kind === "claude" ? claudeAnswer(out) : codexAnswer(out);
    if (code !== 0 || text === null) {
      const reason = `${claudeError(out) ?? ""}\n${log || out.slice(-600)}`.trim();
      if (isInterruption(reason)) throw new Interrupted(reason);
      throw new Error(`${task.choice.model} gave no answer: ${reason}`);
    }
    return {
      value: JSON.parse(text) as T,
      log: out,
      milliseconds: Date.now() - began,
    };
  } finally {
    removeLogin(home);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

function claudeArgs({ choice, system, schema, tools }: Task): string[] {
  const servers = tools ? { me: { type: "http", url: tools } } : {};
  return [
    "-p",
    "--model",
    choice.model,
    "--system-prompt",
    system,
    "--json-schema",
    JSON.stringify(schema),
    "--strict-mcp-config",
    "--mcp-config",
    JSON.stringify({ mcpServers: servers }),
    "--no-session-persistence",
    "--dangerously-skip-permissions",
    "--output-format",
    "stream-json",
    "--verbose",
    // The person has only what the story gives them.
    ...(tools ? ["--tools", ""] : []),
  ];
}

function codexArgs({ choice, tools }: Task, schema: string): string[] {
  return [
    "exec",
    "--model",
    choice.model,
    "--json",
    "--ephemeral",
    "--skip-git-repo-check",
    "--dangerously-bypass-approvals-and-sandbox",
    "--output-schema",
    schema,
    ...(tools ? ["-c", `mcp_servers.me.url=${JSON.stringify(tools)}`] : []),
    "-",
  ];
}

const eventsIn = (out: string): Record<string, unknown>[] =>
  out.split("\n").flatMap((line) => {
    try {
      return [JSON.parse(line) as Record<string, unknown>];
    } catch {
      return [];
    }
  });

function claudeAnswer(out: string): string | null {
  const result = eventsIn(out).findLast(({ type }) => type === "result");
  return result?.structured_output ? JSON.stringify(result.structured_output) : null;
}
function claudeError(out: string): string | null {
  const result = eventsIn(out).findLast(({ type }) => type === "result");
  return typeof result?.result === "string" ? result.result : null;
}

function codexAnswer(out: string): string | null {
  const items = eventsIn(out).map(({ item }) => item as { type?: string; text?: string });
  return items.findLast((item) => item?.type === "agent_message")?.text ?? null;
}
