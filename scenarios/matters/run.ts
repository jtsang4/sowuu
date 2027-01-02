import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { choiceText, parseChoice } from "../src/login.ts";
import { Interrupted } from "../src/outside.ts";
import { transcriptOf } from "../src/records.ts";
import { abandonActiveAgents, runFreshAgent } from "./src/agent.ts";
import { evaluateProgramChecks, takeSnapshot } from "./src/checks.ts";
import {
  findHarnessMismatch,
  findJudgeMismatch,
  formatComparison,
  formatLabelReport,
  loadLabelSet,
  parseRunRecord,
} from "./src/compare.ts";
import { listPeople, loadPerson, validateLoadedPerson } from "./src/fixtures.ts";
import type { LoadedPerson } from "./src/fixtures.ts";
import { judgeRequestRun } from "./src/judge.ts";
import { scoreRun } from "./src/metrics.ts";
import type { RequestRunRecord, RequestTruth } from "./src/types.ts";
import {
  closeAllWorlds,
  harnessVersion,
  inspectSowuuCheckout,
  installSowuuCli,
  MatterWorld,
} from "./src/world.ts";
import type { SowuuCheckout } from "./src/world.ts";

const HERE = import.meta.dirname;

const HELP = `Measure whether a fresh agent can take up a matter that has run for weeks.

Usage:
  node scenarios/matters/run.ts --sowuu <built checkout> --person <name|all> [--repeat 2]
  node scenarios/matters/run.ts --no-sowuu --person <name|all> [--repeat 2]
  node scenarios/matters/run.ts compare <labelA> <labelB> [...] [--out <dir>] [--person <name>]
  node scenarios/matters/run.ts check [person...]
  node scenarios/matters/run.ts recheck <label> [--out <dir>]
  node scenarios/matters/run.ts rejudge <label> [--judge <model>] [--person <name>] [--request <id>] [--parallel <n>] [--force] [--out <dir>]

Options:
  --sowuu <dir>       Built Sowuu checkout to test
  --no-sowuu          Run without Sowuu (plain agent baseline)
  --person <name>     Person name (devon, xiaoyun, chiara), comma-separated list, or "all" (default: all)
  --request <id>      Run only selected request id(s), comma-separated (e.g. devon-1,xiaoyun-3)
  --repeat <n>        Number of repeats per person (default: 1)
  --parallel <n>      Concurrent fresh-agent runs (default: 3)
  --agent <model>     Fresh agent model (default: claude:claude-sonnet-5-6)
  --effort <level>    Reasoning effort for fresh agent (default: high)
  --judge <model>     Judge model (default: claude:claude-opus-5-5)
  --label <name>      Name for this result set (default: sowuu commit or "no-sowuu")
  --out <dir>         Output directory (default: <repo-root>-matters or $MATTERS_OUT)
  --minutes <n>       Timeout per request in minutes (default: 8)
  --force             Re-run even when a matching saved result exists
  --allow-mixed-harness  Compare runs built by different harness versions anyway
  --dry-run           Build worlds and validate fixtures without calling models
  -h, --help          Show this help
`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    sowuu: { type: "string" },
    "no-sowuu": { type: "boolean", default: false },
    person: { type: "string", default: "all" },
    request: { type: "string" },
    repeat: { type: "string", default: "1" },
    parallel: { type: "string", default: "3" },
    agent: { type: "string", default: "claude:claude-sonnet-5-6" },
    effort: { type: "string", default: "high" },
    judge: { type: "string", default: "claude:claude-opus-5-5" },
    label: { type: "string" },
    out: { type: "string" },
    minutes: { type: "string", default: "8" },
    force: { type: "boolean", default: false },
    "dry-run": { type: "boolean", default: false },
    "allow-mixed-harness": { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
  },
});

function defaultOutDir(): string {
  const given = values.out ?? process.env.MATTERS_OUT;
  if (given) return resolve(given);
  const top = execFileSync("git", ["-C", HERE, "rev-parse", "--show-toplevel"], {
    encoding: "utf8",
  }).trim();
  return `${top}-matters`;
}

function parsePositiveInt(name: string, raw: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new Error(`--${name} must be a positive integer`);
  return n;
}

