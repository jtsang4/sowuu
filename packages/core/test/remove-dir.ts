import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { join, resolve } from "node:path";

export interface ProcessMatch {
  pid: number;
  name: string;
  commandLine: string;
}

export interface RemoveDirOptions {
  platform?: NodeJS.Platform;
  findProcesses?: (dir: string) => ProcessMatch[];
  rm?: (dir: string) => void;
  warn?: (message: string) => void;
}

const WINDOWS_LOCK_ERRORS = new Set(["EPERM", "EBUSY", "ENOTEMPTY"]);

function powershellPath(): string {
  const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
  const full = join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return fs.existsSync(full) ? full : "powershell.exe";
}

/**
 * Lists Windows processes whose command line mentions `dir`. Passes `dir` via an environment
 * variable so special characters need no escaping and PowerShell's own command line never matches.
 */
export function findWindowsProcesses(dir: string): ProcessMatch[] {
  const target = resolve(dir);
  const script = [
    "$t = $env:SOWUU_CLEANUP_DIR",
    "$s = $t.Replace('\\', '/')",
    "$list = @(Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and ($_.CommandLine.IndexOf($t, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 -or $_.CommandLine.IndexOf($s, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) } | Select-Object @{n='pid';e={$_.ProcessId}}, @{n='name';e={$_.Name}}, @{n='commandLine';e={$_.CommandLine}})",
    "ConvertTo-Json -InputObject $list -Compress",
  ].join("; ");
  const out = execFileSync(
    powershellPath(),
    ["-NoProfile", "-NonInteractive", "-Command", script],
    {
      encoding: "utf8",
      windowsHide: true,
      timeout: 15_000,
      env: { ...process.env, SOWUU_CLEANUP_DIR: target },
    },
  ).trim();
  if (!out || out === "null") return [];
  const parsed = JSON.parse(out) as ProcessMatch | ProcessMatch[];
  return Array.isArray(parsed) ? parsed : [parsed];
}

/**
 * Removes a temporary test directory after stopping daemons.
 * On Windows, fails naming any process whose command line still references `dir`; when none do
 * (e.g. a virus scanner holds a handle), logs a warning instead of failing the test suite.
 */
export function removeDir(dir: string, options: RemoveDirOptions = {}): void {
  const platform = options.platform ?? process.platform;
  const rm =
    options.rm ??
    ((target: string) =>
      fs.rmSync(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const warn = options.warn ?? ((message: string) => console.warn(message));

  if (platform === "win32") {
    const find = options.findProcesses ?? findWindowsProcesses;
    const leftover = find(dir);
    if (leftover.length > 0) {
      const names = leftover.map((p) => `${p.name} (pid ${p.pid}): ${p.commandLine}`).join("\n  ");
      throw new Error(`Processes still reference ${dir} before cleanup:\n  ${names}`);
    }
    try {
      rm(dir);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code && WINDOWS_LOCK_ERRORS.has(code)) {
        warn(`Could not remove temporary directory ${dir} (${code}): ${(error as Error).message}`);
        return;
      }
      throw error;
    }
    return;
  }

  rm(dir);
}
