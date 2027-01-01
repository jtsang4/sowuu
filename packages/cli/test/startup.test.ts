import { execFile } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { createConfig } from "@sowuu/core/config";
import { expect, onTestFinished, test } from "vite-plus/test";
import { stopDaemon } from "../src/launch.ts";
import { removeDir } from "../../core/test/remove-dir.ts";

const DIST = join(import.meta.dirname, "../dist");
const CLI = join(DIST, "main.mjs");
const run = promisify(execFile);

/**
 * Measures what Node.js actually loads and runs during a command, without depending on wall-clock time.
 * Keeps startup regressions visible even on busy machines.
 */
const PROBE = `
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

const files = new Map();
const builtins = new Set();
const externals = new Set();
let intl = 0;

const OriginalDateTimeFormat = Intl.DateTimeFormat;
Intl.DateTimeFormat = function (...args) {
  intl++;
  return OriginalDateTimeFormat.apply(this, args);
};
Object.setPrototypeOf(Intl.DateTimeFormat, OriginalDateTimeFormat);
Intl.DateTimeFormat.prototype = OriginalDateTimeFormat.prototype;

const OriginalSegmenter = Intl.Segmenter;
Intl.Segmenter = class extends OriginalSegmenter {
  constructor(...args) {
    intl++;
    super(...args);
  }
};

registerHooks({
  load(url, context, nextLoad) {
    if (url.startsWith("node:")) builtins.add(url);
    else if (url.startsWith("file://")) {
      const path = fileURLToPath(url);
      if (path.includes("node_modules")) externals.add(path.slice(path.indexOf("node_modules")));
      else if (!files.has(path)) files.set(path, readFileSync(path).length);
    }
    return nextLoad(url, context);
  },
});

process.on("exit", () => {
  const bytes = [...files.values()].reduce((sum, size) => sum + size, 0);
  process.stderr.write(
    "SOWUU_STARTUP_PROBE:" +
      JSON.stringify({
        bytes,
        files: files.size,
        builtins: [...builtins].sort(),
        externals: [...externals].sort(),
        intl,
      }) +
      "\\n",
  );
});
`;

const PROBE_URL = `data:text/javascript;base64,${Buffer.from(PROBE).toString("base64")}`;

interface ProbeResult {
  bytes: number;
  files: number;
  builtins: string[];
  externals: string[];
  intl: number;
}

const MAX_CLI_BYTES = 380_000;
const MAX_WORKER_BYTES = 65_000;
const FORBIDDEN_BUILTINS = [
  "node:http",
  "node:http2",
  "node:readline/promises",
  "node:sqlite",
  "node:tls",
  "node:zlib",
];

async function measure(
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ stdout: string; probe: ProbeResult }> {
  const { stdout, stderr } = await run(process.execPath, ["--import", PROBE_URL, CLI, ...args], {
    env,
  });
  const line = stderr.split("\n").find((entry) => entry.startsWith("SOWUU_STARTUP_PROBE:"));
  if (!line) throw new Error(`Missing probe output. stderr:\n${stderr}`);
  return { stdout, probe: JSON.parse(line.slice("SOWUU_STARTUP_PROBE:".length)) as ProbeResult };
}

function staticBytes(entry: string): number {
  const seen = new Set<string>();
  const stack = [entry];
  let total = 0;
  while (stack.length > 0) {
    const file = stack.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const text = fs.readFileSync(join(DIST, file), "utf8");
    total += Buffer.byteLength(text);
    for (const line of text.split("\n")) {
      const match = /^import\b.*["'](\.[^"']+)["'];?\s*$/.exec(line);
      if (match?.[1]) stack.push(match[1].replace(/^\.\//, ""));
    }
  }
  return total;
}

function expectLeanStart(probe: ProbeResult): void {
  expect(probe.bytes).toBeLessThanOrEqual(MAX_CLI_BYTES);
  expect(probe.externals).toEqual([]);
  expect(probe.builtins.filter((name) => FORBIDDEN_BUILTINS.includes(name))).toEqual([]);
  expect(probe.intl).toBe(0);
}

test("--version loads only the lean CLI entry", async () => {
  const { stdout, probe } = await measure(["--version"]);
  expect(stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
  expectLeanStart(probe);
});

test("status loads only the lean CLI entry when talking to the daemon", async () => {
  const dir = fs.mkdtempSync(join(tmpdir(), "sowuu-startup-"));
  const home = join(dir, "home");
  const userHome = join(dir, "userhome");
  fs.mkdirSync(userHome, { recursive: true });
  createConfig(home, { root: join(dir, "context"), name: "Desk" });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: userHome,
    USERPROFILE: userHome,
    SOWUU_HOME: home,
    CLAUDE_CONFIG_DIR: join(dir, "claude"),
    CLAUDE_SECURESTORAGE_CONFIG_DIR: join(dir, "claude-sec"),
    CODEX_HOME: join(dir, "codex"),
  };
  onTestFinished(async () => {
    await stopDaemon(home);
    removeDir(dir);
  });
  await run(process.execPath, [CLI, "daemon", "start"], { env });
  const { stdout, probe } = await measure(["status"], env);
  expect(stdout).toContain("Desk");
  expectLeanStart(probe);
});

test("worker stays small without unused Unicode tables", () => {
  expect(staticBytes("worker.mjs")).toBeLessThanOrEqual(MAX_WORKER_BYTES);
});
