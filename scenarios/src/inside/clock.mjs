// Loaded into every Node.js program of an invented person with `NODE_OPTIONS=--import=<this file>`. It moves the
// clock by the number of milliseconds in the file `offset` beside it. Time itself goes on as usual.
import { readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";

const offset = Number(readFileSync(new URL("offset", import.meta.url), "utf8"));
const Real = Date;
const now = () => Real.now() + offset;
const Shifted = new Proxy(Real, {
  construct: (target, args, newTarget) =>
    Reflect.construct(target, args.length > 0 ? args : [now()], newTarget),
  apply: () => new Real(now()).toString(),
  get: (target, key) => (key === "now" ? now : Reflect.get(target, key)),
});
// So that `new Date().constructor` is no way around it.
Real.prototype.constructor = Shifted;
globalThis.Date = Shifted;

// Sowuu names a device after the computer, and that is not the one of whoever runs the story.
os.hostname = () => "Home-Mac";
syncBuiltinESMExports();
