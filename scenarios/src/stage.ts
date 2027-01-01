import { spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { Hub } from "./hub.ts";
import type { Session } from "./hub.ts";
import type { Choice } from "./login.ts";
import { abandonOutside, Interrupted, isInterruption } from "./outside.ts";
import { transcriptOf } from "./records.ts";
import type { Happening, Records } from "./records.ts";
import type { Scenario } from "./scenario.ts";
import { Services } from "./services.ts";
import type { ServiceState } from "./services.ts";
import { stamp } from "./dates.ts";
import type { StepTimeline } from "./story.ts";
import type { Version } from "./version.ts";
import { World } from "./world.ts";

/** Nothing has begun for this long, so nothing will. Sowuu waits two seconds before it reacts to a change. */
const QUIET = 7000;

export interface StageOptions {
  scenario: Scenario;
  version: Version;
  worker: Choice;
  /** The installed package of this version. */
  sowuu: string;
  records: Records;
  /** To go on with a run, its world has to have the same path. */
  id?: string;
  services?: ServiceState;
  sessions?: number;
  /** For the setup this is longer than for a moment of the story. */
  minutes: number;
}

const open = new Set<Stage>();

/** When somebody stops this program, nothing may go on without it. What is saved already stays. */
export function abandonAll(): void {
  abandonOutside();
  for (const { world } of open) world.remove();
}

/** The computer of a person with everything around it: services, agents, and the log of what happens. */
export class Stage {
  readonly world: World;
  readonly services: Services;
  readonly hub: Hub;
  step = 0;
  readonly #options: StageOptions;
  #interruption: string | undefined;
  #since = Date.now();

  constructor(options: StageOptions) {
    this.#options = options;
    open.add(this);
    const { scenario, worker } = options;
    this.services = new Services(scenario.services, options.services);
    this.world = new World(
      {
        person: scenario.name,
        services: scenario.services.map(({ name }) => name),
        worker,
        sowuu: options.sowuu,
      },
      options.id,
    );
    const { clock, env, socket, sandbox } = this.world;
    this.hub = new Hub({
      socket,
      worker,
      sessions: this.world.sessions,
      sandbox,
      clock,
      services: this.services,
      processes: () => this.world.processes(),
      env,
      milliseconds: () => options.minutes * 60_000,
      // Time is the limit that counts. This one ends an agent that goes round in circles quickly.
      turns: options.minutes * 20,
      step: () => this.step,
      onLimit: () => this.note({ kind: "limit" }),
      onRefused: (text) => this.note({ kind: "trouble", text }),
      onSession: (session, what) => this.#record(session, what),
      ...(options.sessions !== undefined && { first: options.sessions }),
    });
  }

  /** Validates sessions, sets the world's clock, and starts a new timestamp window for files written next. */
  setTime(time: number): void {
    this.world.checkSessions();
    this.world.clock.set(time);
    this.#since = Date.now();
  }

  note(happening: Happening): void {
    const time = stamp(this.world.clock.now());
    this.#options.records.add({ step: this.step, time, ...happening });
  }

  #record(session: Session, what: "start" | "end"): void {
    const { id, startedBy, parent, from, until, code, isLate, input, out, log } = session;
    const seconds = until === null ? undefined : Math.round((until - from) / 1000);
    this.note({
      kind: "session",
      id,
      startedBy,
      parent,
      what,
      ...(what === "end" && { seconds: seconds!, code, isLate }),
    });
    if (what === "start") return;
    const conversation = /"session_id":"([\w-]+)"|session id: (\S+)/.exec(`${out}\n${log}`);
    const name = conversation?.[1] ?? conversation?.[2];
    if (name) this.world.shiftTimes(this.#since, name);
    const { records } = this.#options;
    records.write(`sessions/${id}.jsonl`, out);
    records.write(
      `sessions/${id}.md`,
      `# ${id}, started by ${startedBy}\n\n${transcriptOf(input || session.args.join(" "), out, log)}`,
    );
    const error = errorOf(session);
    if (error && isInterruption(error)) this.#interruption = error;
  }

  /** An agent that cannot go on is no result. Whoever runs this can continue later. */
  checkInterruption(): void {
    if (this.#interruption) throw new Interrupted(this.#interruption);
  }

  /** Waits until Sowuu and all agents have finished what they began. */
  async untilQuiet(minutes = this.#options.minutes, quiet = QUIET): Promise<void> {
    const { version } = this.#options;
    const began = Date.now();
    let isCut = false;
    let since = began;
    for (;;) {
      await sleep(Math.min(500, Math.max(50, Math.floor(quiet / 4))));
      this.world.checkSessions();
      const late = Date.now() - began > minutes * 60_000;
      if (late) {
        isCut = true;
        this.hub.killAll();
        this.world.killActiveProcesses();
        for (let n = 0; n < 20 && this.hub.running.length > 0; n++) await sleep(500);
        break;
      }
      since = Math.max(since, this.hub.lastChange);
      if (this.hub.running.length > 0 || this.world.activeProcesses().length > 0)
        since = Date.now();
      if (Date.now() - since < quiet) continue;
      if (await version.isBusy(this.world)) {
        since = Date.now();
        continue;
      }
      if (
        this.hub.running.length === 0 &&
        this.world.activeProcesses().length === 0 &&
        Date.now() - Math.max(since, this.hub.lastChange) >= quiet
      )
        break;
      since = Date.now();
    }
    if (!isCut) this.world.shiftTimes(this.#since);
    this.note({ kind: "quiet", seconds: Math.round((Date.now() - began) / 1000), isCut });
    this.checkInterruption();
  }

  /** Lets the person start an agent and waits for what it says at the end. */
  async tell(
    text: string,
    resume?: string,
  ): Promise<{ id: string; conversation: string; answer: string }> {
    this.world.checkSessions();
    const { id, conversation, answer, isLate, code, log } = await this.hub.tell(text, resume);
    this.world.checkSessions();
    this.checkInterruption();
    if (isLate) return { id, conversation: "", answer: "(It took too long, so it was stopped.)" };
    if (code !== 0) throw new Error(`The agent stopped: ${answer || log}`);
    return { id, conversation, answer };
  }

  /** A daemon with the old clock must never see the next arrivals. */
  async wake(from: number, to: number, timeline: StepTimeline, visit: boolean): Promise<string[]> {
    await this.#sleep();
    this.setTime(to);
    if (!visit) this.note({ kind: "wake" });
    const says = timeline.applyDue(to, this.services, this.world.home, visit);
    await this.#options.version.start(this.world);
    await this.world.wakeScheduled(from, to);
    await this.untilQuiet();
    return says;
  }

  async #sleep(): Promise<void> {
    await this.#options.version.stop(this.world);
    this.world.killAll();
  }

  async save(to: string): Promise<void> {
    await this.#sleep();
    this.world.save(to);
  }

  async close(): Promise<void> {
    open.delete(this);
    await this.#options.version.stop(this.world).catch(() => {});
    await this.hub.stop();
    this.world.remove();
  }
}

/** What an agent says when it could not work, and not what it says about its work. */
function errorOf({ code, out, log }: Session): string | null {
  if (code === 0) return null;
  const line = out.split("\n").findLast((text) => text.includes('"type":"result"'));
  if (!line) return log.slice(-2000);
  const result = JSON.parse(line) as { is_error?: boolean; result?: string };
  return result.is_error ? (result.result ?? log) : null;
}

/** What changed in the files of the person, without what belongs to programs. */
export function changedFiles(before: string, after: string): string {
  const hidden = [
    ".claude",
    ".codex",
    ".sowuu",
    "Library",
    ".npm",
    ".cache",
    "skills",
    ".DS_Store",
  ];
  const { stdout } = spawnSync(
    "/usr/bin/diff",
    ["-ruN", ...hidden.map((name) => `--exclude=${name}`), before, after],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  // The name of the one can begin with that of the other.
  const text = stdout.replaceAll(after, "after").replaceAll(before, "before");
  return text.length > 200_000 ? `${text.slice(0, 200_000)}\n… (cut)\n` : text;
}
