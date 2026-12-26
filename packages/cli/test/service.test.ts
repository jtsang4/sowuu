import { execFileSync } from "node:child_process";
import { expect, test } from "vite-plus/test";
import { describeService, windowsTask } from "../src/service.ts";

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
