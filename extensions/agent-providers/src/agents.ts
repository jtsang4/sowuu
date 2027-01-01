import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { SettingsReader } from "@sowuu/sdk";
import type { Ended, Start } from "./program.ts";

export interface Task {
  prompt: string;
  model?: string;
  /** JSON Schema of the answer. */
  schema?: string;
  /** For files of this run. It is deleted afterwards. */
  scratch: string;
  /** Arguments for limited rights, or null for full rights. */
  limits: string[] | null;
}

/** How an agent works without anybody at the screen or a session to collect later. */
export interface Agent {
  title: string;
  command: string;
  /** What the user does when it is not logged in. */
  login: string;
  /** Only agents that can enforce limits may run with them. */
  limited?(settings: SettingsReader): Promise<string[]>;
  start(task: Task): Start;
  /** The answer, or an error with what the agent says about it. */
  answer(ended: Ended, task: Task): Promise<string>;
  /** Arguments that delete the session of a run, for one that always keeps it. */
  forget?(ended: Ended): string[] | null;
}

const claude: Agent = {
  title: "Claude Code",
  command: "claude",
  login: "Run `claude` and enter `/login`",
  async limited(settings) {
    const args = [
      "--restricted",
      "--strict-mcp-config",
      "--tools",
      "Read,Glob,Grep,Edit,Write",
      "--permission-mode",
      "acceptEdits",
      "--permission-prompts",
      "none",
    ];
    const servers = (await settings.get("claudeMcp")) as string | undefined;
    const tools = (await settings.get("claudeAllow")) as string[] | undefined;
    if (!servers && !tools?.length) return [...args, "--safe-mode", "--disallowedTools", "mcp__*"];
    let config: { mcpServers?: unknown };
    try {
      config = JSON.parse(servers ?? "");
    } catch (error) {
      throw new Error("claudeMcp needs JSON with mcpServers", { cause: error });
    }
    if (!config?.mcpServers) throw new Error("claudeMcp needs JSON with mcpServers");
    if (!tools?.length || !tools.every((name) => /^mcp__[\w-]+__[\w-]+$/.test(name))) {
      throw new Error("Name the tools to allow in claudeAllow, for example mcp__inbox__lookup");
    }
    // Safe mode would also turn off the servers named on the command line.
    return [
      ...args,
      "--disable-slash-commands",
      "--settings",
      '{"disableAllHooks":true}',
      "--mcp-config",
      JSON.stringify(config),
      "--allowedTools",
      ...tools,
    ];
  },
  start({ prompt, model, schema, limits }) {
    const args = ["-p", "--output-format", "json", "--no-session-persistence"];
    args.push(...(limits ?? ["--dangerously-skip-permissions"]));
    if (model) args.push("--model", model);
    if (schema) args.push("--json-schema", schema);
    return { args, input: prompt };
  },
  async answer({ code, out, log }, { schema }) {
    let said: { is_error?: boolean; result?: string; structured_output?: unknown };
    try {
      said = JSON.parse(out) as typeof said;
    } catch {
      throw new Error(lastLines(log || out) || `It ended with ${code}`);
    }
    if (code !== 0 || said.is_error) throw new Error(said.result || lastLines(log));
    if (!schema) return said.result ?? "";
    return said.structured_output === undefined ? "" : JSON.stringify(said.structured_output);
  },
};

