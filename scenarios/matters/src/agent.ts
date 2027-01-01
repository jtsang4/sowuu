import { execFile, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import { join } from "node:path";
import { client, redact } from "../../src/login.ts";
import type { Choice } from "../../src/login.ts";
import { copyInstructions, Interrupted, isInterruption } from "../../src/outside.ts";
import { transcriptOf } from "../../src/records.ts";
import { withTools } from "../../src/tools.ts";
import type { Tool } from "../../src/tools.ts";
import type { CommandRecord, TokenUsage } from "./types.ts";
import { scrubComputer } from "./world.ts";
import type { MatterWorld } from "./world.ts";

const activeChildren = new Map<ChildProcess, string>();

export function abandonActiveAgents(): void {
  for (const [child, root] of activeChildren) {
    child.kill("SIGKILL");
    fs.rmSync(root, { recursive: true, force: true });
  }
  activeChildren.clear();
}

export interface ClientCallResult {
  answer: string;
  structured: unknown;
  rawOut: string;
  rawLog: string;
  exitCode: number;
  isLate: boolean;
  durationMs: number;
  turns: number;
  costUsd: number | null;
  costSource: "reported" | "estimated" | "unknown";
  usage: TokenUsage | null;
  extraToolChars: number;
}

export interface ClientCallOptions {
  choice: Choice;
  effort: string;
  system: string;
  prompt: string;
  schema?: object;
  toolsUrl?: string;
  workerHome?: string;
  minutes: number;
  turns?: number;
}

/** Runs Claude Code or Codex in an isolated client sandbox, returning usage, cost, and full stream log. */
export async function runModelClient(options: ClientCallOptions): Promise<ClientCallResult> {
  // Retry once on transient macOS Keychain contention (`no_credential` in <5s under parallel launches).
  for (let attempt = 1; attempt <= 2; attempt++) {
    const res = await runModelClientOnce(options);
    const isTransientKeychain =
      res.exitCode !== 0 &&
      !res.isLate &&
      res.durationMs < 5_000 &&
      /no_credential|not logged in/i.test(res.rawOut + res.rawLog);
    if (isTransientKeychain && attempt < 2) {
      await new Promise((r) => setTimeout(r, 2_000));
      continue;
    }
    if (res.exitCode !== 0 && !res.isLate) {
      const reason = [res.answer, res.rawLog || res.rawOut.slice(-800)].filter(Boolean).join("\n");
      if (isInterruption(reason)) throw new Interrupted(reason);
    }
    return res;
  }
  throw new Error("unreachable");
}

async function runModelClientOnce(options: ClientCallOptions): Promise<ClientCallResult> {
  const { choice, effort, system, prompt, schema, toolsUrl, workerHome, minutes, turns } = options;
  const root = fs.mkdtempSync("/private/tmp/mc-");
  const started = Date.now();
  try {
    const { command, env, profile } = client(choice, root);
    const isClaude = choice.kind === "claude";
    if (workerHome) copyInstructions(workerHome, root, isClaude);
    const schemaFile = join(root, "schema.json");
    if (schema) fs.writeFileSync(schemaFile, JSON.stringify(schema));

    const args = isClaude
      ? [
          "-p",
          "--model",
          choice.model,
          ...(workerHome
            ? ["--append-system-prompt", system]
            : ["--system-prompt", system, "--disable-slash-commands"]),
          "--effort",
          effort,
          "--settings",
          JSON.stringify({ disableAllHooks: true }),
          "--setting-sources",
          workerHome ? "user" : "",
          "--tools",
          workerHome ? "Skill" : "",
          "--strict-mcp-config",
          "--mcp-config",
          JSON.stringify({ mcpServers: toolsUrl ? { me: { type: "http", url: toolsUrl } } : {} }),
          "--no-session-persistence",
          "--dangerously-skip-permissions",
          "--output-format",
          "stream-json",
          "--verbose",
          "--max-turns",
          String(turns ?? 80),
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
          effort,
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
          ...(schema ? ["--output-schema", schemaFile] : []),
          ...(toolsUrl
            ? [
                "-c",
                `mcp_servers.me.url=${JSON.stringify(toolsUrl)}`,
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
    activeChildren.set(child, root);

    let out = "";
    let log = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      out += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      log += chunk;
    });
    child.stdin.on("error", () => {}).end(isClaude ? prompt : `${system}\n\n---\n\n${prompt}`);

    let isLate = false;
    const timer = setTimeout(() => {
      isLate = true;
      child.kill("SIGKILL");
    }, minutes * 60_000);

    try {
      const status = await new Promise<number | null>((resolve, reject) => {
        child.once("error", reject).once("close", resolve);
      });
      const durationMs = Date.now() - started;
      const parsed = parseStreamEvents(out, choice);
      isLate ||= parsed.hitMaxTurns;
      const exitCode = status ?? 1;
      const redactedOut = redact(out);
      const redactedLog = redact(log);
      return {
        answer: parsed.answer,
        structured: parsed.structured,
        rawOut: redactedOut,
        rawLog: redactedLog,
        exitCode,
        isLate,
        durationMs,
        turns: parsed.turns,
        costUsd: parsed.costUsd,
        costSource: parsed.costSource,
        usage: parsed.usage,
        extraToolChars: parsed.extraToolChars,
      };
    } finally {
      clearTimeout(timer);
      activeChildren.delete(child);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

export interface FreshAgentRun {
  answer: string;
  rawOut: string;
  rawLog: string;
  transcript: string;
  exitCode: number;
  isLate: boolean;
  durationMs: number;
  turns: number;
  costUsd: number | null;
  costSource: "reported" | "estimated" | "unknown";
  usage: TokenUsage | null;
  commands: CommandRecord[];
  commandsUsed: number;
  shellCharsRead: number;
  charsRead: number;
}

/** Runs one fresh agent on a single user prompt inside an isolated MatterWorld. */
export async function runFreshAgent(options: {
  world: MatterWorld;
  choice: Choice;
  effort: string;
  prompt: string;
  minutes: number;
}): Promise<FreshAgentRun> {
  const { world, choice, effort, prompt, minutes } = options;
  const commands: CommandRecord[] = [];
  let shellCharsRead = 0;

  const shell: Tool = {
    description: `Run a shell command on this computer. Each call starts in ${world.home}.`,
    input: { command: "The shell command" },
    run: ({ command = "" }) =>
      new Promise((resolve) => {
        const began = Date.now();
        const child = execFile(
          "/usr/bin/sandbox-exec",
          ["-p", world.sandbox, "/bin/bash", "--noprofile", "--norc", "-c", command],
          {
            cwd: world.home,
            env: world.env,
            timeout: 120_000,
            killSignal: "SIGKILL",
            maxBuffer: 4 * 1024 * 1024,
          },
          (error, stdout, stderr) => {
            const exitCode = error ? (typeof error.code === "number" ? error.code : 1) : 0;
            const combined = [stdout, stderr, error && `Exit ${error.code ?? error.signal}`]
              .filter(Boolean)
              .join("\n");
            const trimmed =
              combined.length > 48_000
                ? `${combined.slice(0, 48_000)}\n… (cut)`
                : combined || "Done.";
            // The agent may read a name of this computer (`/bin/hostname`, `uname -a`, `os.hostname()`). It must not
            // end up in what is saved or sent on.
            const returned = scrubComputer(trimmed, world.deviceName);
            const outputChars = returned.length;
            shellCharsRead += outputChars;
            commands.push({
              index: commands.length + 1,
              command,
              exitCode,
              outputChars,
              durationMs: Date.now() - began,
              output:
                returned.length > 2000 ? `${returned.slice(0, 2000)}\n… (truncated)` : returned,
            });
            resolve(returned);
          },
        );
        child.stdin?.end();
      }),
  };

  const system = [
    `Use the shell to work on the user's computer, whose home directory is ${world.home}.`,
    world.clock.told(),
  ].join("\n\n");

  const result = await withTools(
    { shell },
    (toolsUrl) =>
      runModelClient({
        choice,
        effort,
        system,
        prompt,
        toolsUrl,
        workerHome: world.home,
        minutes,
        turns: 80,
      }),
    "parallel",
  );

  const device = world.deviceName;
  const clean = (text: string) => scrubComputer(text, device);
  const transcript = clean(transcriptOf(prompt, result.rawOut, result.rawLog));
  return {
    answer: clean(result.answer),
    rawOut: clean(result.rawOut),
    rawLog: clean(result.rawLog),
    transcript,
    exitCode: result.exitCode,
    isLate: result.isLate,
    durationMs: result.durationMs,
    turns: result.turns,
    costUsd: result.costUsd,
    costSource: result.costSource,
    usage: result.usage,
    commands,
    commandsUsed: commands.length,
    shellCharsRead,
    charsRead: shellCharsRead + result.extraToolChars,
  };
}

interface ParsedStream {
  answer: string;
  structured: unknown;
  turns: number;
  hitMaxTurns: boolean;
  costUsd: number | null;
  costSource: "reported" | "estimated" | "unknown";
  usage: TokenUsage | null;
  extraToolChars: number;
}

/** Extracts final text, structured output, token usage, cost, and non-shell tool output sizes from stream JSON. */
export function parseStreamEvents(rawOut: string, choice: Choice): ParsedStream {
  let answer = "";
  let structured: unknown;
  let turns = 0;
  let hitMaxTurns = false;
  let costUsd: number | null = null;
  let costSource: "reported" | "estimated" | "unknown" = "unknown";
  let usage: TokenUsage | null = null;
  let extraToolChars = 0;

  const toolNamesById = new Map<string, string>();

  for (const line of rawOut.split("\n")) {
    if (!line.trim()) continue;
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    if (choice.kind === "claude") {
      const message = event.message as { content?: unknown } | undefined;
      if (Array.isArray(message?.content)) {
        for (const block of message.content as Record<string, unknown>[]) {
          if (
            block.type === "tool_use" &&
            typeof block.id === "string" &&
            typeof block.name === "string"
          ) {
            toolNamesById.set(block.id, block.name);
          }
          if (block.type === "tool_result" && typeof block.tool_use_id === "string") {
            const toolName = toolNamesById.get(block.tool_use_id) ?? "";
            if (!toolName.endsWith("__shell") && toolName !== "shell") {
              const content = block.content;
              const text = typeof content === "string" ? content : JSON.stringify(content ?? "");
              extraToolChars += text.length;
            }
          }
        }
      }
      if (event.type === "result") {
        if (typeof event.result === "string") answer = event.result;
        if (event.structured_output !== undefined) structured = event.structured_output;
        if (typeof event.num_turns === "number") turns = event.num_turns;
        if (event.subtype === "error_max_turns") hitMaxTurns = true;
        if (typeof event.total_cost_usd === "number" && Number.isFinite(event.total_cost_usd)) {
          costUsd = event.total_cost_usd;
          costSource = "reported";
        }
        const rawUsage = event.usage as Record<string, unknown> | undefined;
        if (rawUsage) {
          usage = {
            inputTokens: num(rawUsage.input_tokens),
            outputTokens: num(rawUsage.output_tokens),
            cacheReadTokens: num(rawUsage.cache_read_input_tokens),
            cacheCreateTokens: num(rawUsage.cache_creation_input_tokens),
          };
        }
      }
    } else {
      const item = event.item as { type?: string; text?: string } | undefined;
      if (
        event.type === "item.completed" &&
        item?.type === "agent_message" &&
        typeof item.text === "string"
      ) {
        answer = item.text;
        turns++;
      }
      const rawUsage = event.usage as Record<string, unknown> | undefined;
      if (event.type === "turn.completed" && rawUsage) {
        const prev: TokenUsage = usage ?? {
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheCreateTokens: 0,
        };
        usage = {
          inputTokens: prev.inputTokens + num(rawUsage.input_tokens),
          outputTokens: prev.outputTokens + num(rawUsage.output_tokens),
          cacheReadTokens: prev.cacheReadTokens + num(rawUsage.cached_input_tokens),
          cacheCreateTokens: 0,
        };
      }
    }
  }

  if (costUsd === null && usage) {
    const est = estimateCostUsd(choice.model, usage);
    if (est !== null) {
      costUsd = est;
      costSource = "estimated";
    }
  }

  return { answer, structured, turns, hitMaxTurns, costUsd, costSource, usage, extraToolChars };
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** Fallback USD pricing per 1M tokens when the client does not emit `total_cost_usd`. */
export function estimateCostUsd(model: string, usage: TokenUsage): number | null {
  const lower = model.toLowerCase();
  let rates: { input: number; output: number; cacheRead: number; cacheCreate: number } | null =
    null;
  if (lower.includes("opus")) {
    rates = { input: 15, output: 75, cacheRead: 1.5, cacheCreate: 18.75 };
  } else if (lower.includes("sonnet")) {
    rates = { input: 3, output: 15, cacheRead: 0.3, cacheCreate: 3.75 };
  } else if (lower.includes("haiku")) {
    rates = { input: 0.8, output: 4, cacheRead: 0.08, cacheCreate: 1.0 };
  }
  if (!rates) return null;
  return (
    (usage.inputTokens * rates.input +
      usage.outputTokens * rates.output +
      usage.cacheReadTokens * rates.cacheRead +
      usage.cacheCreateTokens * rates.cacheCreate) /
    1_000_000
  );
}