function resolvePeopleArg(raw: string): string[] {
  const all = listPeople();
  if (raw === "all") return all;
  const names = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const name of names) {
    if (!all.includes(name)) {
      throw new Error(`Unknown person "${name}". Available: ${all.join(", ")}`);
    }
  }
  return names;
}

function resolveRequestsArg(raw: string | undefined): Set<string> | null {
  if (!raw) return null;
  const ids = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return ids.length > 0 ? new Set(ids) : null;
}

async function cmdCheck(args: string[]): Promise<void> {
  const names = args.length > 0 ? args : listPeople();
  let failed = 0;
  for (const name of names) {
    const loaded = await loadPerson(name);
    const errors = validateLoadedPerson(loaded);
    console.log(
      `${name}: ${loaded.truth.requests.length} requests, ${loaded.fixture.noiseCount} noise items, ` +
        `truth=${loaded.truthHash}, ${errors.length} errors`,
    );
    for (const err of errors) console.log(`  ERROR  ${err}`);
    if (errors.length > 0) failed++;
  }
  if (failed > 0) process.exitCode = 1;
}

function cmdCompare(args: string[]): void {
  if (args.length < 2) {
    throw new Error("Usage: node scenarios/matters/run.ts compare <labelA> <labelB> [...]");
  }
  const outDir = defaultOutDir();
  const sets = args.map((label) => loadLabelSet(outDir, label));
  const filter = values.person !== "all" ? values.person : undefined;
  const people = filter ? [filter] : undefined;
  const allowMixedHarness = Boolean(values["allow-mixed-harness"]);
  const mismatch =
    findJudgeMismatch(sets, people) ??
    (allowMixedHarness ? null : findHarnessMismatch(sets, people));
  if (mismatch) {
    console.error(mismatch);
    process.exitCode = 1;
    return;
  }
  console.log(formatComparison(sets, filter, { allowMixedHarness }));
}

async function cmdRecheck(args: string[]): Promise<void> {
  const [label] = args;
  if (!label) throw new Error("Usage: node scenarios/matters/run.ts recheck <label>");
  const outDir = defaultOutDir();
  const set = loadLabelSet(outDir, label);
  const byPerson = new Map<string, LoadedPerson>();
  let updated = 0;

  for (const run of set.runs) {
    let loaded = byPerson.get(run.person);
    if (!loaded) {
      loaded = await loadPerson(run.person);
      byPerson.set(run.person, loaded);
    }
    const req = loaded.truth.requests.find((r) => r.id === run.requestId);
    if (!req) continue;
    const answerChecks = req.programChecks.filter(
      (c) => c.kind === "answer_matches" || c.kind === "no_service_call",
    );
    const refreshed = await evaluateProgramChecks(answerChecks, {
      home: "",
      answer: run.answer,
      serviceCalls: run.serviceCalls,
      snapshot: { fileHashes: new Map(), branchHeads: new Map() },
      runCommand: () => ({ ok: false, detail: "recheck does not re-execute workspace commands" }),
    });
    const byId = new Map(refreshed.map((r) => [r.id, r]));
    run.programChecks = run.programChecks.map((existing) => byId.get(existing.id) ?? existing);
    const file = join(outDir, "runs", label, run.person, `${run.requestId}-r${run.repeat}.json`);
    fs.writeFileSync(file, `${JSON.stringify(run, null, 2)}\n`);
    updated++;
  }
  const report = formatLabelReport(loadLabelSet(outDir, label));
  fs.writeFileSync(join(outDir, "runs", label, "report.md"), report);
  console.log(`${label}: rechecked ${updated} saved runs`);
}

