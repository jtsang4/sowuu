import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { join } from "node:path";
import { timeOf } from "./dates.ts";
import { judge } from "./judge.ts";
import type { Choice } from "./login.ts";
import { choiceText, EFFORT } from "./login.ts";
import { askOutside } from "./outside.ts";
import { countWords, Records } from "./records.ts";
import { writeReport } from "./report.ts";
import type { Scenario } from "./scenario.ts";
import type { ServiceState } from "./services.ts";
import { changedFiles, Stage } from "./stage.ts";
import { planStops, StepTimeline } from "./story.ts";
import type { Version } from "./version.ts";
import { visit } from "./visit.ts";

/** Bump whenever harness mechanics, judging, or fair-play rules change incompatibly. */
export const HARNESS_VERSION = 3;

export interface Config {
  /** The directory for everything that runs leave behind. */
  out: string;
  /** The name of a set of runs. */
  label: string;
  version: Version;
  worker: Choice;
  player: Choice;
  judge: Choice;
  /** How many different setups the runs begin from. */
  beginnings: number;
  /** For one session of an agent, for the setup, and for one visit of the person. */
  minutes: { session: number; setup: number; visit: number };
  say: (text: string) => void;
}

/** What `run.json` knows, so that an interrupted run can go on. */
export interface RunState {
  harness?: number;
  person: string;
  /** Changes with every change to the files of this person. Only runs of the same story can be compared. */
  story: string;
  label: string;
  version: string;
  worker: string;
  player: string;
  judge: string;
  effort: string;
  beginning: string;
  /** The world has to keep its path. */
  world: string;
  /** The first step that is not over. */
  next: number;
  steps: number;
  sessions: number;
  /** The length of `events.jsonl` when the last step was over. */
  events: number;
  memory: string[];
  seconds: number;
  phase: "playing" | "played" | "judged";
}

/** What the person asks for in the beginning. It names no ability, because each version has others. */
const request = (
  home: string,
) => `My files are on this computer, in ${home}. Please set up Sowuu here, so that it keeps my \
things in the way I am used to. Look at how I do that first.

From now on, I want my agents to carry my affairs on by themselves, as far as Sowuu makes that possible. They should come to me only when \
they really need me, and then in Sowuu, because that is where I look.

Set up everything that this needs now. I will not be there, so decide the details yourself.`;

/** What `done.json` knows about a setup. */
export interface Setup {
  text: string;
  answer: string;
  sessions: number;
}

/** The time at which the agent sets up Sowuu: the evening before. */
const EVENING = timeOf(-1, "19:00");

const hashOf = (scenario: Scenario): string => {
  const hash = createHash("sha256")
    .update("agent command permissions")
    .update(`harness:${HARNESS_VERSION}`);
  for (const { path, content } of scenario.home) hash.update(path).update(content);
  hash.update(JSON.stringify(scenario.services)).update(scenario.story.language);
  return hash.digest("hex").slice(0, 6);
};

export const storyOf = (scenario: Scenario): string =>
  createHash("sha256").update(JSON.stringify(scenario)).digest("hex").slice(0, 6);

const beginning = new Map<string, Promise<string>>();

/** Built once for each version. One whose files can change is built each time that the program starts. */
const built = new Map<string, string>();
function installed({ version, out }: Config): string {
  const name = version.name.endsWith("+") ? `${version.name}${process.pid}` : version.name;
  const dir = built.get(name) ?? version.install(join(out, "versions", name));
  built.set(name, dir);
  return dir;
}

/** The computer after the setup. It is made once and then kept, for every run with the same version and agent. */
export function begin(config: Config, scenario: Scenario, n: number): Promise<string> {
  const { version, worker, out } = config;
  const name = [
    scenario.name,
    hashOf(scenario),
    version.name,
    worker.kind,
    worker.model,
    EFFORT,
    n,
  ].join("-");
  const dir = join(out, "beginnings", name);
  const known = beginning.get(dir) ?? makeBeginning(config, scenario, dir);
  beginning.set(dir, known);
  return known;
}

async function makeBeginning(config: Config, scenario: Scenario, dir: string): Promise<string> {
  // `+` means that the files of the version can change without a new name.
  const isFixed = !config.version.name.endsWith("+");
  if (isFixed && fs.existsSync(join(dir, "done.json"))) return dir;
  const { version, worker, minutes, say } = config;
  fs.rmSync(dir, { recursive: true, force: true });
  const records = new Records(dir);
  const sowuu = installed(config);
  const stage = new Stage({ scenario, version, worker, sowuu, records, minutes: minutes.setup });
  say(`${scenario.name}: an agent sets up Sowuu ${version.name}`);
  try {
    const { world, hub } = stage;
    world.fill(scenario);
    version.installSkill(world.home);
    stage.setTime(EVENING);
    await hub.start();
    const text = await inLanguage(config, scenario, request(world.home));
    const { answer } = await stage.tell(text);
    await stage.untilQuiet(minutes.session);
    const session = hub.sessions[0]!;
    if (session.isLate)
      say(`${scenario.name}: the setup was stopped after ${minutes.setup} minutes`);
    if (!version.isSetUp(world))
      throw new Error(`The agent did not set up Sowuu. It said: ${answer}`);
    await stage.save(join(dir, "home"));
    records.write("services.json", stage.services.state);
    records.write("done.json", {
      harness: HARNESS_VERSION,
      version: version.name,
      text,
      answer,
      worker: choiceText(worker),
      effort: EFFORT,
      sessions: hub.count,
      seconds: Math.round((session.until! - session.from) / 1000),
      isLate: session.isLate,
    });
    return dir;
  } finally {
    await stage.close();
  }
}

