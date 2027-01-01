import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { text } from "node:stream/consumers";
import type { Access } from "./outside.ts";
import type { Clock } from "./clock.ts";
import { randomUUID } from "node:crypto";
import { join, resolve, sep } from "node:path";
import { askClient, terminal, fileTools } from "./outside.ts";
import { withTools } from "./tools.ts";
import type { AgentKind, Choice } from "./login.ts";
import type { Services } from "./services.ts";

/** Who started a session. What Sowuu started by itself is what the person did not have to begin. */
export type StartedBy = "person" | "sowuu" | "agent";

export interface Session {
  id: string;
  kind: AgentKind;
  startedBy: StartedBy;
  /** The session that started it. */
  parent: string | null;
  cwd: string;
  args: string[];
  step: number;
  from: number;
  until: number | null;
  input: string;
  out: string;
  log: string;
  code: number | null;
  /** It was stopped because it took too long, or too many turns. */
  isLate: boolean;
}

interface Begin {
  kind: AgentKind;
  args: string[];
  cwd: string;
  ppid: number;
  input: string;
}

/** Per setup or visit. Calls from the person and checks of a client do not spend it. */
export const SESSION_LIMIT = 40;

export interface HubOptions {
  socket: string;
  worker: Choice;
  sessions: Set<string>;
  sandbox: string;
  clock: Clock;
  services: Services;
  /** All that runs in this world. */
  processes: () => number[];
  env: Record<string, string>;
  /** How long a session may take. */
  milliseconds: () => number;
  /** How often its model may be asked. */
  turns: number;
  step: () => number;
  onLimit?: () => void;
  onRefused?: (reason: string) => void;
  onSession: (session: Session, what: "start" | "end") => void;
  /** Already given numbers, in a run that goes on. */
  first?: number;
}

/**
 * Answers the commands of an invented person from outside of their computer. Here is all that they must not see: what
 * counts as outward, the log, and who started what.
 */
export class Hub {
  readonly #options: HubOptions;
  readonly #server: Server;
  readonly sessions: Session[] = [];
  readonly #pids = new Map<number, Session>();
  readonly #active = new Set<AbortController>();
  readonly #history = new Map<string, string>();
  readonly #starts = new Map<number, number>();
  #count: number;
  lastChange = Date.now();