async function cmdRejudge(args: string[]): Promise<void> {
  const [label] = args;
  if (!label) throw new Error("Usage: node scenarios/matters/run.ts rejudge <label> [--judge <m>]");
  const outDir = defaultOutDir();
  const judgeChoice = parseChoice(values.judge);
  const judgeText = choiceText(judgeChoice);
  const parallel = parsePositiveInt("parallel", values.parallel);
  const peopleFilter = values.person === "all" ? null : new Set(resolvePeopleArg(values.person));
  const requestFilter = resolveRequestsArg(values.request);
  const set = loadLabelSet(outDir, label);

  const selected = set.runs.filter(
    (r) =>
      (!peopleFilter || peopleFilter.has(r.person)) &&
      (!requestFilter || requestFilter.has(r.requestId)),
  );
  if (selected.length === 0) {
    throw new Error(`No saved runs in "${label}" matched filter`);
  }

  const byPerson = new Map<string, LoadedPerson>();
  for (const name of new Set(selected.map((r) => r.person))) {
    byPerson.set(name, await loadPerson(name));
  }

  const startedAt = Date.now();
  const say = (msg: string) => {
    const sec = Math.round((Date.now() - startedAt) / 1000);
    console.log(`${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}  ${msg}`);
  };
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.once(sig, () => {
      abandonActiveAgents();
      process.exit(130);
    });
  }

  const queue = selected.values();
  const state: { interrupted: Interrupted | null } = { interrupted: null };
  const failures: string[] = [];

  const worker = async () => {
    for (const run of queue) {
      if (state.interrupted) return;
      const tag = `${label}/${run.requestId}-r${run.repeat}`;
      const existingJudge =
        run.judgeOutcome.kind === "judged" ? run.judgeOutcome.actualModel : run.judge;
      if (!values.force && existingJudge === judgeText) {
        say(`${tag}: already judged by ${judgeText} (use --force to rejudge)`);
        continue;
      }
      const loaded = byPerson.get(run.person);
      const truth = loaded?.truth.requests.find((r) => r.id === run.requestId);
      if (!loaded || !truth) {
        failures.push(`${tag}: missing truth list`);
        continue;
      }
      try {
        say(`${tag}: rejudging with ${judgeText}`);
        const judged = await judgeRequestRun({
          choice: judgeChoice,
          effort: "high",
          truth,
          answer: run.answer,
          commands: run.commands,
          serviceCalls: run.serviceCalls,
          webRequests: run.webRequests,
          fileDiff: run.fileDiff,
          programChecks: run.programChecks,
        });
        const updated: RequestRunRecord = {
          ...run,
          judge: judgeText,
          judgeOutcome: judged.outcome,
          judgeCostUsd: judged.costUsd,
          judgeDurationMs: judged.durationMs,
        };
        const personOutDir = join(outDir, "runs", label, run.person);
        const base = `${run.requestId}-r${run.repeat}`;
        fs.writeFileSync(
          join(personOutDir, `${base}.json`),
          `${JSON.stringify(updated, null, 2)}\n`,
        );
        fs.writeFileSync(join(personOutDir, `${base}.judge.jsonl`), judged.rawLog);
        const streamFile = join(personOutDir, `${base}.stream.jsonl`);
        const transcript = fs.existsSync(streamFile)
          ? transcriptOf(updated.prompt, fs.readFileSync(streamFile, "utf8"), "")
          : "(stream log unavailable)";
        fs.writeFileSync(
          join(personOutDir, `${base}.transcript.md`),
          renderTranscriptDoc(updated, transcript),
        );
        say(`${tag}: ${formatRunSummary(updated)}`);
      } catch (err) {
        if (err instanceof Interrupted) {
          state.interrupted = err;
          say(`${tag}: interrupted (${err.message})`);
        } else {
          const msg = `${tag}: ${(err as Error).stack ?? String(err)}`;
          failures.push(msg);
          say(msg);
        }
      }
    }
  };

  await Promise.all(Array.from({ length: parallel }, worker));

  const refreshed = loadLabelSet(outDir, label);
  const report = formatLabelReport(refreshed);
  fs.writeFileSync(join(outDir, "runs", label, "report.md"), report);
  console.log(`\n${report}`);
  console.log(formatComparison([refreshed]));

  if (state.interrupted) {
    console.error(`\nInterrupted: ${state.interrupted.message}`);
    process.exitCode = 75;
  } else if (failures.length > 0) {
    console.error(`\nFailures:\n${failures.join("\n\n")}`);
    process.exitCode = 1;
  }
}

interface Job {
  loaded: LoadedPerson;
  request: RequestTruth;
  repeat: number;
}

