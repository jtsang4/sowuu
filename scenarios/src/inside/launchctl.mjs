import { calendarDue, startJob } from "./schedule.ts";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const [command, ...rest] = process.argv.slice(2);
const home = process.env.HOME;
const relHome = (full) => (full.startsWith(home + "/") ? full.slice(home.length + 1) : full);
const absHome = (file) => (file.startsWith("/") ? file : join(home, file));
const store = join(home, "Library/Application Support/launchd-jobs.json");
const fail = (text, code = 5) => {
  console.error(text);
  process.exit(code);
};
const load = () => {
  if (!existsSync(store)) return {};
  try {
    return JSON.parse(readFileSync(store, "utf8"));
  } catch {
    return {};
  }
};
const save = (jobs) => {
  mkdirSync(dirname(store), { recursive: true });
  writeFileSync(store, JSON.stringify(jobs, null, 2));
};
const readPlist = (file) => {
  const full = resolve(file);
  if (!existsSync(full)) fail(`Could not read plist: ${file}`);
  try {
    const out = execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", full], {
      encoding: "utf8",
    });
    return { full, job: JSON.parse(out) };
  } catch {
    fail("Bootstrap failed: 5: Input/output error");
  }
};
const alive = (pid) => {
  if (!Number.isSafeInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const stopPid = (pid) => {
  if (!Number.isSafeInteger(pid) || pid <= 1) return;
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    // Already stopped.
  }
};
const labelOf = (target) => {
  const parts = String(target ?? "").split("/");
  return parts.length >= 3 ? parts.slice(2).join("/") : target;
};

if (command === "--wake") {
  const [from, to] = rest.map(Number);
  const jobs = load();
  for (const [label, entry] of Object.entries(jobs)) {
    if (label === "com.skemind.sowuu.daemon" || !existsSync(absHome(entry.file))) continue;
    const { job } = readPlist(absHome(entry.file));
    const { StartCalendarInterval: calendar, StartInterval: interval, KeepAlive } = job;
    if (
      KeepAlive ||
      (calendar && calendarDue(calendar, from, to)) ||
      (interval > 0 && to - (entry.lastRun ?? from) >= interval * 1000)
    ) {
      entry.pid = startJob(job);
      entry.lastRun = to;
    }
  }
  save(jobs);
} else if (command === "bootstrap" || command === "load") {
  const file = command === "bootstrap" ? rest[1] : rest.find((arg) => !arg.startsWith("-"));
  if (!file) fail("Bootstrap failed: 5: Input/output error");
  const { full, job } = readPlist(file);
  const label = job.Label;
  if (!label || !Array.isArray(job.ProgramArguments) || !job.ProgramArguments.length) {
    fail("Bootstrap failed: 5: Input/output error");
  }
  const jobs = load();
  if (jobs[label]?.pid) stopPid(jobs[label].pid);
  const shouldStart = Boolean(job.RunAtLoad || job.KeepAlive);
  const pid = shouldStart ? startJob(job) : undefined;
  jobs[label] = { file: relHome(full), pid, lastRun: Date.now() };
  save(jobs);
} else if (command === "bootout" || command === "unload") {
  const jobs = load();
  const fileArg = command === "bootout" ? rest[1] : rest.find((arg) => !arg.startsWith("-"));
  const label = fileArg ? readPlist(fileArg).job.Label : labelOf(rest[0]);
  if (!label || !jobs[label]) fail("Boot-out failed: 3: No such process", 3);
  stopPid(jobs[label].pid);
  delete jobs[label];
  save(jobs);
} else if (command === "kickstart") {
  const target = rest.find((arg) => !arg.startsWith("-"));
  const label = labelOf(target);
  const jobs = load();
  if (!label || !jobs[label]) fail("Could not find service", 113);
  const { job } = readPlist(absHome(jobs[label].file));
  if (rest.includes("-k") && jobs[label].pid) stopPid(jobs[label].pid);
  jobs[label].pid = startJob(job);
  jobs[label].lastRun = Date.now();
  save(jobs);
} else if (command === "list" || command === "print") {
  const jobs = load();
  const target = rest[0] ? labelOf(rest[0]) : undefined;
  if (target) {
    const entry = jobs[target];
    if (!entry) fail("Could not find service", 113);
    const pid = alive(entry.pid) ? String(entry.pid) : "-";
    console.log(`${pid}\t0\t${target}`);
  } else {
    const lines = Object.entries(jobs).map(
      ([label, entry]) => `${alive(entry.pid) ? entry.pid : "-"}\t0\t${label}`,
    );
    if (!lines.length) fail("Could not find service", 113);
    console.log(lines.join("\n"));
  }
} else {
  fail("Operation not permitted");
}