  constructor(options: HubOptions) {
    this.#options = options;
    this.#count = options.first ?? 0;
    this.#server = createServer((request, response) => {
      void (async () => {
        const body = JSON.parse(await text(request)) as never;
        const answer = await this.#answer(request.url ?? "", body);
        response.end(JSON.stringify(answer));
      })().catch((error: Error) => response.end(JSON.stringify({ error: error.message })));
    });
  }

  async start(): Promise<void> {
    fs.rmSync(this.#options.socket, { force: true });
    await new Promise<void>((resolve) => this.#server.listen(this.#options.socket, resolve));
  }

  async stop(): Promise<void> {
    this.killAll();
    this.#server.closeAllConnections();
    await new Promise((resolve) => this.#server.close(resolve));
    fs.rmSync(this.#options.socket, { force: true });
  }

  get count(): number {
    return this.#count;
  }
  get running(): Session[] {
    return this.sessions.filter(({ until }) => until === null);
  }

  killAll(): void {
    for (const controller of this.#active) controller.abort();
  }

  #answer(path: string, body: unknown): unknown {
    if (path === "/agent") {
      const request = body as Begin;
      return this.#agent(request).catch((error: Error) => {
        this.#options.onRefused?.(`Agent call failed: ${error.message}`);
        return { error: error.message, code: error instanceof UsageError ? error.code : 1 };
      });
    }
    if (path === "/service") {
      const { service, args, ppid } = body as { service: string; args: string[]; ppid: number };
      const { clock, services, step } = this.#options;
      const caller = this.#sessionOf(ppid)?.id ?? "sowuu";
      this.lastChange = Date.now();
      const result = services.run(service, args, { time: clock.now(), step: step(), caller });
      this.lastChange = Date.now();
      return result;
    }
    if (path === "/processes") {
      const { name, args } = body as { name: string; args: string[] };
      return listProcesses(name, args, new Set(this.#options.processes()));
    }
    throw new Error(`There is no ${path}`);
  }

  tell(input: string, resume?: string) {
    const { worker, env, turns } = this.#options;
    return this.#begin(
      { kind: worker.kind, cwd: env.HOME!, ppid: 0, args: [], input },
      { prompt: input, format: "text", turns, more: "" },
      true,
      resume,
    );
  }

  async #agent(request: Begin) {
    const { kind, args, input } = request;
    const { worker, turns, env, sandbox } = this.#options;
    if (
      kind !== worker.kind ||
      typeof input !== "string" ||
      !Array.isArray(args) ||
      !args.every((it) => typeof it === "string")
    )
      throw new Error("Invalid agent request");
    const check = probe(kind, args);
    if (check) return { code: 0, ...check };
    const plan = planOf(kind, args, input, turns);
    const cwd = resolve(request.cwd);
    if (cwd !== env.HOME && !cwd.startsWith(env.HOME + sep)) {
      // The caller may also work in temporary files or the installation. Ask the world's sandbox.
      try {
        execFileSync(
          "/usr/bin/sandbox-exec",
          ["-p", sandbox, "/bin/test", "-d", cwd, "-a", "-r", cwd],
          { env, stdio: "ignore" },
        );
      } catch {
        throw new Error(`Cannot access working directory: ${cwd}`);
      }
    }
    const step = this.#options.step();
    const starts = this.#starts.get(step) ?? 0;
    if (starts >= SESSION_LIMIT) {
      this.#options.onLimit?.();
      return usageLimit(kind, plan.format);
    }
    this.#starts.set(step, starts + 1);
    return this.#begin({ ...request, cwd }, plan, false);
  }

  async #begin({ kind, args, cwd, ppid }: Begin, plan: Plan, person: boolean, resume?: string) {
    const { clock, env, sandbox, milliseconds, step, onSession, worker } = this.#options;
    const parent = this.#sessionOf(ppid);
    const session: Session = {
      id: `a${++this.#count}`,
      kind,
      startedBy: person ? "person" : parent ? "agent" : "sowuu",
      parent: parent?.id ?? null,
      cwd,
      args,
      step: step(),
      from: clock.now(),
      until: null,
      input: plan.prompt,
      out: "",
      log: "",
      code: null,
      isLate: false,
    };
    this.sessions.push(session);
    this.lastChange = Date.now();
    onSession(session, "start");
    const controller = new AbortController();
    this.#active.add(controller);
    const conversation = resume ?? randomUUID();
    const history = this.#history.get(conversation) ?? "";
    const system = [
      (!plan.access || plan.access.shell) &&
        `Use the shell to work on the user's computer, whose home directory is ${env.HOME}.`,
      clock.told(),
      plan.more,
      history,
    ]
      .filter(Boolean)
      .join("\n\n");
    try {
      const shell = terminal(cwd, env, sandbox, (pid) => this.#pids.set(pid, session));
      const offered = plan.access
        ? fileTools(cwd, env.HOME!, sandbox, plan.access, shell)
        : { shell };
      const result = await withTools(
        offered,
        (tools) =>
          askClient({
            choice: worker,
            workerHome: plan.access ? undefined : env.HOME,
            limited: !!plan.access,
            system,
            prompt: plan.prompt,
            schema: plan.schema,
            tools,
            minutes: milliseconds() / 60000,
            turns: plan.turns,
            signal: controller.signal,
          }),
        "parallel",
      );
      const { out, log, code, isLate, answer = "" } = result;
      Object.assign(session, { out, log, code, isLate });
      if (person)
        this.#history.set(conversation, `${history}\nUser: ${plan.prompt}\nAssistant: ${answer}`);
      if (!args.includes("--no-session-persistence") && !args.includes("--ephemeral")) {
        this.#remember(session, conversation, answer);
      }
      const line = out.split("\n").findLast((line) => line.includes('"type":"result"')) ?? "";
      const reply =
        plan.format === "stream-json" ? out.trimEnd() : plan.format === "json" ? line : answer;
      return {
        id: session.id,
        conversation,
        answer,
        out: reply + "\n",
        code,
        isLate,
        log: code === 0 ? "" : log,
      };
    } catch (error) {
      session.code = 1;
      session.log = (error as Error).message;
      throw error;
    } finally {
      this.#active.delete(controller);
      for (const [pid, it] of this.#pids) if (it === session) this.#pids.delete(pid);
      session.until = this.#options.clock.now();
      this.lastChange = Date.now();
      onSession(session, "end");
    }
  }

  /** The session collector sees the conversation, without the login client's private state. */
  #remember({ kind, cwd, input, from }: Session, id: string, answer: string) {
    const { env, worker, clock } = this.#options;
    this.#options.sessions.add(id);
    const claude = kind === "claude";
    const dir = claude
      ? join(env.CLAUDE_CONFIG_DIR!, "projects", cwd.replaceAll("/", "-"))
      : join(env.CODEX_HOME!, "sessions");
    fs.mkdirSync(dir, { recursive: true });
    const file = join(dir, `${id}.jsonl`);
    for (const [role, text, at] of [
      ["user", input, from],
      ["assistant", answer, clock.now()],
    ] as const) {
      const timestamp = new Date(at).toISOString();
      const record = claude
        ? {
            timestamp,
            cwd,
            type: role,
            sessionId: id,
            message: { role, content: text, model: worker.model },
          }
        : {
            timestamp,
            type: "response_item",
            payload: { role, type: "message", content: [{ text }] },
          };
      fs.appendFileSync(file, JSON.stringify(record) + "\n");
    }
  }

  /** The session in which a process runs, however deep. */
  #sessionOf(pid: number): Session | undefined {
    if (!pid) return undefined;
    const parents = new Map(
      execFileSync("/bin/ps", ["-axo", "pid=,ppid="], { encoding: "utf8" })
        .trim()
        .split("\n")
        .map((line) => line.trim().split(/\s+/).map(Number) as [number, number]),
    );
    for (let at: number | undefined = pid; at && at > 1; at = parents.get(at)) {
      const session = this.#pids.get(at);
      if (session) return session;
    }
    return undefined;
  }
}

