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
  readonly #step: Step;
  readonly times: (number | null)[];
  readonly #resolved = new Set<number>();
  readonly #taken = new Set<string>();

  constructor(step: Step, prevTime: number, stepTime: number) {
    this.#step = step;
    this.times = eventTimes(step.events, prevTime, stepTime);
  }

  /**
   * Applies events whose arrival time is `<= untilTime`. `if`-only events that have not matched yet remain open
   * until a later stop or `isFinal`, unless an `unless` alternative already took the same record ID or file path.
   */
  applyDue(untilTime: number, services: Services, home: string, isFinal: boolean): string[] {
    const says: string[] = [];
    for (const [index, event] of this.#step.events.entries()) {
      if (this.#resolved.has(index)) continue;
      const at = this.times[index];
      const isOnlySays =
        Boolean(event.says) && !event.add && !event.set && !event.write && !event.append;
      if (isOnlySays) {
        if (!isFinal) continue;
        this.#resolved.add(index);
        if (
          (!event.if || services.wasDone(event.if)) &&
          (!event.unless || !services.wasDone(event.unless))
        ) {
          says.push(event.says!);
        }
        continue;
      }
      const eventAt = at ?? untilTime;
      if (!isFinal && eventAt > untilTime) continue;

      const target = targetKey(event);
      if (target && this.#taken.has(target)) {
        this.#resolved.add(index);
        continue;
      }
      const ifOk = !event.if || services.wasDone(event.if);
      const unlessOk = !event.unless || !services.wasDone(event.unless);
      if (ifOk && unlessOk) {
        this.#resolved.add(index);
        if (target) this.#taken.add(target);
        performEvent(event, services, home, eventAt);
        if (event.says && isFinal) says.push(event.says);
      } else if (isFinal || event.unless) {
        // An `unless` event decides once its time passes; an `if`-only event can still fire later in the gap.
        this.#resolved.add(index);
      }
    }
    return says;
  }
}

function targetKey(event: StoryEvent): string | null {
  if (event.add && event.add.record.id !== undefined) {
    return `add:${event.add.service}:${event.add.collection}:${String(event.add.record.id)}`;
  }
  if (event.write) return `write:${event.write.path}`;
  return null;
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
