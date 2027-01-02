import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { compare, readSet, runsIn } from "./compare.ts";
import { factsOf } from "./facts.ts";
import type { Facts } from "./facts.ts";
import type { Verdict } from "./judge.ts";
import { lint } from "./lint.ts";
import { parseChoice } from "./login.ts";
import { Interrupted } from "./outside.ts";
import { reportOf } from "./report.ts";
import { play, storyOf } from "./run.ts";
import type { Config, RunState } from "./run.ts";
import { loadScenario } from "./scenario.ts";
import { abandonAll } from "./stage.ts";
import { Version } from "./version.ts";

const HERE = join(import.meta.dirname, "..");
const PEOPLE = join(HERE, "people");

const HELP = `Lets real agents carry the affairs of invented people on. See scenarios/README.md.

  node scenarios/src/main.ts check [person…]      finds mistakes in the files of a person, or of all
  node scenarios/src/main.ts run <person…|all>    plays their stories, and goes on with those that were interrupted
      --version <dir>       a built checkout of Sowuu (default: this one)
      --label <name>        the name of this set of runs (default: the commit of the version)
      --runs <n>            of each person (default: 1)
      --parallel <n>        at the same time (default: 3)
      --beginnings <n>      how many setups the runs begin from (default: 1)
      --worker, --player, --judge <model>     such as claude:claude-opus-5-6 or codex:gpt-6.3-astra
      --out <dir>           for the results (default: beside this checkout, or $SCENARIOS_OUT)
  node scenarios/src/main.ts recheck <label> [--out <dir>]    updates the facts and reports of finished runs
  node scenarios/src/main.ts compare <label> <label…>    shows several sets in a table
      --out <dir>
`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    version: { type: "string" },
    label: { type: "string" },
    runs: { type: "string", default: "1" },
    parallel: { type: "string", default: "3" },
    beginnings: { type: "string", default: "1" },
    worker: { type: "string", default: "claude:claude-opus-5-6" },
    player: { type: "string", default: "claude:claude-sonnet-5-6" },
    judge: { type: "string", default: "codex:gpt-6.3-astra" },
    out: { type: "string" },
    help: { type: "boolean", short: "h" },
  },
});

/** A person by name, or by the path of a directory, such as one in another worktree. */
function personDir(given: string): string {
  const dir = given.includes("/") ? resolve(given) : join(PEOPLE, given);
  if (fs.existsSync(dir)) return dir;
  throw new Error(`There is no ${dir}`);
}

/** All who take part. A name that begins with `_` is only for trying this program. */
const everybody = () =>
  fs
    .readdirSync(PEOPLE)
    .filter((name) => !name.startsWith("_") && !name.startsWith("."))
    .sort();

function outDir(): string {
  const given = values.out ?? process.env.SCENARIOS_OUT;
  if (given) return resolve(given);
  const top = execFileSync("git", ["-C", HERE, "rev-parse", "--show-toplevel"], {
    encoding: "utf8",
  });
  return `${top.trim()}-stories`;
}

function check(given: string[]): void {
  const people = given.length > 0 ? given : ["_smoke", ...everybody()];
  for (const dir of people.map(personDir)) {
    const { mistakes, doubts } = lint(dir);
    console.log(`${basename(dir)}: ${mistakes.length} mistakes, ${doubts.length} doubts`);
    for (const text of mistakes) console.log(`  MISTAKE  ${text}`);
    for (const text of doubts) console.log(`  doubt    ${text}`);
    if (mistakes.length > 0) process.exitCode = 1;
  }
}

const numberOf = (name: "runs" | "parallel" | "beginnings"): number => {
  const number = Number(values[name]);
  if (Number.isInteger(number) && number > 0) return number;
  throw new Error(`--${name} has to be a number above 0`);
};

function checkedPerson(dir: string) {
  const { mistakes } = lint(dir);
  if (mistakes.length > 0) throw new Error(`${basename(dir)}:\n${mistakes.join("\n")}`);
  return loadScenario(dir);
}