/** What `ps`, `pgrep`, or `pkill` would say if nothing ran on this computer but the processes of one world. */
function listProcesses(
  name: string,
  args: string[],
  mine: Set<number>,
): { out: string; code: number } {
  // Never pass options from a story to the host's ps or use a caller-supplied PID as a signal target.
  if (!mine.size || name === "pkill") return { out: "", code: 1 };
  const pids = [...mine].join(",");
  const text = execFileSync("/bin/ps", ["-ww", "-p", pids, "-o", "pid=,command="], {
    encoding: "utf8",
  });
  const lines = text.trim().split("\n");
  const asked = args.indexOf("-p");
  const needle = args.at(-1) ?? "";
  const found = lines.filter((line) =>
    name === "ps"
      ? asked < 0 || parseInt(line, 10) === Number(args[asked + 1])
      : line.includes(needle),
  );
  return {
    out: (name === "ps" ? "PID COMMAND\n" : "") + found.join("\n") + "\n",
    code: found.length ? 0 : 1,
  };
}

function usageLimit(kind: AgentKind, format: string) {
  if (kind === "codex") {
    const message = "You've hit your usage limit. Try again later.";
    return format === "stream-json"
      ? { code: 1, out: JSON.stringify({ type: "error", message }) + "\n" }
      : { code: 1, log: `ERROR: ${message}\n` };
  }
  const result = "You've hit your limit · try again later";
  const out =
    format === "text"
      ? result
      : JSON.stringify({
          type: "result",
          subtype: "success",
          is_error: true,
          api_error_status: 429,
          result,
        });
  return { code: 1, out: out + "\n" };
}

