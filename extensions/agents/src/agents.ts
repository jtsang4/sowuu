import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Ended, Start } from "./program.ts";

export interface Task {
  prompt: string;
  model?: string;
  /** JSON Schema of the answer. */
  schema?: string;
  /** For files of this run. It is deleted afterwards. */
  scratch: string;
}

/**
 * One agent and how it works without anybody at the screen. Each one can only read, keeps no session, since
 * those would come back as content, and uses the login and the provider that the user has set up.
 */
export interface Agent {
  title: string;
  command: string;
  /** What the user does when it is not logged in. */
  login: string;
  start(task: Task, ask: (args: string[]) => Promise<Ended>): Promise<Start>;
  /** The answer, or an error with what the agent says about it. */
  answer(ended: Ended, task: Task): Promise<string>;
}

const claude: Agent = {
  title: "Claude Code",
  command: "claude",
  login: "Run `claude` and enter `/login`",
  async start({ prompt, model, schema }) {
    const args = ["-p", "--output-format", "json", "--no-session-persistence"];
    // Without the hooks, plugins and instructions that are meant for the user's own sessions.
    args.push("--safe-mode", "--strict-mcp-config");
    // Whatever is not allowed is refused, also when the user's settings allow everything.
    args.push("--tools", "Read,Grep,Glob", "--permission-mode", "dontAsk");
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
  async start({ prompt, model, schema, scratch }, ask) {
    const args = ["exec", "--sandbox", "read-only", "--ephemeral", "--skip-git-repo-check"];
    args.push("--color", "never", "--output-last-message", join(scratch, "answer"));
    // These work outside of the sandbox, so they could change something.
    const off = (keys: string[]) => keys.flatMap((key) => ["-c", `${key}=false`]);
    const features = off(["features.apps", "features.plugins", "features.hooks"]);
    // Those of plugins are gone by then. Codex refuses to turn off a server that its configuration does not have.
    const servers = await serversOf(await ask([...features, "mcp", "list", "--json"]));
    args.push(...features, ...off(servers.map((name) => `mcp_servers.${name}.enabled`)));
    args.push("-c", 'web_search="disabled"');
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

/** The MCP servers of the user that are on, as they are written in a key. */
function serversOf({ code, out, log }: Ended): string[] {
  if (code !== 0) throw new Error(lastLines(log));
  return (JSON.parse(out) as { name: string; enabled: boolean }[])
    .filter(({ enabled }) => enabled)
    .map(({ name }) => (/^[\w-]+$/.test(name) ? name : JSON.stringify(name)));
}

const pi: Agent = {
  title: "Pi",
  command: "pi",
  login: "Run `pi` and enter `/login`",
  async start({ prompt, model, schema }) {
    // Its extensions stay, because they can bring the provider. The list of tools also applies to them.
    const args = ["-p", "--no-session", "--tools", "read,grep,find,ls"];
    args.push("--no-context-files", "--no-skills");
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
export const AGENTS = { "claude-code": claude, codex, pi } satisfies Record<string, Agent>;
export type AgentId = keyof typeof AGENTS;

const lastLines = (text: string) => text.trim().split("\n").slice(-3).join("\n");
