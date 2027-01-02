import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Unavailable } from "@sowuu/sdk";
import type { SettingsReader } from "@sowuu/sdk";
import { INSTRUCTIONS } from "./leftovers.ts";
import type { Ended, Start } from "./program.ts";
import { providerOfClaude, providerOfCodex } from "./provider.ts";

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

export interface Bounds {
  settings: SettingsReader;
  /** Where it may change files: the content in the context directory, or all of a directory inside that. */
  writable: "personal" | ".";
  cwd: string;
  /** What the user chose for this extension. It comes before the model in the agent's own settings. */
  model?: string;
  /** Runs the agent's own program, for what differs between its versions. */
  ask(start: Start): Promise<Ended>;
}

/** What Codex needs for limited work, and to reach its model. Everything else is off, also what a later version adds. */
const CODEX_FEATURES = new Set([
  "shell_tool",
  "unified_exec",
  "code_mode_host",
  "view_image",
  "respect_system_proxy",
  "system_proxy_fallback",
]);

/** How an agent works without anybody at the screen or a session to collect later. */
export interface Agent {
  title: string;
  command: string;
  /** What the user does when it is not logged in. */
  login: string;
  /** Only agents that can enforce limits may run with them. */
  limited?(bounds: Bounds): Promise<string[]>;
  start(task: Task): Start;
  /** Fails like a limited run would, without starting one: a version without the options, or no login. */
  check?(task: Task, ask: Bounds["ask"]): Promise<void>;
  /** The answer, or an error with what the agent says about it. */
  answer(ended: Ended, task: Task): Promise<string>;
  /** Arguments that delete the session of a run, for one that always keeps it. */
  forget?(ended: Ended): string[] | null;
}

const claude: Agent = {
  title: "Claude Code",
  command: "claude",
  login: "Claude Code is not logged in on this device, so run `claude` and enter `/login`.",
  async limited({ settings, writable, cwd, model }) {
    const own = await providerOfClaude(cwd);
    const deny = [".*", ...INSTRUCTIONS].map((name) => `Edit(${name})`);
    const args = ["--restricted", "--strict-mcp-config", "--tools", "Read,Glob,Grep,Edit,Write"];
    // Whatever is not allowed here is refused.
    args.push("--permission-mode", "dontAsk", "--permission-prompts", "none");
    const rules = { disableAllHooks: true, permissions: { deny }, env: own.values };
    args.push("--settings", JSON.stringify(rules));
    if (own.model && !model) args.push("--model", own.model);
    args.push("--allowedTools", writable === "." ? "Edit(**)" : `Edit(${writable}/**)`);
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
    return [...args, ...tools, "--disable-slash-commands", "--mcp-config", JSON.stringify(config)];
  },
  start({ prompt, model, schema, limits }) {
    const args = ["-p", "--output-format", "json", "--no-session-persistence"];
    args.push(...(limits ?? ["--dangerously-skip-permissions"]));
    if (model) args.push("--model", model);
    if (schema) args.push("--json-schema", schema);
    return { args, input: prompt };
  },
  async check({ limits }, ask) {
    // Before its help, it does not complain about an option that it does not know.
    const help = await ask({ args: ["--help"], input: "" });
    const unknown = limits?.find((arg) => /^--[a-z-]+$/.test(arg) && !help.out.includes(arg));
    if (unknown) throw new Error(`unknown option ${unknown}`);
    const { out } = await ask({ args: ["auth", "status"], input: "" });
    if (/"loggedIn":\s*false/.test(out)) throw new Error("Not logged in");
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
  login: "Codex is not logged in on this device, so run `codex login`.",
  async limited({ settings, writable, model, ask }) {
    const own = await providerOfCodex(ask);
    const at = writable === "." ? "" : `${writable}/`;
    const hidden = ["**/.*", "**/.*/**", ...INSTRUCTIONS.map((name) => `**/${name}`)];
    const places = [
      ...(at ? ['"."="read"'] : []),
      `"${writable}"="write"`,
      ...hidden.map((glob) => `"${at}${glob}"="none"`),
    ];
    const args = ["--ignore-user-config", "--ignore-rules", "--no-subagents"];
    args.push("--web-search", "cached", "-c", 'approval_policy="never"');
    args.push("-c", "allow_login_shell=false", "-c", 'default_permissions="sowuu"');
    const files = `{":root"="read",":project_roots"={${places.join(",")}}}`;
    args.push("-c", `permissions.sowuu.filesystem=${files}`);
    args.push("-c", "permissions.sowuu.network.enabled=false");
    for (const [name, value] of Object.entries(own.values)) args.push("-c", `${name}="${value}"`);
    if (own.model && !model) args.push("--model", own.model);
    if (process.platform === "win32") args.push("-c", 'windows.sandbox="mxc"');
    // These limits are for commands. Apps, browsers, plugins and hooks are features, which work outside of them.
    const { out } = await ask({ args: ["features", "list"], input: "" });
    const features = out.split("\n").flatMap((line) => /^([a-z]\S*)\s{2,}\S/.exec(line)?.[1] ?? []);
    if (!features.includes("shell_tool")) {
      throw new Unavailable(
        "Codex does not say what it can do, so it cannot be limited. Update it",
      );
    }
    // Also those that are off here: the user may have turned them off in the settings that this run ignores.
    for (const name of features) if (!CODEX_FEATURES.has(name)) args.push("--disable", name);
    const servers = (await settings.get("codexMcp")) as string | undefined;
    for (const line of servers?.split("\n") ?? []) {
      if (!line.trim()) continue;
      if (!/^mcp_servers\.[\w-]+\s*=\s*\{.*\}$/.test(line.trim())) {
        throw new Error("codexMcp needs one mcp_servers.name = { ... } per line");
      }
      // Without the list, the agent gets every tool of the server.
      if (!/[{,]\s*enabled_tools\s*=\s*\[\s*["']/.test(line)) {
        throw new Error(
          'Name the tools to allow in codexMcp, for example enabled_tools=["lookup"]',
        );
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
  async check(task, ask) {
    const options = codex.start(task).args.slice(0, -1);
    const { code, log } = await ask({ args: [...options, "--help"], input: "" });
    if (code !== 0) throw new Error(errorOf(log));
    // A key for one run works without a login, but does not count as one.
    if (process.env.CODEX_API_KEY) return;
    const login = await ask({ args: ["login", "status"], input: "" });
    if (/^not logged in/im.test(login.out + login.log)) throw new Error("Not logged in");
  },
  async answer({ code, log }, { scratch }) {
    if (code !== 0) throw new Error(errorOf(log));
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
  login: "Antigravity is not logged in on this device, so run `agy login`.",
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
  login: "Pi is not logged in on this device, so run `pi` and enter `/login`.",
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

/** What Codex says went wrong. Its usage can follow. */
function errorOf(log: string): string {
  const errors = log.split("\n").filter((line) => /^error: /i.test(line));
  return errors.at(-1)?.replace(/^error: /i, "") ?? lastLines(log);
}

const lastLines = (text: string) => text.trim().split("\n").slice(-3).join("\n");
