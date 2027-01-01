import * as fs from "node:fs";
import { dirname, join, normalize, sep } from "node:path";
import type { Step } from "./scenario.ts";
import type { Services } from "./services.ts";

/**
 * Lets everything in a step happen, and returns what the person says by themselves. Every condition looks at what was
 * done before the step.
 */
export function applyStep(step: Step, services: Services, home: string, time: number): string[] {
  const happening = step.events.filter(
    (event) =>
      (!event.if || services.wasDone(event.if)) &&
      (!event.unless || !services.wasDone(event.unless)),
  );
  const says: string[] = [];
  for (const { add, set, write, append, says: words } of happening) {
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
    if (words) says.push(words);
  }
  return says;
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
