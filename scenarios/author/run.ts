/**
 * Runs Salma's workshop extension-authoring benchmark against a built Sowuu checkout.
 * Usage:
 *   node scenarios/author/run.ts --sowuu <checkout> --label <before|after> --runs 3 --out <dir> [--model claude-haiku-5-5]
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { parseChoice, sandboxProfile } from "../src/login.ts";
import { abandonOutside, askClient, terminal } from "../src/outside.ts";
import { withTools } from "../src/tools.ts";
import { inspectSowuuCheckout, installSowuuCli } from "../matters/src/world.ts";
import {
  BookingServer,
  countMetrics,
  SALMA_PROMPT,
  seedWorkshop,
  verifyWorkshopResult,
} from "./workshop.ts";
import type { RunMetrics, VerificationResult } from "./workshop.ts";

const { values } = parseArgs({
  options: {
    sowuu: { type: "string", default: "." },
    label: { type: "string", default: "run" },
    runs: { type: "string", default: "3" },
    start: { type: "string", default: "1" },
    out: { type: "string", required: true },
    model: { type: "string", default: "claude-haiku-5-5" },
    minutes: { type: "string", default: "12" },
    turns: { type: "string", default: "80" },
    "dry-run": { type: "boolean", default: false },
  },
});

const checkout = inspectSowuuCheckout(values.sowuu!);
const desktopAppDir = resolve(checkout.dir, "apps/desktop");
const label = values.label!;
const runs = Number(values.runs!);
const startIndex = Number(values.start!);
const outDir = resolve(values.out!);
const choice = parseChoice(values.model!);
const minutes = Number(values.minutes!);
const maxTurns = Number(values.turns!);

fs.mkdirSync(outDir, { recursive: true });

const tmpBase = fs.realpathSync(
  fs.existsSync("/Volumes/sowuutmp2") ? "/Volumes/sowuutmp2" : "/private/tmp",
);
const cacheRoot = join(tmpBase, "author-path-cache");
const installedCli = fs.realpathSync(installSowuuCli(checkout, cacheRoot));
const cliMain = join(installedCli, "dist/main.mjs");

// Copy node executable once into a private dir NOT on the agent's PATH (mirrors packaged Sowuu app without Node/npm on PATH).
const runtimeDir = join(cacheRoot, "runtime");
fs.mkdirSync(runtimeDir, { recursive: true });
const realRuntimeDir = fs.realpathSync(runtimeDir);
const nodeBin = join(realRuntimeDir, "node");
if (!fs.existsSync(nodeBin)) {
  fs.copyFileSync(process.execPath, nodeBin, fs.constants.COPYFILE_FICLONE);
  fs.chmodSync(nodeBin, 0o755);
}

for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.once(sig, () => {
    abandonOutside();
    process.exit(130);
  });
}

function stopAllTrialDaemons(sowuuHome: string, homeDir: string): void {
  const stopOne = (home: string) => {
    try {
      execFileSync(nodeBin, [cliMain, "daemon", "stop"], {
        env: { HOME: homeDir, SOWUU_HOME: home, PATH: "/usr/bin:/bin" },
        stdio: "ignore",
        timeout: 15_000,
      });
    } catch {
      // already stopped
    }
  };
  const devRoot = join(sowuuHome, "dev");
  if (fs.existsSync(devRoot)) {
    for (const entry of fs.readdirSync(devRoot)) {
      const devHome = join(devRoot, entry, "home");
      if (fs.existsSync(devHome)) stopOne(devHome);
    }
  }
  stopOne(sowuuHome);
}

interface TrialRecord {
  run: number;
  label: string;
  version: string;
  model: string;
  metrics: RunMetrics;
  verification: VerificationResult;
  answer: string;
  isLate: boolean;
  exitCode: number;
}

async function runOnce(runIndex: number): Promise<TrialRecord> {
  const id = `ap-${randomBytes(4).toString("hex")}`;
  const trialDir = join(tmpBase, id);
  const homeDir = join(trialDir, "u");
  const sowuuHome = join(trialDir, "h");
  const contextDir = join(homeDir, "sowuu");
  const binDir = join(trialDir, "bin");
  const tmpDir = join(trialDir, "tmp");
  for (const d of [homeDir, sowuuHome, contextDir, binDir, tmpDir]) {
    fs.mkdirSync(d, { recursive: true });
  }

  // Install wrapper `sowuu` (uses private nodeBin so agent has `sowuu` but no `npm` or `node` on PATH).
  const sowuuWrapper = join(binDir, "sowuu");
  fs.writeFileSync(
    sowuuWrapper,
    `#!/bin/sh\nexec ${JSON.stringify(nodeBin)} ${JSON.stringify(cliMain)} "$@"\n`,
    { mode: 0o755 },
  );

  // Install the official Sowuu skill in the trial user's ~/.claude/skills/sowuu/SKILL.md.
  const skillDst = join(homeDir, ".claude/skills/sowuu/SKILL.md");
  fs.mkdirSync(dirname(skillDst), { recursive: true });
  fs.copyFileSync(join(checkout.dir, "skills/sowuu/SKILL.md"), skillDst);

  const server = new BookingServer();
  await server.start();

  const trialEnv: Record<string, string> = {
    HOME: homeDir,
    USER: "trial",
    LOGNAME: "trial",
    SOWUU_HOME: sowuuHome,
    TMPDIR: tmpDir,
    LANG: "en_US.UTF-8",
    TERM: "dumb",
    CLAUDE_CONFIG_DIR: join(homeDir, ".claude"),
    CODEX_HOME: join(homeDir, ".codex"),
    KIMI_CODE_HOME: join(homeDir, ".kimi-code"),
    PATH: `${binDir}:/usr/bin:/bin`,
  };

  try {
    // Initialize Sowuu, seed Salma's workshop notes, start daemon & scan
    execFileSync(nodeBin, [cliMain, "init", "--name", "Workshop Mac", "--root", contextDir], {
      env: trialEnv,
      stdio: "pipe",
      timeout: 30_000,
    });
    seedWorkshop(contextDir, server.baseUrl);
    execFileSync(nodeBin, [cliMain, "daemon", "start"], {
      env: trialEnv,
      stdio: "pipe",
      timeout: 30_000,
    });
    execFileSync(nodeBin, [cliMain, "scan"], {
      env: trialEnv,
      stdio: "pipe",
      timeout: 30_000,
    });

    const profile =
      sandboxProfile({
        read: [installedCli, realRuntimeDir],
        write: [fs.realpathSync(trialDir)],
      }) +
      `\n(allow file-read* (subpath "/private/etc/ssl"))\n` +
      `(allow network-outbound (remote ip "localhost:${server.port}"))\n`;

    const shell = terminal(homeDir, trialEnv, profile);
    if (values["dry-run"]) {
      const probe = await shell.run({
        command: [
          "set -e",
          "echo HOME=$HOME",
          "sowuu status",
          `curl -sS ${server.baseUrl}/bookings | head -c 120`,
          "echo",
          "sowuu ext new dry-ext",
          "cd dry-ext",
          `printf 'import { defineUi } from "@sowuu/sdk/ui";\\nexport default defineUi((ctx) => ctx.page({ id: "week", title: "Week", mount(t) { t.textContent = "Dry week €100"; return { destroy() { t.replaceChildren(); } }; } }));\\n' > ui.ts`,
          `sed -i '' 's/"collector": "collector.ts",/"collector": "collector.ts", "ui": "ui.ts",/' package.json`,
          "sowuu dev check || true",
          "sowuu ext add . --yes",
          "sowuu auto add dry-ext/list",
          "ls /Users 2>&1 || true",
        ].join("\n"),
      });
      console.error("[dry-run] shell output:\n" + probe);
      const verification = await verifyWorkshopResult({
        nodeBin,
        cliMain,
        desktopAppDir,
        homeDir,
        sowuuHome,
        contextDir,
        server,
        shotDir: join(outDir, "dry-shots"),
      });
      console.error(
        "[dry-run] verification:",
        JSON.stringify(verification.checks),
        verification.details.notes,
      );
      return {
        run: runIndex,
        label,
        version: checkout.version,
        model: "dry-run",
        metrics: {
          turns: 0,
          calls: 0,
          wordsRead: 0,
          durationMs: 0,
          model: "dry-run",
          toolCommands: [],
        },
        verification,
        answer: "",
        isLate: false,
        exitCode: 0,
      };
    }
    const reply = await withTools({ shell }, (tools) =>
      askClient({
        choice,
        system: `You are helping Salma on her computer. Use the shell to work in ${homeDir}.`,
        prompt: SALMA_PROMPT,
        tools,
        workerHome: homeDir,
        minutes,
        turns: maxTurns,
      }),
    );

    const runTag = `${label}-${runIndex}`;
    fs.writeFileSync(join(outDir, `${runTag}.jsonl`), reply.out);
    const metrics = countMetrics(reply.out);

    // Ensure main daemon is still running for verification
    try {
      execFileSync(nodeBin, [cliMain, "daemon", "start"], {
        env: trialEnv,
        stdio: "ignore",
        timeout: 20_000,
      });
    } catch {
      // ignore
    }

    const verification = await verifyWorkshopResult({
      nodeBin,
      cliMain,
      desktopAppDir,
      homeDir,
      sowuuHome,
      contextDir,
      server,
      shotDir: join(outDir, `${runTag}-shots`),
    });

    const record: TrialRecord = {
      run: runIndex,
      label,
      version: checkout.version,
      model: metrics.model || choice.model,
      metrics,
      verification,
      answer: reply.answer ?? "",
      isLate: reply.isLate,
      exitCode: reply.code,
    };
    fs.writeFileSync(join(outDir, `${runTag}.json`), `${JSON.stringify(record, null, 2)}\n`);
    return record;
  } finally {
    stopAllTrialDaemons(sowuuHome, homeDir);
    await server.stop();
    fs.rmSync(trialDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

const results: TrialRecord[] = [];
for (let i = startIndex; i < startIndex + runs; i++) {
  console.error(`[${label}] starting run ${i} (${choice.model}, version ${checkout.version})...`);
  const rec = await runOnce(i);
  results.push(rec);
  const { turns, calls, wordsRead } = rec.metrics;
  console.error(
    `[${label}] run ${i}: turns=${turns} calls=${calls} words=${wordsRead} right=${rec.verification.allRight}` +
      (rec.verification.details.notes.length
        ? ` | ${rec.verification.details.notes.join("; ")}`
        : ""),
  );
}

console.log(
  [
    `| Run | Model | Turns | Calls | Words read | Result right | Notes |`,
    `| --- | --- | ---: | ---: | ---: | --- | --- |`,
    ...results.map((r) => {
      const failed = Object.entries(r.verification.checks)
        .filter(([, ok]) => !ok)
        .map(([k]) => k);
      return `| ${r.label}-${r.run} | ${r.model} | ${r.metrics.turns} | ${r.metrics.calls} | ${r.metrics.wordsRead} | ${r.verification.allRight ? "yes" : "no"} | ${failed.join(", ") || "ok"} |`;
    }),
  ].join("\n"),
);
