import { execFile, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import { join } from "node:path";
import { client, EFFORT, redact, sandboxProfile } from "./login.ts";
import type { Choice } from "./login.ts";
import { withTools } from "./tools.ts";
import type { Tool } from "./tools.ts";

export interface Task {
  choice: Choice;
  system: string;
  prompt: string;
  schema: object;
  tools?: string;
  /** Only the judge has a directory of evidence. */
  directory?: string;
  minutes: number;
}

export interface Answer<T> {
  value: T;
  log: string;
  milliseconds: number;
}

export class Interrupted extends Error {}

export const isInterruption = (text: string): boolean =>
  /hit your .*limit|usage limit|rate.?limit|overloaded|failed to authenticate|not logged in|log in again|refresh.token|ENOTFOUND|ECONNRE|connection error|API Error: 5\d\d/i.test(
    text,
  );

const working = new Map<ChildProcess, string>();

export function abandonOutside(): void {
  for (const [child, root] of working) {
    child.kill("SIGKILL");
    fs.rmSync(root, { recursive: true, force: true });
  }
}

/** A new process, with no inherited descriptors, client environment, or access to the client directory. */
export function terminal(
  cwd: string,
  env: Record<string, string>,
  profile: string,
  started?: (pid: number) => void,
): Tool {
  return {
    description: `Run a shell command on this computer. Each call starts in ${cwd}.`,
    input: { command: "The shell command" },
    run: ({ command = "" }) =>
      new Promise((resolve) => {
        const child = execFile(
          "/usr/bin/sandbox-exec",
          ["-p", profile, "/bin/bash", "--noprofile", "--norc", "-c", command],
          { cwd, env, timeout: 120_000, killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024 },
          (error, out, log) => {
            const text = [out, log, error && `Exit ${error.code ?? error.signal}`]
              .filter(Boolean)
              .join("\n");
            resolve(text.length > 48000 ? `${text.slice(0, 48000)}\n… (cut)` : text || "Done.");
          },
        );
        child.stdin?.end();
        if (child.pid) started?.(child.pid);
      }),
  };
}

/** Only fixed switches cross from the harness into the program with the login. */
export async function askClient({
  choice,
  system,
  prompt,
  schema,
  tools,
  minutes,
  turns,
  signal,
  workerHome,
  limited,
}: Omit<Task, "schema"> & {
  schema?: object;
  turns?: number;
  signal?: AbortSignal;
  workerHome?: string;
  limited?: boolean;
}) {
  const root = fs.mkdtempSync("/private/tmp/o-");
  try {
    const { command, env, profile } = client(choice, root);
    const claude = choice.kind === "claude";
    if (workerHome) copyInstructions(workerHome, root, claude);
    const file = join(root, "schema.json");
    if (schema) fs.writeFileSync(file, JSON.stringify(schema));
    const args = claude
      ? [
          "-p",
          "--model",
          choice.model,
          ...(workerHome || limited
            ? ["--append-system-prompt", system]
            : ["--system-prompt", system, "--disable-slash-commands"]),
          ...(limited ? ["--disable-slash-commands"] : []),
          "--effort",
          EFFORT,
          "--settings",
          JSON.stringify({ disableAllHooks: true }),
          "--setting-sources",
          workerHome ? "user" : "",
          "--tools",
          workerHome ? "Skill" : "",
          "--strict-mcp-config",
          "--mcp-config",
          JSON.stringify({ mcpServers: tools ? { me: { type: "http", url: tools } } : {} }),
          "--no-session-persistence",
          "--dangerously-skip-permissions",
          "--output-format",
          "stream-json",
          "--verbose",
          "--max-turns",
          String(turns ?? 100),
          ...(schema ? ["--json-schema", JSON.stringify(schema)] : []),
        ]
      : [
          "exec",
          "--model",
          choice.model,
          "--json",
          "--ephemeral",
          "--skip-git-repo-check",
          "--sandbox",
          "read-only",
          "--effort",
          EFFORT,
          "--web-search",
          "disabled",
          "--no-subagents",
          ...[
            "omit_skill_descriptions",
            "skill_search",
            "image_generation",
            "apps",
            "plugins",
            "view_image",
            "shell_tool",
            "unified_exec",
            "browser_use",
            "computer_use",
            "hooks",
          ].flatMap((feature) => ["--disable", feature]),
          ...(schema ? ["--output-schema", file] : []),
          ...(tools
            ? [
                "-c",
                `mcp_servers.me.url=${JSON.stringify(tools)}`,
                "-c",
                'mcp_servers.me.default_tools_approval_mode="approve"',
                "-c",
                'approval_policy="never"',
              ]
            : []),
          "-",
        ];
    const child = spawn("/usr/bin/sandbox-exec", ["-p", profile, command, ...args], {
      cwd: root,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    working.set(child, root);
    let out = "",
      log = "";
    child.stdout.setEncoding("utf8").on("data", (data: string) => (out += data));
    child.stderr.setEncoding("utf8").on("data", (data: string) => (log += data));
    child.stdin.on("error", () => {}).end(claude ? prompt : `${system}\n\n---\n\n${prompt}`);
    let isLate = false;
    const stop = () => {
      isLate = true;
      child.kill("SIGKILL");
    };
    const timer = setTimeout(stop, minutes * 60_000);
    signal?.addEventListener("abort", stop);
    try {
      const status = await new Promise<number | null>((resolve, reject) =>
        child.once("error", reject).once("close", resolve),
      );
      const events = out.split("\n").flatMap((line) => {
        try {
          return [
            JSON.parse(line) as {
              type: string;
              result?: string;
              structured_output?: unknown;
              item?: { type: string; text: string };
            },
          ];
        } catch {
          return [];
        }
      });
      const result = events.findLast((event) => event.type === "result");
      const answer = claude
        ? result?.result
        : events.findLast((event) => event.item?.type === "agent_message")?.item?.text;
      const text = schema && claude ? JSON.stringify(result?.structured_output) : answer;
      isLate ||= out.includes('"subtype":"error_max_turns"');
      return { out: redact(out), log: redact(log), code: status ?? 1, isLate, text, answer };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      working.delete(child);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

export async function askOutside<T>(task: Task): Promise<Answer<T>> {
  const began = Date.now();
  const directory = task.directory;
  const call = (tools?: string) => askClient({ ...task, tools });
  const { out, log, isLate, code, text, answer } = directory
    ? await withTools(
        {
          shell: terminal(
            directory,
            { HOME: directory, PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8" },
            sandboxProfile({ read: [directory], write: [] }),
          ),
        },
        call,
      )
    : await call(task.tools);
  if (isLate)
    throw new Error(
      `${task.choice.model} took longer than ${task.minutes} minutes or ran out of turns`,
    );
  if (code !== 0 || !text) {
    const reason = redact([answer, log || out.slice(-600)].filter(Boolean).join("\n"));
    if (isInterruption(reason)) throw new Interrupted(reason);
    throw new Error(`${task.choice.model} gave no answer: ${reason}`);
  }
  return { value: JSON.parse(text) as T, log: out, milliseconds: Date.now() - began };
}

/** Load the person's own instructions on every fresh call. Only ordinary files enter the client. */
export function copyInstructions(home: string, root: string, claude: boolean) {
  const dir = claude ? ".claude" : ".codex";
  const from = join(home, dir);
  const to = join(root, dir);
  const realDir = (path: string) => fs.lstatSync(path, { throwIfNoEntry: false })?.isDirectory();
  if (!realDir(from)) return;
  const copy = (name: string) => {
    const file = join(from, name);
    if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return;
    const target = join(to, name);
    fs.mkdirSync(join(target, ".."), { recursive: true });
    fs.copyFileSync(file, target);
  };
  copy(claude ? "CLAUDE.md" : "AGENTS.md");
  const skills = join(from, "skills");
  if (!realDir(skills)) return;
  for (const entry of fs.readdirSync(skills, { withFileTypes: true })) {
    if (entry.isDirectory()) copy(join("skills", entry.name, "SKILL.md"));
  }
}

export interface Access {
  names: string[];
  writable?: string;
  readDeny: string[];
  editDeny: string[];
  shell?: { allow: string[]; deny: string[] };
}

/** Command rules cover a single program and a literal prefix of its arguments. */
function permitted(command: string, { allow, deny }: NonNullable<Access["shell"]>) {
  if (!allow.length && !deny.length) return true;
  if (!/^[\w-]+(?: +[\w./:@%+=,-]+)*$/.test(command)) return false;
  const line = command.replace(/ +/g, " ");
  const matches = (rule: string) => {
    const prefix = rule.replace(/[ :]\*$/, "");
    return rule === "*" || line === prefix || (prefix !== rule && line.startsWith(prefix + " "));
  };
  return (!allow.length || allow.some(matches)) && !deny.some(matches);
}

/** File access narrows the world's sandbox, including when cwd is outside the home. */
export function fileTools(
  cwd: string,
  home: string,
  sandbox: string,
  access: Access,
  shell?: Tool,
): Record<string, Tool> {
  const bin = join(home, "../bin"),
    program = join(home, "../lib/files.mjs");
  const { writable, readDeny, editDeny } = access;
  const dir = writable && join(cwd, writable);
  const profile =
    sandbox +
    "\n(deny network*)\n" +
    (dir
      ? `(deny file-write* (require-not (subpath ${JSON.stringify(dir)})))`
      : "(deny file-write*)");
  const files = terminal(cwd, { PATH: bin, HOME: cwd }, profile);
  const offered: Record<string, Tool> = {};
  const tool = (name: string, description: string, input: Tool["input"]) => {
    if (!access.names.includes(name)) return;
    const method = name.toLowerCase();
    offered[method] = {
      description: `${description} in ${cwd}.` + (dir ? ` Only ${dir} permits edits.` : ""),
      input,
      run: (args) => {
        const data = Buffer.from(JSON.stringify({ args, writable, readDeny, editDeny })).toString(
          "base64",
        );
        return files.run({ command: `node '${program}' ${method} ${data}` });
      },
    };
  };
  const path = "File path",
    text = "New text";
  tool("Read", "Read a file", { path });
  tool("Glob", "List matching files", { pattern: "Relative glob pattern" });
  tool("Grep", "Search files", { pattern: "Regular expression" });
  if (writable) {
    tool("Write", "Write an entire file", { path, text });
    tool("Edit", "Replace one exact match", { path, before: "Old text", text });
  }
  const rules = access.shell;
  if (rules && shell)
    offered.shell = {
      ...shell,
      run: async (args) =>
        permitted(args.command ?? "", rules)
          ? shell.run(args)
          : "Permission denied for this command.",
    };
  return offered;
}
