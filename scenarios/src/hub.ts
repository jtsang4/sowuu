import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { text } from "node:stream/consumers";
import type { Clock } from "./clock.ts";
import { programOf } from "./login.ts";
import type { AgentKind } from "./login.ts";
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
  pid: number;
  ppid: number;
}
interface End {
  id: string;
  code: number;
  isLate: boolean;
  input: string;
  out: string;
  log: string;
}

export interface HubOptions {
  socket: string;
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
  readonly #mine = new Set<number>();
  #count: number;
  lastChange = Date.now();

  constructor(options: HubOptions) {
    this.#options = options;
    this.#count = options.first ?? 0;
    this.#server = createServer((request, response) => {
      void (async () => {
        const body = JSON.parse(await text(request)) as never;
        const answer = this.#answer(request.url ?? "", body);
        response.end(JSON.stringify(answer));
      })().catch((error: Error) => response.end(JSON.stringify({ error: error.message })));
    });
  }

  async start(): Promise<void> {
    fs.rmSync(this.#options.socket, { force: true });
    await new Promise<void>((resolve) => this.#server.listen(this.#options.socket, resolve));
  }

  async stop(): Promise<void> {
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

  /** A session with this process was started for the person. */
  isForPerson(pid: number): void {
    this.#mine.add(pid);
  }

  killAll(): void {
    for (const [pid, { until }] of this.#pids) {
      if (until !== null) continue;
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        // It has just ended.
      }
    }
  }

  #answer(path: string, body: unknown): unknown {
    if (path === "/begin") return this.#begin(body as Begin);
    if (path === "/end") return this.#end(body as End);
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

  #begin({ kind, args, cwd, pid, ppid }: Begin): unknown {
    const { clock, env, sandbox, milliseconds, step, onSession } = this.#options;
    const plan = planOf(kind, args, clock.told(), this.#options.turns);
    const parent = this.#sessionOf(ppid);
    // A question such as `claude --version` is no session.
    if (!plan.isSession) {
      const command = programOf(kind);
      return { id: null, command, args, env, sandbox, milliseconds: 60_000, reply: null };
    }
    const session: Session = {
      id: `a${++this.#count}`,
      kind,
      startedBy: this.#mine.has(pid) ? "person" : parent ? "agent" : "sowuu",
      parent: parent?.id ?? null,
      cwd,
      args,
      step: step(),
      from: clock.now(),
      until: null,
      input: "",
      out: "",
      log: "",
      code: null,
      isLate: false,
    };
    this.sessions.push(session);
    this.#pids.set(pid, session);
    this.lastChange = Date.now();
    onSession(session, "start");
    return {
      id: session.id,
      command: programOf(kind),
      args: plan.args,
      env,
      sandbox,
      milliseconds: milliseconds(),
      reply: plan.reply,
    };
  }

  #end({ id, ...said }: End): unknown {
    const session = this.sessions.find((it) => it.id === id);
    if (!session) return {};
    Object.assign(session, said, { until: this.#options.clock.now() });
    session.isLate ||= said.out.includes('"subtype":"error_max_turns"');
    this.lastChange = Date.now();
    this.#options.onSession(session, "end");
    return {};
  }

  /** The session in which a process runs, however deep. */
  #sessionOf(pid: number): Session | undefined {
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
  const isKill = name === "pkill";
  const signal = isKill ? args.find((arg) => /^-(\d+|[A-Z]+\d?)$/.test(arg)) : undefined;
  const program = name === "ps" ? "/bin/ps" : "/usr/bin/pgrep";
  const given = args.filter((arg) => arg !== signal);
  const { stdout } = spawnSync(program, given, { encoding: "utf8", maxBuffer: 2 ** 28 });
  const numbers = (text: string) => (text.match(/\d+/g) ?? []).map(Number);
  // With `-p`, the columns need not have the number of the process, but the arguments do.
  const asked = name === "ps" ? /(?:^| )-\w*p ?([\d, ]+)/.exec(args.join(" "))?.[1] : undefined;
  const isMine = asked
    ? () => numbers(asked).every((pid) => mine.has(pid))
    : (line: string) => numbers(line.slice(0, 30)).some((pid) => mine.has(pid));
  const lines = stdout.split("\n").filter(Boolean);
  const found = lines.filter(
    (line, n) => (name === "ps" && n === 0 && !/\d/.test(line)) || isMine(line),
  );
  if (isKill) {
    for (const line of found) {
      try {
        process.kill(Number.parseInt(line, 10), signalOf(signal));
      } catch {
        // It has just ended.
      }
    }
  }
  const out = isKill || found.length === 0 ? "" : `${found.join("\n")}\n`;
  return { out, code: found.length > 0 ? 0 : 1 };
}

const signalOf = (text = "-TERM"): NodeJS.Signals | number =>
  /\d/.test(text) && !/[A-Z]/.test(text)
    ? Number(text.slice(1))
    : (`SIG${text.slice(1).replace(/^SIG/, "")}` as NodeJS.Signals);

export interface Plan {
  isSession: boolean;
  args: string[];
  /** What the caller expects on the standard output. Null: as the program writes it. */
  reply: "text" | "json" | null;
}

/** How to start the real program, so that it knows the date of the story and everything that it does is in the log. */
export function planOf(kind: AgentKind, args: string[], told: string, turns: number): Plan {
  if (kind === "codex") {
    if (!["exec", "e"].includes(args[0] ?? "")) return { isSession: false, args, reply: null };
    const setting = `developer_instructions=${JSON.stringify(told)}`;
    return { isSession: true, args: [args[0]!, "-c", setting, ...args.slice(1)], reply: null };
  }
  const isPrint = args.includes("-p") || args.includes("--print");
  if (!isPrint) return { isSession: false, args, reply: null };
  const rest = [...args];
  const take = (name: string): string | undefined => {
    const at = rest.findIndex((arg) => arg === name || arg.startsWith(`${name}=`));
    if (at < 0) return undefined;
    const [found] = rest.splice(at, 1);
    return found!.includes("=") ? found!.slice(name.length + 1) : rest.splice(at, 1)[0];
  };
  const format = take("--output-format") ?? "text";
  const more = take("--append-system-prompt");
  const isVerbose = rest.includes("--verbose");
  const limit = Math.min(turns, Number(take("--max-turns") ?? turns));
  return {
    isSession: true,
    // The prompt can be the last argument, so these come first.
    args: [
      "--output-format",
      "stream-json",
      ...(isVerbose ? [] : ["--verbose"]),
      "--max-turns",
      String(limit),
      "--append-system-prompt",
      [more, told].filter(Boolean).join("\n\n"),
      ...rest,
    ],
    reply: format === "stream-json" ? null : (format as "text" | "json"),
  };
}
