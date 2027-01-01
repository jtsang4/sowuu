import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { lastingPath } from "../src/launch.ts";
import { checkServiceProgram, describeService, windowsTask } from "../src/service.ts";

test("the user unit starts at login and preserves literal environment values", () => {
  const service = describeService("/tmp/context % $ &", "linux");
  expect(service.content).toContain('Environment="SOWUU_HOME=/tmp/context %% $ &"');
  expect(service.content).toContain("Restart=on-failure");
  expect(service.content).toContain("WantedBy=default.target");
  expect(service.enable.at(-1)?.[1]).toContain("--now");
  expect(service.disable[0]?.[1]).toContain("--now");
});

test("the launch agent starts at login and after a crash", () => {
  const service = describeService("/tmp/context & data", "darwin");
  expect(service.file).toMatch(/com\.skemind\.sowuu\.daemon\.plist$/);
  expect(service.content).toContain("<string>com.skemind.sowuu.daemon</string>");
  expect(service.content).toContain("<string>/tmp/context &amp; data</string>");
  expect(service.content).toContain("<key>RunAtLoad</key><true/>");
  expect(service.content).toContain("<key>SuccessfulExit</key><false/>");
  if (process.platform === "darwin") {
    execFileSync("plutil", ["-lint", "-"], { input: service.content });
  }
});

test("the scheduled task runs as the current user without a time limit", () => {
  const home = "C:\\context & data";
  const task = process.platform === "win32" ? describeService(home) : windowsTask(home, "S-1-0-0");
  expect(task.content).toContain("<LogonTrigger><UserId>S-1-");
  expect(task.content).toContain("<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>");
  expect(task.content).toContain("<RestartOnFailure>");
  expect(task.content).toContain('"--home" "C:\\context &amp; data"');
  expect(task.enable.map(([, args]) => args[0])).toEqual(["/Create", "/Run"]);
  expect(task.disable.map(([, args]) => args[0])).toEqual(["/End", "/Delete"]);
});

test("the service keeps the terminal’s locale without recording credentials", () => {
  vi.stubEnv("LANG", "fr_CA.UTF-8");
  vi.stubEnv("LETTER_KEY", "invented-login");
  try {
    const home = "/tmp/context";
    const unit = describeService(home, "linux");
    const agent = describeService(home, "darwin");
    expect(unit.content).toContain('Environment="LANG=fr_CA.UTF-8"');
    expect(agent.content).toContain("<key>LANG</key><string>fr_CA.UTF-8</string>");
    for (const service of [unit, agent, windowsTask(home, "S-1-0-0")]) {
      expect(service.content).not.toMatch(/LETTER_KEY|invented-login/);
    }
  } finally {
    vi.unstubAllEnvs();
  }
});

test("the service starts a path that survives an update with pnpm", () => {
  const root = fs.mkdtempSync(join(tmpdir(), "sowuu-pnpm-"));
  const versioned = join(root, ".pnpm/sowuu@1.0.0/node_modules/sowuu");
  const script = join(versioned, "dist/main.mjs");
  fs.mkdirSync(join(versioned, "dist"), { recursive: true });
  fs.writeFileSync(script, "");
  expect(lastingPath(script)).toBe(script);
  fs.mkdirSync(join(root, "node_modules"));
  const link = join(root, "node_modules/sowuu");
  fs.symlinkSync(versioned, link, "junction");
  expect(lastingPath(script)).toBe(join(link, "dist/main.mjs"));
  fs.rmSync(root, { recursive: true });
});

test("a copy in a cache cannot become the service", () => {
  for (const script of [
    "/private/tmp/.bunx-501/sowuu@0.1.2/node_modules/sowuu/dist/main.mjs",
    "/home/me/.npm/_npx/3c1f/node_modules/.bin/sowuu",
    "/home/me/.cache/pnpm/dlx/5f1a/18f4/node_modules/sowuu/dist/main.mjs",
    "C:\\Users\\me\\AppData\\Local\\npm-cache\\_npx\\3c1f\\node_modules\\sowuu\\dist\\main.mjs",
  ]) {
    expect(() => checkServiceProgram(script)).toThrow("bun add -g sowuu");
  }
  for (const script of [
    "/home/me/.bun/bin/sowuu",
    "/usr/local/lib/node_modules/sowuu/dist/main.mjs",
    "/home/me/.local/share/pnpm/global/5/node_modules/sowuu/dist/main.mjs",
  ]) {
    expect(() => checkServiceProgram(script)).not.toThrow();
  }
});
