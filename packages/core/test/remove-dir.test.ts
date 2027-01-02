import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { removeDir } from "./remove-dir.ts";

test("removeDir removes a real directory on this platform", () => {
  const dir = fs.mkdtempSync(join(tmpdir(), "sowuu-remove-dir-"));
  fs.writeFileSync(join(dir, "file.txt"), "hello");
  removeDir(dir, { platform: "darwin" });
  expect(fs.existsSync(dir)).toBe(false);
});

test("removeDir on Windows fails naming processes that still reference the folder", () => {
  let removed = false;
  expect(() =>
    removeDir("D:\\temp\\sowuu-e2e-1", {
      platform: "win32",
      findProcesses: () => [
        {
          pid: 4242,
          name: "node.exe",
          commandLine: "node.exe server --data D:\\temp\\sowuu-e2e-1",
        },
      ],
      rm: () => {
        removed = true;
      },
    }),
  ).toThrow(/node\.exe \(pid 4242\)/);
  expect(removed).toBe(false);
});

test("removeDir on Windows warns instead of failing when no process matches and EPERM occurs", () => {
  const warnings: string[] = [];
  removeDir("D:\\temp\\sowuu-e2e-2", {
    platform: "win32",
    findProcesses: () => [],
    rm: () => {
      throw Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" });
    },
    warn: (message) => warnings.push(message),
  });
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain("sowuu-e2e-2");
  expect(warnings[0]).toContain("EPERM");
});

test("removeDir on Windows rethrows non-lock errors", () => {
  expect(() =>
    removeDir("D:\\temp\\sowuu-e2e-3", {
      platform: "win32",
      findProcesses: () => [],
      rm: () => {
        throw Object.assign(new Error("EIO: disk error"), { code: "EIO" });
      },
    }),
  ).toThrow("EIO");
});
