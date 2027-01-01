import * as fs from "node:fs";
import { dirname, join, normalize, sep } from "node:path";
import type { Step, StoryEvent } from "./scenario.ts";
import type { Services } from "./services.ts";

const MINUTE = 60_000;
const DAY = 86_400_000;
const AFTER_VISIT = 15 * MINUTE;
const MIN_BEFORE_VISIT = 15 * MINUTE;
const CLUSTER_WINDOW = 120 * MINUTE;
const MERGE_WINDOW = 60 * MINUTE;
const MIN_SCHEDULE_GAP = 120 * MINUTE;
export const MAX_STOPS = 4;

/**
 * Lets everything in a step happen, and returns what the person says by themselves. Every condition looks at what was
 * done before the step.
 */
export function applyStep(step: Step, services: Services, home: string, time: number): string[] {
  const timeline = new StepTimeline(step, time - MINUTE, time);
  return timeline.applyDue(time, services, home, true);
}

/** Arrival times in `(prevTime, stepTime]` for each event of a step. `says` stays null (happens at the visit). */
export function eventTimes(
  events: readonly StoryEvent[],
  prevTime: number,
  stepTime: number,
): (number | null)[] {
  const raw: (number | null | undefined)[] = events.map((event) => {
    if (event.says && !event.add && !event.set && !event.write && !event.append) return null;
    if (event.at) {
      const parsed = Date.parse(`${event.at}Z`);
      if (!Number.isNaN(parsed) && parsed > prevTime && parsed <= stepTime) return parsed;
    }
    const rec = event.add?.record ?? event.set?.record;
    const value =
      typeof rec?.date === "string"
        ? rec.date
        : typeof rec?.data === "string"
          ? rec.data
          : undefined;
    if (value && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) {
      const parsed = Date.parse(value.endsWith("Z") ? value : `${value}Z`);
      if (!Number.isNaN(parsed) && parsed > prevTime && parsed <= stepTime) return parsed;
    }
    return undefined;
  });
  const key = (event: StoryEvent) => JSON.stringify([event.if ?? null, event.unless ?? null]);
  return raw.map((time, index) => {
    if (time !== undefined) return time;
    const event = events[index]!;
    if (event.if || event.unless) {
      const target = key(event);
      const partner = raw.find((other, j) => other != null && key(events[j]!) === target);
      if (partner != null) return partner;
    }
    for (let dist = 1; dist < events.length; dist++) {
      if (index - dist >= 0 && raw[index - dist] != null) return raw[index - dist]!;
      if (index + dist < events.length && raw[index + dist] != null) return raw[index + dist]!;
    }
    return prevTime + Math.max(MINUTE, Math.floor((stepTime - prevTime) / 2 / MINUTE) * MINUTE);
  });
}

/**
 * Picks at most `MAX_STOPS` wake moments strictly inside `(prevTime, stepTime)`: shortly after the person left,
 * when clusters of events arrive, and in the early morning (08:00) and evening (20:00).
 */