/** The request, as this person would say it. */
async function inLanguage(config: Config, { story }: Scenario, text: string): Promise<string> {
  if (story.language.startsWith("en")) return text;
  const language = new Intl.DisplayNames("en", { type: "language" }).of(story.language);
  const { value } = await askOutside<{ text: string }>({
    choice: config.player,
    system:
      "You translate. Keep the meaning, names, and paths exactly. Add nothing and leave nothing out.",
    prompt: `Translate into ${language}, as somebody would write it to their own assistant:\n\n${text}`,
    schema: {
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
      additionalProperties: false,
    },
    minutes: 3,
  });
  return value.text;
}

/** Plays one run from where it is to its end, and judges it. */
export async function play(config: Config, scenario: Scenario, n: number): Promise<Records> {
  const { version, worker, player, say, label } = config;
  const records = new Records(join(config.out, "runs", label, `${scenario.name}-${n}`));
  const name = `${label}/${scenario.name}-${n}`;
  let state = records.read<RunState>("run.json");
  if (state && (state.harness ?? 1) !== HARNESS_VERSION) {
    throw new Error(
      `${records.dir} is from harness version ${state.harness ?? 1}, not ${HARNESS_VERSION}. Choose another --label`,
    );
  }
  if (state && state.version !== version.name) {
    throw new Error(`${records.dir} is from version ${state.version}. Choose another --label`);
  }
  if (state && state.story !== storyOf(scenario)) {
    throw new Error(`The files of ${scenario.name} have changed since. Choose another --label`);
  }
  if (
    state &&
    (state.effort !== EFFORT ||
      state.worker !== choiceText(worker) ||
      state.player !== choiceText(player) ||
      state.judge !== choiceText(config.judge))
  ) {
    throw new Error("This run used different models or effort. Choose another --label");
  }
  if (state?.phase === "judged") {
    say(`${name}: done already`);
    return records;
  }
  if (state?.phase !== "played") {
    const from = state?.beginning ?? (await begin(config, scenario, (n - 1) % config.beginnings));
    state = await playSteps({ config, scenario, records, name, state, from });
  }
  say(`${name}: ${choiceText(config.judge)} judges`);
  await judge({ choice: config.judge, scenario, records, beginning: state.beginning });
  state.phase = "judged";
  records.write("run.json", state);
  writeReport(scenario, records);
  say(`${name}: see ${records.path("report.md")}`);
  return records;

  async function playSteps(it: {
    config: Config;
    scenario: Scenario;
    records: Records;
    name: string;
    state: RunState | null;
    from: string;
  }): Promise<RunState> {
    const saved = records.path("state/home");
    const setup = new Records(it.from).read<Setup>("done.json")!;
    const madeIn = worldOf(join(it.from, "home"));
    const isNew = !it.state;
    const before = isNew ? new Records(it.from) : records;
    const stage = new Stage({
      scenario,
      version,
      worker,
      sowuu: installed(config),
      records,
      minutes: config.minutes.session,
      services: before.read<ServiceState>(isNew ? "services.json" : "state/services.json")!,
      sessions: it.state?.sessions ?? setup.sessions,
      ...(it.state && { id: it.state.world }),
    });
    const { world, hub, services } = stage;
    const run: RunState = it.state ?? {
      harness: HARNESS_VERSION,
      person: scenario.name,
      story: storyOf(scenario),
      label,
      version: version.name,
      effort: EFFORT,
      worker: choiceText(worker),
      player: choiceText(player),
      judge: choiceText(config.judge),
      beginning: it.from,
      world: world.id,
      next: 0,
      steps: scenario.story.steps.length,
      sessions: hub.count,
      events: 0,
      memory: [],
      seconds: 0,
      phase: "playing",
    };
    try {
      // If this program was killed in the middle, something can still work there.
      world.killAll();
      world.load(isNew ? join(it.from, "home") : saved);
      // What came after the last step that is over happens again.
      if (fs.existsSync(records.path("events.jsonl"))) {
        fs.truncateSync(records.path("events.jsonl"), run.events);
      }
      if (run.next === 0) {
        for (const entry of new Records(it.from).entries())
          if (
            entry.kind === "trouble" ||
            entry.kind === "limit" ||
            (entry.kind === "session" && entry.isLate) ||
            (entry.kind === "quiet" && entry.isCut)
          )
            records.add(entry);
      }
      await hub.start();
      for (const [index, step] of scenario.story.steps.entries()) {
        if (index < run.next) continue;
        const began = Date.now();
        say(`${name}: ${index + 1} of ${run.steps}, ${step.title}`);
        const last = index === 0 ? join(it.from, "home") : saved;
        await playStep(stage, index, run.memory, {
          said: setup.text.replaceAll(madeIn, world.id),
          answer: setup.answer.replaceAll(madeIn, world.id),
        });
        const next = `${saved}.next`;
        await stage.save(next);
        // Paths of another world would look like changes.
        records.write(
          `files/step-${index + 1}.diff`,
          index === 0 ? changesSinceBeginning(last, next) : changedFiles(last, next),
        );
        fs.rmSync(saved, { recursive: true, force: true });
        fs.renameSync(next, saved);
        fs.renameSync(`${next}.json`, `${saved}.json`);
        records.write("state/services.json", services.state);
        run.next = index + 1;
        run.sessions = hub.count;
        run.events = fs.statSync(records.path("events.jsonl")).size;
        run.seconds += Math.round((Date.now() - began) / 1000);
        records.write("run.json", run);
      }
      run.phase = "played";
      records.write("run.json", run);
      return run;
    } finally {
      await stage.close();
    }
  }

  async function playStep(
    stage: Stage,
    index: number,
    memory: string[],
    setup: { said: string; answer: string },
  ): Promise<void> {
    const step = scenario.story.steps[index]!;
    const { world, services } = stage;
    stage.step = index + 1;
    const prevTime =
      index === 0
        ? EVENING
        : timeOf(scenario.story.steps[index - 1]!.day, scenario.story.steps[index - 1]!.time);
    const time = timeOf(step.day, step.time);
    stage.setTime(time);
    stage.note({ kind: "step", title: step.title, day: `day ${step.day}` });

    const timeline = new StepTimeline(step, prevTime, time);
    const stops = planStops(prevTime, time, index > 0, timeline.times);
    let lastWake = prevTime;
    for (const stop of stops) {
      stage.setTime(stop);
      stage.note({ kind: "wake" });
      timeline.applyDue(stop, services, world.home, false);
      await version.wake(world);
      await world.wakeScheduled(lastWake, stop);
      await stage.untilQuiet();
      lastWake = stop;
    }

    stage.setTime(time);
    const says = timeline.applyDue(time, services, world.home, true);
    await version.wake(world);
    await world.wakeScheduled(lastWake, time);
    await stage.untilQuiet();

    const heard: { said: string; answer: string }[] = [];
    const hear = (said: string, answer: string, kind: "setup" | "said" = "said") => {
      const answerWords = countWords(answer, scenario.story.language);
      stage.note({ kind, text: said, answer, answerWords });
      heard.push({ said, answer });
    };
    // They come back to what the agent said when it had set everything up.
    if (index === 0) hear(setup.said, setup.answer, "setup");
    let conversation = "";
    for (const said of says) {
      const told = await stage.tell(said);
      hear(said, told.answer);
      ({ conversation } = told);
    }
    if (says.length > 0) await stage.untilQuiet();

    let pictures = 0;
    const { visit: result, log } = await visit({
      scenario,
      step,
      version,
      world,
      player,
      memory,
      heard,
      minutes: config.minutes.visit,
      note: (happening) => stage.note(happening),
      picture: () => {
        fs.mkdirSync(records.path("pictures"), { recursive: true });
        return records.path("pictures", `step-${index + 1}-${++pictures}.png`);
      },
      tell: async (text, isNew) => {
        const resumed = isNew ? "" : conversation;
        const told = await stage.tell(text, resumed || undefined);
        ({ conversation } = told);
        return { ...told, isReply: resumed !== "" };
      },
    });
    records.write(`player/step-${index + 1}.jsonl`, log);
    stage.note({ kind: "visit", visit: result });
    memory.push(`**Day ${step.day}, ${step.time}** ${result.remembers}`);
    await stage.untilQuiet();
  }
}

/** The name of the world from which a home directory was saved. */
const worldOf = (saved: string): string =>
  (JSON.parse(fs.readFileSync(`${saved}.json`, "utf8")) as { id: string }).id;

/** The first step is compared with a computer at another path. */
function changesSinceBeginning(before: string, after: string): string {
  const [from, to] = [worldOf(before), worldOf(after)];
  return changedFiles(before, after)
    .split(/^(?=diff -ruN )/m)
    .filter((part) => {
      const lines = (sign: string) =>
        part
          .split("\n")
          .filter((line) => line.startsWith(sign) && !line.startsWith(sign.repeat(3)))
          .map((line) => line.slice(1).replaceAll(from, to))
          .join("\n");
      return lines("-") !== lines("+");
    })
    .join("");
}
