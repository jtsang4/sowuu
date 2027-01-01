import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { text } from "node:stream/consumers";
import { isDeepStrictEqual } from "node:util";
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
      const { kind, args } = body as Begin;
      if (kind === "claude") {
        if (isDeepStrictEqual(args, ["--help"])) return { code: 0, out: CLAUDE_HELP };
        if (isDeepStrictEqual(args, ["auth", "status"]))
          return { code: 0, out: '{"loggedIn":true}\n' };
      }
      return this.#begin(body as Begin, false).catch((error: Error) => {
        const message = `Agent call failed: ${error.message}`;
        this.#options.onRefused?.(message);
        return { error: message };
      });
    }
    if (path === "/service") {
      const { service, args, ppid } = body as { service: string; args: string[]; ppid: number };
      const { clock, services, step } = this.#options;
      const caller = this.#sessionOf(ppid)?.id ?? "sowuu";
      return services.run(service, args, { time: clock.now(), step: step(), caller });
    }
    if (path === "/processes") {
      const { name, args } = body as { name: string; args: string[] };
      return listProcesses(name, args, new Set(this.#options.processes()));
    }
    throw new Error(`There is no ${path}`);
  }

  tell(input: string, resume?: string) {
    const { worker, env } = this.#options;
    return this.#begin(
      { kind: worker.kind, cwd: env.HOME!, ppid: 0, args: [], input },
      true,
      resume,
    );
  }

  async #begin({ kind, args, cwd, ppid, input }: Begin, person: boolean, resume?: string) {
    const { clock, env, sandbox, milliseconds, step, onSession, worker, turns } = this.#options;
    if (
      kind !== worker.kind ||
      typeof input !== "string" ||
      !Array.isArray(args) ||
      !args.every((it) => typeof it === "string")
    )
      throw new Error("Invalid agent request");
    cwd = resolve(cwd);
    if (cwd !== env.HOME && !cwd.startsWith(env.HOME + sep))
      throw new Error("Outside the home directory");
    const plan = person
      ? { prompt: input, format: "text", turns, schema: undefined, more: "", writable: undefined }
      : planOf(kind, args, input, turns);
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
      !plan.writable &&
        `Use the shell to work on the user's computer, whose home directory is ${env.HOME}.`,
      clock.told(),
      plan.more,
      history,
    ]
      .filter(Boolean)
      .join("\n\n");
    try {
      const shell = terminal(cwd, env, sandbox, (pid) => this.#pids.set(pid, session));
      const offered = plan.writable ? fileTools(cwd, env.HOME!, plan.writable) : { shell };
      const result = await withTools(
        offered,
        (tools) =>
          askClient({
            choice: worker,
            workerHome: plan.writable ? undefined : env.HOME,
            limited: !!plan.writable,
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
      const line = out.trim().split("\n").at(-1) ?? "";
      const reply = plan.format === "stream-json" ? out : plan.format === "json" ? line : answer;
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

/** Interpret an agent call as data. No flags from inside are passed through to a logged-in client. */
export function planOf(kind: AgentKind, args: string[], input: string, turns: number) {
  let format = "text",
    more = "",
    schema: object | undefined;
  const rest = [...args];
  const writable =
    kind === "claude" && rest.includes("--restricted") ? restricted(rest) : undefined;
  if (kind === "codex" && rest.shift() !== "exec")
    throw new Error(`Unsupported codex command: ${args[0] ?? "(none)"}`);
  if (kind === "claude" && !rest.includes("-p") && !rest.includes("--print"))
    throw new Error(`Unsupported Claude command: ${args[0] ?? "(none)"}`);
  const prompts = [];
  while (rest.length) {
    const arg = rest.shift()!;
    const name = arg.split("=")[0]!;
    const take = () => (arg.includes("=") ? arg.slice(name.length + 1) : (rest.shift() ?? ""));
    if (
      [
        "-p",
        "--print",
        "--no-session-persistence",
        "--ephemeral",
        "--dangerously-skip-permissions",
        "--dangerously-bypass-approvals-and-sandbox",
        "--skip-git-repo-check",
        "--verbose",
        "-",
      ].includes(arg)
    )
      continue;
    if (kind === "codex" && name === "--color" && take() === "never") continue;
    if (kind === "codex" && name === "--json") format = "stream-json";
    else if (name === "--output-format") format = take();
    else if (name === "--json-schema") schema = JSON.parse(take()) as object;
    else if (name === "--append-system-prompt") more = take();
    else if (name === "--max-turns") turns = Math.min(turns, Number(take()));
    else if (name === "--model" || name === "-m") take();
    else if (name.startsWith("-")) throw new Error(`Unknown option: ${name}`);
    else prompts.push(arg);
  }
  if (!["text", "json", "stream-json"].includes(format))
    throw new Error("Unsupported output format");
  if (!Number.isInteger(turns) || turns < 1) throw new Error("Invalid turn count");
  return {
    format,
    more,
    schema,
    turns,
    writable,
    prompt: [...prompts, input].filter(Boolean).join("\n"),
  };
}

const CLAUDE_HELP =
  "claude -p --model --output-format --json-schema --no-session-persistence --dangerously-skip-permissions " +
  "--restricted --strict-mcp-config --tools --permission-mode --permission-prompts --settings --allowedTools --safe-mode --disallowedTools\n";

/** Accept only the file-only policy that agent-providers declares. */
function restricted(args: string[]): "personal" | "." {
  const at = args.indexOf("--restricted");
  const json = args[at + 9] ?? "";
  const personal = args[at + 11] === "Edit(personal/**)";
  const policy = [
    "--restricted",
    "--strict-mcp-config",
    "--tools",
    "Read,Glob,Grep,Edit,Write",
    "--permission-mode",
    "dontAsk",
    "--permission-prompts",
    "none",
    "--settings",
    json,
    "--allowedTools",
    personal ? "Edit(personal/**)" : "Edit(**)",
    "--safe-mode",
    "--disallowedTools",
    "mcp__*",
  ];
  const deny = [
    ".*",
    "CLAUDE.md",
    "CLAUDE.local.md",
    "AGENTS.md",
    "AGENTS.override.md",
    "GEMINI.md",
  ].map((name) => `Edit(${name})`);
  if (
    !isDeepStrictEqual(args.splice(at, policy.length), policy) ||
    !isDeepStrictEqual(JSON.parse(json), { disableAllHooks: true, permissions: { deny }, env: {} })
  )
    throw new Error("Unsupported --restricted options");
  return personal ? "personal" : ".";
}