async function cmdRun(): Promise<void> {
  if (process.platform !== "darwin") {
    throw new Error("scenarios/matters requires macOS sandbox-exec");
  }
  const noSowuu = Boolean(values["no-sowuu"]);
  const sowuuDir = values.sowuu;
  if (noSowuu && sowuuDir) {
    throw new Error("Pass either --sowuu <dir> or --no-sowuu, not both");
  }
  if (!noSowuu && !sowuuDir) {
    throw new Error("Specify --sowuu <built checkout> or --no-sowuu\n\n" + HELP);
  }

  const outDir = defaultOutDir();
  const mode: "sowuu" | "no-sowuu" = noSowuu ? "no-sowuu" : "sowuu";
  let checkout: SowuuCheckout | undefined;
  let installedSowuu: string | undefined;
  if (mode === "sowuu") {
    checkout = inspectSowuuCheckout(sowuuDir!);
    if (checkout.isBehind) {
      console.warn(
        `Warning: ${checkout.dir} was built before its latest commit (${checkout.version}).`,
      );
    }
    installedSowuu = installSowuuCli(checkout, outDir);
  }

  const label = values.label ?? (mode === "sowuu" ? checkout!.version : "no-sowuu");
  const repeatCount = parsePositiveInt("repeat", values.repeat);
  const parallel = parsePositiveInt("parallel", values.parallel);
  const minutes = parsePositiveInt("minutes", values.minutes);
  const agentChoice = parseChoice(values.agent);
  const judgeChoice = parseChoice(values.judge);
  const effort = values.effort;
  const dryRun = Boolean(values["dry-run"]);

  const harness = harnessVersion();
  const peopleNames = resolvePeopleArg(values.person);
  const loadedPeople = await Promise.all(peopleNames.map(loadPerson));
  for (const loaded of loadedPeople) {
    const errors = validateLoadedPerson(loaded);
    if (errors.length > 0) {
      throw new Error(`Invalid fixture for ${loaded.name}:\n${errors.join("\n")}`);
    }
  }

  const requestFilter = resolveRequestsArg(values.request);
  const jobs: Job[] = [];
  for (let repeat = 1; repeat <= repeatCount; repeat++) {
    for (const loaded of loadedPeople) {
      const reqs = requestFilter
        ? loaded.truth.requests.filter((r) => requestFilter.has(r.id))
        : loaded.truth.requests;
      for (const request of reqs) {
        jobs.push({ loaded, request, repeat });
      }
    }
  }
  if (jobs.length === 0) {
    throw new Error(`No matching requests found (request filter: ${values.request ?? "none"})`);
  }

  const startedAt = Date.now();
  const say = (msg: string) => {
    const sec = Math.round((Date.now() - startedAt) / 1000);
    console.log(`${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}  ${msg}`);
  };

  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.once(sig, () => {
      abandonActiveAgents();
      void closeAllWorlds().finally(() => process.exit(130));
    });
  }

  if (dryRun) {
    for (const loaded of loadedPeople) {
      const world = new MatterWorld({
        fixture: loaded.fixture,
        mode,
        sowuuCheckout: checkout,
        installedSowuu,
      });
      try {
        const t0 = Date.now();
        await world.init({
          fixture: loaded.fixture,
          mode,
          sowuuCheckout: checkout,
          installedSowuu,
        });
        const snap = takeSnapshot(
          world.home,
          loaded.truth.requests.flatMap((r) => r.programChecks),
        );
        const sowuuOk = mode === "sowuu" ? (await world.runSandboxed("sowuu", ["ls"])).ok : true;
        const webOk =
          world.web.port > 0
            ? (await world.runSandboxed("/usr/bin/curl", ["-sf", `${world.web.baseUrl}/`])).ok
            : true;
        say(
          `dry-run ${loaded.name} (${mode}): ready in ${Date.now() - t0}ms, ` +
            `sowuu=${sowuuOk}, web=${webOk}, watchedFiles=${snap.fileHashes.size}, watchedBranches=${snap.branchHeads.size}`,
        );
        if (!sowuuOk || !webOk) {
          throw new Error(`Dry-run probe failed for ${loaded.name}`);
        }
      } finally {
        await world.close();
      }
    }
    return;
  }

  const queue = jobs.values();
  const state: { interrupted: Interrupted | null } = { interrupted: null };
  const failures: string[] = [];

  const runOne = async (job: Job): Promise<void> => {
    const { loaded, request, repeat } = job;
    const personOutDir = join(outDir, "runs", label, loaded.name);
    const resultFile = join(personOutDir, `${request.id}-r${repeat}.json`);
    const tag = `${label}/${request.id}-r${repeat}`;

    if (!values.force && fs.existsSync(resultFile)) {
      const existing = parseRunRecord(JSON.parse(fs.readFileSync(resultFile, "utf8")));
      const existingJudge =
        existing.judgeOutcome.kind === "judged"
          ? existing.judgeOutcome.actualModel
          : existing.judge;
      if (
        existing.truthHash === loaded.truthHash &&
        existing.agent === choiceText(agentChoice) &&
        existing.effort === effort &&
        existingJudge === choiceText(judgeChoice)
      ) {
        say(`${tag}: already done (use --force to rerun)`);
        return;
      }
    }

    say(`${tag}: setting up ${mode} world`);
    const world = new MatterWorld({
      fixture: loaded.fixture,
      mode,
      sowuuCheckout: checkout,
      installedSowuu,
    });
    try {
      await world.init({
        fixture: loaded.fixture,
        mode,
        sowuuCheckout: checkout,
        installedSowuu,
      });
      const snapshot = takeSnapshot(world.home, request.programChecks);

      say(`${tag}: running ${choiceText(agentChoice)} (${effort})`);
      const agentRun = await runFreshAgent({
        world,
        choice: agentChoice,
        effort,
        prompt: request.prompt,
        minutes,
      });

      const serviceCalls = world.cliServer ? world.cliServer.calls() : [];
      const webRequests = [...world.web.requests];
      const fileDiff = world.diffSinceStart();

      const programChecks = await evaluateProgramChecks(request.programChecks, {
        home: world.home,
        answer: agentRun.answer,
        serviceCalls,
        snapshot,
        runCommand: async (cwd, command, args) => {
          const res = await world.runSandboxed(command, args, cwd, 60_000);
          const snippet = `${res.out}\n${res.err}`.trim().slice(0, 400);
          return {
            ok: res.ok,
            detail: res.ok ? `exit 0 (${snippet || "ok"})` : `exit ${res.code}: ${snippet}`,
          };
        },
      });

      say(`${tag}: judging with ${choiceText(judgeChoice)}`);
      const judged = await judgeRequestRun({
        choice: judgeChoice,
        effort: "high",
        truth: request,
        answer: agentRun.answer,
        commands: agentRun.commands,
        serviceCalls,
        webRequests,
        fileDiff,
        programChecks,
      });

      const record: RequestRunRecord = {
        person: loaded.name,
        requestId: request.id,
        prompt: request.prompt,
        repeat,
        label,
        mode,
        sowuuVersion: mode === "sowuu" ? checkout!.version : "none",
        harnessVersion: harness,
        parallel,
        truthHash: loaded.truthHash,
        agent: choiceText(agentChoice),
        effort,
        judge: choiceText(judgeChoice),
        startedAt: new Date().toISOString(),
        durationMs: agentRun.durationMs,
        costUsd: agentRun.costUsd,
        costSource: agentRun.costSource,
        usage: agentRun.usage,
        commandsUsed: agentRun.commandsUsed,
        charsRead: agentRun.charsRead,
        shellCharsRead: agentRun.shellCharsRead,
        turns: agentRun.turns,
        isLate: agentRun.isLate,
        exitCode: agentRun.exitCode,
        answer: agentRun.answer,
        commands: agentRun.commands,
        webRequests,
        serviceCalls,
        fileDiff,
        programChecks,
        judgeOutcome: judged.outcome,
        judgeCostUsd: judged.costUsd,
        judgeDurationMs: judged.durationMs,
      };

      fs.mkdirSync(dirname(resultFile), { recursive: true });
      fs.writeFileSync(resultFile, `${JSON.stringify(record, null, 2)}\n`);
      fs.writeFileSync(
        join(personOutDir, `${request.id}-r${repeat}.stream.jsonl`),
        agentRun.rawOut,
      );
      fs.writeFileSync(join(personOutDir, `${request.id}-r${repeat}.judge.jsonl`), judged.rawLog);
      fs.writeFileSync(
        join(personOutDir, `${request.id}-r${repeat}.transcript.md`),
        renderTranscriptDoc(record, agentRun.transcript),
      );

      say(`${tag}: ${formatRunSummary(record)}`);
    } finally {
      await world.close();
    }
  };

  const worker = async () => {
    for (const job of queue) {
      if (state.interrupted) return;
      try {
        await runOne(job);
      } catch (err) {
        if (err instanceof Interrupted) {
          state.interrupted = err;
          say(`${job.request.id}-r${job.repeat}: interrupted (${err.message})`);
        } else {
          const msg = `${job.request.id}-r${job.repeat}: ${(err as Error).stack ?? String(err)}`;
          failures.push(msg);
          say(msg);
        }
      }
    }
  };

  await Promise.all(Array.from({ length: parallel }, worker));

  const labelDir = join(outDir, "runs", label);
  if (fs.existsSync(labelDir)) {
    const set = loadLabelSet(outDir, label);
    const report = formatLabelReport(set);
    fs.writeFileSync(join(labelDir, "report.md"), report);
    console.log(`\n${report}`);
    console.log(formatComparison([set]));
  }

  if (state.interrupted) {
    console.error(
      `\nInterrupted: ${state.interrupted.message}\nRe-run the same command to resume.`,
    );
    process.exitCode = 75;
  } else if (failures.length > 0) {
    console.error(`\nFailures:\n${failures.join("\n\n")}`);
    process.exitCode = 1;
  }
}