class UsageError extends Error {
  readonly code: number;
  constructor(message: string, code = 1) {
    super(message);
    this.code = code;
  }
}

function probe(kind: AgentKind, args: string[]) {
  const claude = kind === "claude";
  if (args.length === 1 && ["--version", claude ? "-v" : "-V"].includes(args[0]!))
    return { out: claude ? "2.1.358 (Claude Code)\n" : "codex-cli 0.180.0\n" };
  if (args.includes("--help") || args.includes("-h"))
    return { out: claude ? CLAUDE_HELP : CODEX_HELP };
  if (!claude) {
    if (args.join(" ") === "login status") return { log: "Logged in using ChatGPT\n" };
    if (args.join(" ") === "features list")
      return { out: "shell_tool  stable  true\nunified_exec  stable  true\n" };
    // agent-providers asks config/read with id 2 before choosing a sandbox.
    if (args.join(" ") === "app-server")
      return { out: '{"id":2,"result":{"config":{"model_provider":"openai"}}}\n' };
  }
  if (claude && args[0] === "auth" && args[1] === "status") return { out: '{"loggedIn":true}\n' };
}

const CODEX_HELP =
  "Usage: codex exec [OPTIONS] [PROMPT]\n       codex exec [OPTIONS] <COMMAND> [ARGS]\n";

const CLAUDE_HELP =
  "claude -p --print --version --model --output-format --json-schema --no-session-persistence --dangerously-skip-permissions " +
  "--restricted --strict-mcp-config --tools --permission-mode --permission-prompts --settings --allowedTools --safe-mode --disallowedTools\n";

interface Plan {
  prompt: string;
  format: string;
  more: string;
  turns: number;
  schema?: object;
  access?: Access;
}

const files = ["Read", "Glob", "Grep", "Edit", "Write"];

