import { execFileSync } from "node:child_process";

/** The worker has its own process group. A program it starts can make another for its helpers. */
export function processGroups(worker: number): Set<number> {
  const groups = new Set([worker]);
  if (process.platform === "win32") return groups;
  try {
    const table = execFileSync("/bin/ps", ["-axo", "pid=,ppid=,pgid="], { encoding: "utf8" });
    const rows = table
      .trim()
      .split("\n")
      .map((line) => line.trim().split(/\s+/).map(Number));
    const family = new Set([worker]);
    for (const parent of family) {
      for (const [pid, ppid, group] of rows) {
        if (pid && (ppid === parent || group === worker)) {
          family.add(pid);
          if (pid === group) groups.add(group);
        }
      }
    }
  } catch {
    // A minimal installation can lack ps. Ordinary children still belong to the worker's group.
  }
  return groups;
}

export function endPrograms(groups: Set<number>): void {
  // On a daemon crash the worker does this itself, so its own group must be last.
  for (const pid of [...groups].reverse()) {
    try {
      if (process.platform === "win32") {
        execFileSync("taskkill", ["/pid", String(pid), "/t", "/f"], {
          windowsHide: true,
          stdio: "ignore",
        });
      } else process.kill(-pid, "SIGKILL");
    } catch (error) {
      if (process.platform !== "win32" && (error as NodeJS.ErrnoException).code !== "ESRCH")
        throw error;
    }
  }
}
