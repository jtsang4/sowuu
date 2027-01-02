import { execFileSync } from "node:child_process";
import * as fs from "node:fs";

interface Program {
  pid: number;
  parent: number;
  group: number;
  command: string;
}

/** What runs on this computer, or nothing where that cannot be found out. */
function programs(): Program[] {
  if (process.platform === "win32") return [];
  // Containers and small systems often have no ps.
  if (process.platform === "linux") return fs.readdirSync("/proc").flatMap(fromProc);
  try {
    const table = execFileSync("/bin/ps", ["-axww", "-o", "pid=,ppid=,pgid=,command="], {
      encoding: "utf8",
      maxBuffer: Infinity,
    });
    return table.split("\n").flatMap((line) => {
      const [, pid, parent, group, command = ""] =
        /^\s*(\d+)\s+(\d+)\s+(\d+)\s(.*)$/.exec(line) ?? [];
      return pid
        ? [{ pid: Number(pid), parent: Number(parent), group: Number(group), command }]
        : [];
    });
  } catch {
    // Ordinary children still belong to the worker's group.
    return [];
  }
}

function fromProc(name: string): Program[] {
  if (!/^\d+$/.test(name)) return [];
  try {
    const stat = fs.readFileSync(`/proc/${name}/stat`, "utf8");
    // The name of the program is in brackets and can contain some itself.
    const [, parent, group] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const command = fs.readFileSync(`/proc/${name}/cmdline`, "utf8").replaceAll("\0", " ");
    return [{ pid: Number(name), parent: Number(parent), group: Number(group), command }];
  } catch {
    // It has ended meanwhile.
    return [];
  }
}

/** The worker has its own process group. A program it starts can make another for its helpers. */
export function processGroups(worker: number, all = programs()): Set<number> {
  const groups = new Set([worker]);
  const family = new Set([worker]);
  for (const member of family) {
    for (const { pid, parent, group } of all) {
      if (parent !== member && group !== worker) continue;
      family.add(pid);
      if (pid === group) groups.add(group);
    }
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
    } catch {
      // It has ended. macOS says EPERM when its parent has not noticed that yet.
    }
  }
}

/** How a worker for automatic runs is told apart from everything else on this computer. */
export const automaticFlag = (device: string): string => `--automatic=${device}`;

/**
 * A worker that was stuck when the daemon crashed did not notice, and goes on. Call this only when no
 * worker of the present daemon is left.
 */
export function endLeftovers(device: string): void {
  const all = programs();
  for (const { pid, command } of all) {
    if (command.trimEnd().endsWith(` ${automaticFlag(device)}`))
      endPrograms(processGroups(pid, all));
  }
}