function recheck(args: string[]): void {
  const [label] = args;
  if (args.length !== 1 || !label || label.includes("/") || label === "." || label === "..")
    throw new Error("Name one label to recheck");
  const runs = runsIn(outDir(), label);
  const updates = runs.flatMap((records) => {
    const run = records.read<RunState>("run.json");
    if (run?.phase !== "judged") return [];
    const verdict = records.read<Verdict>("verdict.json");
    if (!verdict || !run.events || fs.statSync(records.path("events.jsonl")).size !== run.events)
      throw new Error(`Incomplete record in ${records.dir}`);
    if (!fs.readdirSync(PEOPLE).includes(run.person))
      throw new Error(`Unknown person in ${records.dir}`);
    const scenario = checkedPerson(join(PEOPLE, run.person));
    const story = storyOf(scenario);
    const previous = records.read<Facts>("facts.json");
    const last = previous?.checkedStory ?? run.story;
    if (story !== last) {
      // Restore the saved checks in memory to verify that nothing else about the person changed.
      const lines = previous?.checks.map(({ line }) => `check: ${line}`).join("\n");
      const truth = scenario.truth.replace(/^check: .*(?:\ncheck: .*)*/m, () => lines ?? "");
      if (!lines || storyOf({ ...scenario, truth }) !== last)
        throw new Error(`Cannot verify that only the checks changed for ${records.dir}`);
    }
    const facts = factsOf(scenario, records);
    if (story !== run.story) facts.checkedStory = story;
    return [{ records, facts, report: reportOf(scenario, facts, verdict, run) }];
  });
  for (const { records, facts, report } of updates) {
    records.write("facts.json", facts);
    records.write("report.md", report);
  }
  console.log(
    `${label}: rechecked ${updates.length} runs, skipped ${runs.length - updates.length} unfinished`,
  );
}

async function run(given: string[]): Promise<void> {
  if (process.platform !== "darwin")
    throw new Error("This runs only on macOS, whose sandbox it uses");
  const names = given.length === 1 && given[0] === "all" ? everybody() : given;
  if (names.length === 0) throw new Error("Name a person, or `all`");
  const people = names.map(personDir).map(checkedPerson);
  const version = new Version(values.version ?? join(HERE, ".."));
  if (version.isBehind) {
    console.warn(
      `${version.dir} has a CLI or desktop build older than its last commit. Run \`pnpm build\` there if that changed Sowuu.`,
    );
  }
  const began = Date.now();
  const config: Config = {
    out: outDir(),
    label: values.label ?? version.name,
    version,
    worker: parseChoice(values.worker),
    player: parseChoice(values.player),
    judge: parseChoice(values.judge),
    beginnings: numberOf("beginnings"),
    minutes: { session: 5, setup: 30, visit: 15 },
    say: (text) => {
      const seconds = Math.round((Date.now() - began) / 1000);
      console.log(`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}  ${text}`);
    },
  };
  // The first run of everybody comes first, so that an early look shows all people.
  const jobs = Array.from({ length: numberOf("runs") }, (_, n) =>
    people.map((scenario) => ({ scenario, n: n + 1 })),
  ).flat();
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.once(signal, () => {
      abandonAll();
      process.exit(130);
    });
  }
  let interruption: Error | undefined;
  const failed: string[] = [];
  const queue = jobs.values();
  const worker = async () => {
    for (const { scenario, n } of queue) {
      if (interruption) return;
      try {
        await play(config, scenario, n);
      } catch (error) {
        if (error instanceof Interrupted) interruption = error;
        else failed.push(`${scenario.name}-${n}: ${(error as Error).stack}`);
        config.say(`${scenario.name}-${n}: ${(error as Error).message}`);
      }
    }
  };
  await Promise.all(Array.from({ length: numberOf("parallel") }, worker));
  if (interruption) {
    console.error(
      `\nThe agents cannot go on: ${interruption.message}\nThe same command goes on later.`,
    );
    process.exitCode = 75;
  }
  if (failed.length > 0) {
    console.error(`\n${failed.join("\n\n")}`);
    process.exitCode = 1;
  }
  const results = readSet(config.out, config.label);
  if (results.length > 0) console.log(`\n${compare([{ label: config.label, runs: results }])}`);
}

const [command, ...args] = positionals;
try {
  if (values.help || !command) console.log(HELP);
  else if (command === "check") check(args);
  else if (command === "run") await run(args);
  else if (command === "recheck") recheck(args);
  else if (command === "compare") {
    console.log(compare(args.map((label) => ({ label, runs: readSet(outDir(), label) }))));
  } else {
    console.error(HELP);
    process.exitCode = 2;
  }
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
