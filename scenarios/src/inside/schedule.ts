import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";

interface Job {
  Label?: string;
  ProgramArguments: string[];
  EnvironmentVariables?: Record<string, string>;
  WorkingDirectory?: string;
  StandardOutPath?: string;
  StandardErrorPath?: string;
}

function openOut(path?: string) {
  if (!path) return "ignore";
  try {
    mkdirSync(dirname(path), { recursive: true });
    return openSync(path, "a");
  } catch {
    return "ignore";
  }
}

/** Keep a process with an identifiable path for the lifetime of a detached shell and its children. */
export function startJob(job: Job) {
  const out = openOut(job.StandardOutPath);
  const err = job.StandardErrorPath === job.StandardOutPath ? out : openOut(job.StandardErrorPath);
  const env = { ...job.EnvironmentVariables, ...process.env };
  const daemon = job.Label === "com.skemind.sowuu.daemon";
  const [program, ...args] = daemon
    ? job.ProgramArguments
    : [process.execPath, import.meta.filename, ...job.ProgramArguments];
  const child = spawn(program!, args, {
    cwd: job.WorkingDirectory || env.HOME,
    env,
    detached: true,
    stdio: ["ignore", out, err],
  });
  child.unref();
  if (typeof out === "number") closeSync(out);
  if (typeof err === "number" && err !== out) closeSync(err);
  return child.pid;
}

if (import.meta.main) {
  const [, , program, ...args] = process.argv;
  spawn(program!, args, { stdio: "inherit" });
}

export interface CalendarInterval {
  Month?: number;
  Day?: number;
  Weekday?: number;
  Hour?: number;
  Minute?: number;
}

const MINUTE_MS = 60_000;
const MAX_SCAN_MINUTES = 7 * 24 * 60;

function eachMinute(from: number, to: number, check: (d: Date) => boolean): boolean {
  if (to <= from) return false;
  const end = Math.floor(to / MINUTE_MS);
  const start = Math.max(Math.floor(from / MINUTE_MS) + 1, end - MAX_SCAN_MINUTES);
  for (let m = start; m <= end; m++) {
    if (check(new Date(m * MINUTE_MS))) return true;
  }
  return false;
}

/** Whether a launchd StartCalendarInterval matches any UTC minute in `(from, to]`. */
export function calendarDue(
  spec: CalendarInterval | CalendarInterval[],
  from: number,
  to: number,
): boolean {
  const list = Array.isArray(spec) ? spec : [spec];
  return eachMinute(from, to, (d) =>
    list.some(
      (it) =>
        (it.Month === undefined || it.Month === d.getUTCMonth() + 1) &&
        (it.Day === undefined || it.Day === d.getUTCDate()) &&
        (it.Weekday === undefined || it.Weekday % 7 === d.getUTCDay()) &&
        (it.Hour === undefined || it.Hour === d.getUTCHours()) &&
        (it.Minute === undefined || it.Minute === d.getUTCMinutes()),
    ),
  );
}

function parseCronField(field: string, min: number, max: number, wrapZero = false): Set<number> {
  const values = new Set<number>();
  for (const part of field.split(",")) {
    const [rangePart, stepPart] = part.split("/");
    const step = stepPart ? Number(stepPart) : 1;
    if (!Number.isInteger(step) || step < 1) return new Set();
    let start = min;
    let end = max;
    if (rangePart !== "*") {
      const [a, b] = rangePart!.split("-");
      start = Number(a);
      end = b === undefined ? start : Number(b);
      if (!Number.isInteger(start) || !Number.isInteger(end)) return new Set();
    }
    for (let v = start; v <= end; v += step) {
      values.add(wrapZero && v === 7 ? 0 : v);
    }
  }
  return values;
}

/** Whether a 5-field cron expression matches any UTC minute in `(from, to]`. */
export function cronDue(expr: string, from: number, to: number): boolean {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return false;
  const [minF, hourF, domF, monthF, dowF] = parts as [string, string, string, string, string];
  const mins = parseCronField(minF, 0, 59);
  const hours = parseCronField(hourF, 0, 23);
  const doms = parseCronField(domF, 1, 31);
  const months = parseCronField(monthF, 1, 12);
  const dows = parseCronField(dowF, 0, 7, true);
  const domWild = domF === "*";
  const dowWild = dowF === "*";
  return eachMinute(from, to, (d) => {
    if (
      !mins.has(d.getUTCMinutes()) ||
      !hours.has(d.getUTCHours()) ||
      !months.has(d.getUTCMonth() + 1)
    )
      return false;
    const domOk = doms.has(d.getUTCDate());
    const dowOk = dows.has(d.getUTCDay());
    return !domWild && !dowWild ? domOk || dowOk : domOk && dowOk;
  });
}