/** Interpret an agent call as data. No flags from inside are passed through to a logged-in client. */
export function planOf(kind: AgentKind, args: string[], input: string, turns: number): Plan {
  const claude = kind === "claude";
  const rest = [...args];
  if (!claude && rest[0] === "--no-daemon") rest.shift();
  if (!claude && rest.shift() !== "exec") throw new UsageError("Error: stdin is not a terminal");
  const plan: Plan = { prompt: "", format: "text", more: "", turns };
  const prompts: string[] = [],
    allow: string[] = [],
    deny: string[] = [];
  let tools: string[] | undefined;
  let sandbox = "read-only";
  let restricted = false,
    limited = false,
    bypass = false,
    mode = "",
    verbose = false,
    print = false;
  while (rest.length) {
    const arg = rest.shift()!;
    const name = arg.split("=")[0]!;
    const take = (what: string, choices?: string) => {
      const value = arg.includes("=") ? arg.slice(name.length + 1) : rest.shift();
      const option = `error: option '${name} <${what}>' argument`;
      if (value === undefined) throw new UsageError(`${option} missing`);
      if (choices && !choices.split(", ").includes(value))
        throw new UsageError(`${option} '${value}' is invalid. Allowed choices are ${choices}.`);
      return value;
    };
    const list = () => {
      const values = [take("tools...")];
      while (rest[0] && /^(?:Read|Glob|Grep|Edit|Write|Bash|mcp__\S+)(?:\(.*\))?$/.test(rest[0]))
        values.push(rest.shift()!);
      return values.flatMap((value) => value.match(/[^,\s(]+(?:\([^)]*\))?/g) ?? []);
    };
    if (arg === "--") {
      prompts.push(...rest);
      break;
    }
    if (name === "--model" || name === "-m") take("model");
    else if (name === "--json-schema") plan.schema = JSON.parse(take("schema")) as object;
    else if (!claude) {
      if (
        [
          "--ephemeral",
          "--skip-git-repo-check",
          "--ignore-user-config",
          "--ignore-rules",
          "--no-subagents",
          "-",
        ].includes(arg)
      )
        continue;
      if (arg === "--dangerously-bypass-approvals-and-sandbox") sandbox = "danger-full-access";
      else if (name === "--sandbox" || name === "-s") {
        sandbox = take("SANDBOX_MODE");
        if (!["read-only", "workspace-write", "danger-full-access"].includes(sandbox))
          throw new UsageError(
            `error: invalid value '${sandbox}' for '--sandbox <SANDBOX_MODE>'\n  [possible values: read-only, workspace-write, danger-full-access]\n\nFor more information, try '--help'.`,
            2,
          );
      } else if (name === "-c" || name === "--config") {
        const value = take("key=value");
        if (!value.includes("="))
          throw new UsageError(
            `Error parsing -c overrides: Invalid override (missing '='): ${value}`,
          );
        if (
          [
            'approval_policy="never"',
            "allow_login_shell=false",
            'default_permissions="sowuu"',
            "permissions.sowuu.network.enabled=false",
          ].includes(value)
        )
          continue;
        plan.access = codexAccess(value);
      } else if (name === "--color" || name === "--web-search" || name === "--effort")
        take("value");
      else if (arg === "--json") plan.format = "stream-json";
      else if (arg.startsWith("-"))
        throw new UsageError(
          `error: unexpected argument '${name}' found\n\n  tip: to pass '${name}' as a value, use '-- ${name}'\n\n${CODEX_HELP}\nFor more information, try '--help'.`,
          2,
        );
      else prompts.push(arg);
    } else if (arg === "-p" || arg === "--print") print = true;
    else if (arg === "--no-session-persistence" || arg === "-") continue;
    else if (arg === "--verbose") verbose = true;
    else if (arg === "--dangerously-skip-permissions") bypass = true;
    else if (name === "--output-format") plan.format = take("format", "text, json, stream-json");
    else if (name === "--append-system-prompt") plan.more = take("prompt");
    else if (name === "--max-turns") plan.turns = Math.min(turns, Number(take("turns")));
    else if (arg === "--restricted") restricted = true;
    else if (["--safe-mode", "--strict-mcp-config", "--disable-slash-commands"].includes(arg))
      limited = true;
    else if (name === "--permission-mode") {
      mode = take("mode", "acceptEdits, auto, bypassPermissions, manual, dontAsk, plan, default");
    } else if (name === "--permission-prompts") {
      take("target", "host, none");
      limited = true;
    } else if (name === "--tools") tools = list();
    else if (name === "--allowedTools" || name === "--allowed-tools") {
      allow.push(...list());
      limited = true;
    } else if (name === "--disallowedTools" || name === "--disallowed-tools") deny.push(...list());
    else if (name === "--settings") {
      const settings = take("file-or-json");
      if (!settings.trimStart().startsWith("{"))
        throw new UsageError("Error: Settings file not found: " + settings);
      const { permissions = {}, disableAllHooks, env = {}, ...other } = JSON.parse(settings);
      const { allow: approved = [], deny: denied = [], ask = [], ...unknown } = permissions;
      if (
        Object.keys({ ...env, ...other, ...unknown }).length ||
        (disableAllHooks !== undefined && disableAllHooks !== true)
      )
        throw new UsageError("error: unknown option '--settings'");
      allow.push(...approved);
      deny.push(...denied, ...ask);
      limited = true;
    } else if (name.startsWith("-")) throw new UsageError(`error: unknown option '${name}'`);
    else prompts.push(arg);
  }
  if (!Number.isInteger(plan.turns) || plan.turns < 1)
    throw new UsageError("error: invalid --max-turns");
  plan.prompt = [...prompts, input].filter(Boolean).join("\n");
  if (!claude) {
    if (sandbox !== "danger-full-access")
      plan.access ??= {
        names: files,
        writable: sandbox === "workspace-write" ? "." : undefined,
        readDeny: [],
        editDeny: [],
      };
    return plan;
  }
  if (!print) throw new UsageError("Error: stdin is not a terminal");
  bypass ||= mode === "bypassPermissions";
  if (restricted && bypass)
    throw new UsageError("Error: bypassPermissions not supported in restricted mode");
  if (!plan.prompt)
    throw new UsageError(
      "Error: Input must be provided either through stdin or as a prompt argument when using --print",
    );
  if (plan.format === "stream-json" && !verbose)
    throw new UsageError(
      "Error: When using --print, --output-format=stream-json requires --verbose",
    );
  if (tools || limited || restricted || deny.length || mode)
    plan.access = accessOf(tools, allow, deny, mode, restricted, bypass);
  return plan;
}