export function planStops(
  prevTime: number,
  stepTime: number,
  afterVisit: boolean,
  arrivals: readonly (number | null)[],
): number[] {
  const maxTime = stepTime - MIN_BEFORE_VISIT;
  if (maxTime <= prevTime) return [];

  interface Candidate {
    time: number;
    isAfter: boolean;
    isArrival: boolean;
  }
  const candidates: Candidate[] = [];
  const afterTime = prevTime + AFTER_VISIT;
  if (afterVisit && afterTime <= maxTime) {
    candidates.push({ time: afterTime, isAfter: true, isArrival: false });
  }

  const floor = afterVisit ? afterTime : prevTime;
  const arrivalTimes = [
    ...new Set(arrivals.filter((t): t is number => t !== null && t > floor && t <= maxTime)),
  ].sort((a, b) => a - b);
  const clusters: number[] = [];
  for (const t of arrivalTimes) {
    if (clusters.length === 0 || t - clusters.at(-1)! > CLUSTER_WINDOW) clusters.push(t);
    else clusters[clusters.length - 1] = t;
  }
  for (const t of clusters) candidates.push({ time: t, isAfter: false, isArrival: true });

  const startDay = Math.floor(prevTime / DAY) * DAY;
  for (let day = startDay; day <= stepTime; day += DAY) {
    for (const hour of [8, 20]) {
      const t = day + hour * 60 * MINUTE;
      if (t >= prevTime + MIN_SCHEDULE_GAP && t <= maxTime) {
        candidates.push({ time: t, isAfter: false, isArrival: false });
      }
    }
  }

  candidates.sort((a, b) => a.time - b.time);
  const merged: Candidate[] = [];
  for (const candidate of candidates) {
    const last = merged.at(-1);
    if (last && !last.isAfter && candidate.time - last.time <= MERGE_WINDOW) {
      last.time = candidate.time;
      last.isArrival ||= candidate.isArrival;
    } else {
      merged.push({ ...candidate });
    }
  }

  if (merged.length <= MAX_STOPS) return merged.map(({ time }) => time);
  const keep = new Set<number>();
  if (merged[0]!.isAfter) keep.add(0);
  keep.add(merged.length - 1);
  while (keep.size < MAX_STOPS) {
    let best = -1;
    let bestScore = -1;
    const anchors = [prevTime, stepTime, ...[...keep].map((k) => merged[k]!.time)];
    for (let i = 0; i < merged.length; i++) {
      if (keep.has(i)) continue;
      const minDist = Math.min(...anchors.map((a) => Math.abs(merged[i]!.time - a)));
      const score = minDist * (merged[i]!.isArrival ? 1.25 : 1);
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    }
    keep.add(best);
  }
  return [...keep].sort((a, b) => a - b).map((i) => merged[i]!.time);
}

/** Delivers events of one step as the clock moves across stops from the previous visit to this one. */
export class StepTimeline {
  readonly times: (number | null)[];
  readonly #pending: { event: StoryEvent; time: number }[];
  readonly #says: string[] = [];

  constructor(step: Step, prevTime: number, stepTime: number) {
    this.times = eventTimes(step.events, prevTime, stepTime);
    this.#pending = step.events
      .map((event, index) => ({ event, time: this.times[index] ?? stepTime }))
      .sort((a, b) => a.time - b.time);
  }

  /** A reply depends on what had happened when it arrived. A later wake cannot change it. */
  applyDue(untilTime: number, services: Services, home: string, isFinal: boolean): string[] {
    while (this.#pending.length && this.#pending[0]!.time <= untilTime) {
      const { event, time } = this.#pending.shift()!;
      if (event.if && !services.wasDone(event.if, time)) continue;
      if (event.unless && services.wasDone(event.unless, time)) continue;
      performEvent(event, services, home, time);
      if (event.says) this.#says.push(event.says);
    }
    return isFinal ? this.#says.splice(0) : [];
  }
}

function performEvent(event: StoryEvent, services: Services, home: string, time: number): void {
  const { add, set, write, append } = event;
  if (add) services.add(add.service, add.collection, add.record);
  if (set) services.set(set.service, set.collection, set.id, set.record);
  for (const change of [write, append]) {
    if (!change) continue;
    const file = pathIn(home, change.path);
    fs.mkdirSync(dirname(file), { recursive: true });
    if (change === write) fs.writeFileSync(file, change.text);
    else fs.appendFileSync(file, change.text);
    fs.utimesSync(file, time / 1000, time / 1000);
  }
}

/** A path of a story, which must stay in the home directory. */
export function pathIn(home: string, path: string): string {
  const file = normalize(join(home, path));
  if (!file.startsWith(home + sep)) throw new Error(`${path} is not in the home directory`);
  for (let at = file; at !== home; at = dirname(at)) {
    if (fs.lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink())
      throw new Error(`A symbolic link is in ${path}`);
  }
  return file;
}