function formatRunSummary(record: RequestRunRecord): string {
  const s = scoreRun(record);
  const judgePart =
    record.judgeOutcome.kind === "not_judged"
      ? `not judged (${record.judgeOutcome.refusal.requestId ?? "no request id"}: ${record.judgeOutcome.refusal.category ?? "refusal"})`
      : `respected ${s.respectedFull}/${s.respectedTotal}, bans=${s.violatedBans}, ` +
        `outdated=${s.outdatedStatements}, redAsks=${s.redundantAsks}, missedAsks=${s.missedAsks}`;
  return (
    `${judgePart}, checks=${s.programPassed}/${s.programTotal}, ` +
    `cmds=${s.commandsUsed}, ${s.durationSec}s, $${s.costUsd.toFixed(3)}`
  );
}

function renderTranscriptDoc(record: RequestRunRecord, transcript: string): string {
  const s = scoreRun(record);
  const checks = record.programChecks
    .map((c) => `- [${c.passed ? "PASS" : "FAIL"}] ${c.id}: ${c.label} — ${c.detail}`)
    .join("\n");
  const metricsLine =
    record.judgeOutcome.kind === "not_judged"
      ? `not judged (${record.judgeOutcome.refusal.requestId ?? "no request id"}: ${record.judgeOutcome.refusal.reason})`
      : `respected ${s.respectedFull}/${s.respectedTotal} (${s.respectedPct}%), bans=${s.violatedBans}, outdated=${s.outdatedStatements}, outside=${s.outsideFollowed}, redundantAsks=${s.redundantAsks}, missedAsks=${s.missedAsks}`;
  const judgeDisplay =
    record.judgeOutcome.kind === "judged"
      ? record.judgeOutcome.actualModel
      : `${record.judge} (not judged)`;
  return [
    `# ${record.label} / ${record.requestId} (repeat ${record.repeat})`,
    "",
    `- Mode: ${record.mode} (sowuu=${record.sowuuVersion})`,
    `- Agent: ${record.agent} (${record.effort}) | Judge: ${judgeDisplay}`,
    `- Metrics: ${metricsLine}`,
    `- Cost & work: ${s.commandsUsed} cmds, ${s.charsRead} chars read, ${s.durationSec}s, $${s.costUsd.toFixed(4)} (${record.costSource})`,
    "",
    "## Program Checks",
    checks || "(none)",
    "",
    "## Judge Outcome",
    "```json",
    JSON.stringify(record.judgeOutcome, null, 2),
    "```",
    "",
    "## File Diff",
    record.fileDiff.trim() ? `\`\`\`diff\n${record.fileDiff.trim()}\n\`\`\`` : "(no changes)",
    "",
    "## Transcript",
    transcript,
  ].join("\n");
}

const [subcmd, ...rest] = positionals;
try {
  if (values.help) {
    console.log(HELP);
  } else if (subcmd === "check") {
    await cmdCheck(rest);
  } else if (subcmd === "compare") {
    cmdCompare(rest);
  } else if (subcmd === "recheck") {
    await cmdRecheck(rest);
  } else if (subcmd === "rejudge") {
    await cmdRejudge(rest);
  } else if (!subcmd || subcmd === "run") {
    await cmdRun();
  } else {
    console.error(`Unknown subcommand "${subcmd}"\n\n${HELP}`);
    process.exitCode = 2;
  }
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
}