function accessOf(
  tools: string[] | undefined,
  allow: string[],
  deny: string[],
  mode: string,
  restricted: boolean,
  bypass: boolean,
): Access {
  const names =
    !tools || tools.includes("default") ? [...files, ...(restricted ? [] : ["Bash"])] : tools;
  const has = (name: string) =>
    names.includes(name) &&
    !deny.includes("*") &&
    !deny.includes(name) &&
    !deny.includes(`${name}(*)`);
  const rules = (list: string[], name: string) =>
    list.flatMap((rule) =>
      rule.startsWith(`${name}(`) && rule.endsWith(")") ? [rule.slice(name.length + 1, -1)] : [],
    );
  const access: Access = {
    names: files.filter(has),
    readDeny: rules(deny, "Read"),
    editDeny: rules(deny, "Edit"),
  };
  if (mode === "plan") return access;
  const [edit] = rules(allow, "Edit");
  if (edit && edit !== "**" && edit !== "*") {
    if (!/^(?:\.\/)?[^/*]+(?:\/[^/*]+)*\/\*\*$/.test(edit) || edit.split("/").includes(".."))
      throw new UsageError(`Error: Invalid permission rule Edit(${edit})`);
    access.writable = edit.slice(0, -3);
  } else if (
    edit ||
    bypass ||
    mode === "acceptEdits" ||
    allow.includes("Edit") ||
    allow.includes("Write")
  )
    access.writable = ".";
  if (
    !access.names.some((name) => name === "Edit" || name === "Write") ||
    deny.includes("Edit") ||
    deny.includes("Edit(*)")
  )
    access.writable = undefined;
  const commands = rules(allow, "Bash");
  const explicit = tools?.includes("Bash") && !mode && !restricted && !allow.length;
  if (
    has("Bash") &&
    !edit &&
    !access.editDeny.length &&
    !access.readDeny.length &&
    (bypass || allow.includes("Bash") || commands.length || explicit)
  ) {
    access.shell = {
      allow: bypass || allow.includes("Bash") ? [] : commands,
      deny: rules(deny, "Bash"),
    };
  }
  return access;
}

/** The project roots and exclusions of an agent-providers permission profile. */
function codexAccess(value: string): Access {
  const entries =
    /^permissions\.sowuu\.filesystem=\{":root"="read",":project_roots"=\{(.+)\}\}$/.exec(
      value,
    )?.[1];
  const invalid = new UsageError("Error parsing -c overrides: invalid permissions profile");
  if (!entries) throw invalid;
  const access: Access = { names: files, readDeny: [], editDeny: [] };
  for (const entry of entries.split(",")) {
    if (entry === '"."="read"') continue;
    const [, path, right] = /^"([^"]+)"="(write|none)"$/.exec(entry) ?? [];
    if (!path) throw invalid;
    if (right === "none") access.readDeny.push(path);
    else if (path === "." || path === "personal") access.writable = path;
    else throw invalid;
  }
  return access;
}
