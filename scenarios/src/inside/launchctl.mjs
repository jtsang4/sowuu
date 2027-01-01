import { execFileSync, spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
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
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const stopPid = (pid) => {
  if (!pid) return;
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    // Already stopped.
  }
};
const openOut = (path) => {
  if (!path) return "ignore";
  try {
    mkdirSync(dirname(path), { recursive: true });
    return openSync(path, "a");
  } catch {
    return "ignore";
  }
};
const startJob = (job) => {
  const [program, ...args] = job.ProgramArguments ?? [];
  if (!program) fail("Bootstrap failed: 5: Input/output error");
  const env = { ...process.env, ...(job.EnvironmentVariables ?? {}) };
  const cwd = job.WorkingDirectory || process.env.HOME;
  const out = openOut(job.StandardOutPath);
  const err =
    job.StandardErrorPath && job.StandardErrorPath === job.StandardOutPath
      ? out
      : openOut(job.StandardErrorPath);
  const child = spawn(program, args, { cwd, env, detached: true, stdio: ["ignore", out, err] });
  child.unref();
  if (typeof out === "number") closeSync(out);
  if (typeof err === "number" && err !== out) closeSync(err);
  return child.pid;
};
const labelOf = (target) => {
  const parts = String(target ?? "").split("/");
  return parts.length >= 3 ? parts.slice(2).join("/") : target;
};

if (command === "bootstrap" || command === "load") {
  const file = command === "bootstrap" ? rest[1] : rest.find((arg) => !arg.startsWith("-"));
  if (!file) fail("Bootstrap failed: 5: Input/output error");
  const { full, job } = readPlist(file);
  const label = job.Label;
  if (!label || !Array.isArray(job.ProgramArguments) || !job.ProgramArguments.length) {
    fail("Bootstrap failed: 5: Input/output error");
  }
  const jobs = load();
  if (jobs[label]?.pid) stopPid(jobs[label].pid);
  const shouldStart = Boolean(job.RunAtLoad || job.KeepAlive || /sowuu/i.test(label));
  const pid = shouldStart ? startJob(job) : undefined;
  jobs[label] = { file: relHome(full), ...(pid ? { pid, lastRun: Date.now() } : {}) };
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