const codex: Agent = {
  title: "Codex",
  command: "codex",
  login: "Run `codex login`",
  async limited(settings) {
    // The sandbox applies to commands. Servers, plugins, hooks and shell snapshots run outside it.
    const args = ["--sandbox", "workspace-write", "-c", 'approval_policy="never"'];
    args.push("--ignore-user-config", "--ignore-rules", "--no-subagents", "--web-search", "cached");
    for (const feature of [
      "apps",
      "plugins",
      "hooks",
      "shell_snapshot",
      "browser_use",
      "browser_use_external",
      "computer_use",
      "image_generation",
    ]) {
      args.push("--disable", feature);
    }
    args.push("-c", "allow_login_shell=false");
    args.push("-c", "sandbox_workspace_write.network_access=false");
    args.push("-c", "sandbox_workspace_write.writable_roots=[]");
    args.push("-c", "sandbox_workspace_write.exclude_slash_tmp=true");
    args.push("-c", "sandbox_workspace_write.exclude_tmpdir_env_var=true");
    if (process.platform === "win32") args.push("-c", 'windows.sandbox="mxc"');
    const servers = (await settings.get("codexMcp")) as string | undefined;
    for (const line of servers?.split("\n") ?? []) {
      if (!line.trim()) continue;
      if (!/^mcp_servers\.[\w-]+\s*=\s*\{.*\}$/.test(line.trim())) {
        throw new Error("codexMcp needs one mcp_servers.name = { ... } per line");
      }
      args.push("-c", line.trim());
    }
    return args;
  },
  start({ prompt, model, schema, scratch, limits }) {
    const args = limits
      ? ["--no-daemon", "exec", ...limits]
      : ["exec", "--dangerously-bypass-approvals-and-sandbox"];
    args.push("--ephemeral", "--skip-git-repo-check", "--color", "never");
    args.push("--output-last-message", join(scratch, "answer"));
    if (model) args.push("--model", model);
    if (schema) args.push("--output-schema", join(scratch, "schema.json"));
    return { args: [...args, "-"], input: prompt };
  },
  async answer({ code, log }, { scratch }) {
    if (code !== 0) {
      const errors = log.split("\n").filter((line) => /^error: /i.test(line));
      throw new Error(errors.at(-1)?.replace(/^error: /i, "") ?? lastLines(log));
    }
    return readFile(join(scratch, "answer"), "utf8");
  },
};

/**
 * Google permits this: the unmodified program without a screen, called by another one. It does not permit to use
 * its login anywhere else, or to make it a mere way to the model. See section 6 of https://antigravity.google/terms
 */
const antigravity: Agent = {
  title: "Antigravity",
  command: "agy",
  login: "Run `agy login`",
  start({ prompt, model, schema, scratch }) {
    // The first event has the ID of the session, also when the run does not get to its end.
    const args = ["--output-format", "stream-json"];
    args.push("--dangerously-skip-permissions");
    if (model) args.push("--model", model);
    if (schema) args.push("--json-schema", join(scratch, "schema.json"));
    return { args, input: prompt };
  },
  async answer({ code, out, log }, { schema }) {
    const { result } = eventsIn(out).findLast(({ event }) => event === "result") ?? {};
    if (code !== 0 || result?.status !== "SUCCESS") {
      throw new Error(lastLines(log) || result?.error || `It ended with ${code}`);
    }
    if (!schema) return result.response ?? "";
    return result.structured_output === undefined ? "" : JSON.stringify(result.structured_output);
  },
  forget({ out }) {
    const id = eventsIn(out)[0]?.conversation_id;
    return id ? ["conversations", "clean", "--yes", id] : null;
  },
};

interface AntigravityEvent {
  event: string;
  conversation_id?: string;
  result?: { status: string; response?: string; error?: string; structured_output?: unknown };
}

/** One in each line. The last line is not complete if the program was stopped. */
function eventsIn(out: string): AntigravityEvent[] {
  return out.split("\n").flatMap((line) => {
    try {
      return [JSON.parse(line) as AntigravityEvent];
    } catch {
      return [];
    }
  });
}

const pi: Agent = {
  title: "Pi",
  command: "pi",
  login: "Run `pi` and enter `/login`",
  start({ prompt, model, schema }) {
    // It never asks for permission.
    const args = ["-p", "--no-session"];
    if (model) args.push("--model", model);
    const form = `\n\nAnswer only with JSON that fits this schema, without a code block:\n${schema}`;
    return { args, input: schema ? prompt + form : prompt };
  },
  async answer({ code, out, log }) {
    if (code !== 0) throw new Error(lastLines(log || out));
    return out;
  },
};

/** In the order in which they are looked for. */
export const AGENTS = { "claude-code": claude, codex, antigravity, pi } satisfies Record<
  string,
  Agent
>;
export type AgentId = keyof typeof AGENTS;

const lastLines = (text: string) => text.trim().split("\n").slice(-3).join("\n");
