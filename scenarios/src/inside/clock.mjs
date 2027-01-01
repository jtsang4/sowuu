// Loaded into every Node.js program of an invented person with `NODE_OPTIONS=--import=<this file>`. It moves the
// clock by the number of milliseconds in the file `offset` beside it. Time itself goes on as usual.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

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

// A trigger that dates changes runs on SQLite's clock, independently of JavaScript.
// Register per connection, so reopening a saved database uses the new offset.
const dated = new WeakSet();
for (const name of ["exec", "prepare"]) {
  const original = DatabaseSync.prototype[name];
  DatabaseSync.prototype[name] = function (...args) {
    if (!dated.has(this)) {
      dated.add(this);
      const seconds = this.prepare("SELECT unixepoch(?, '+0 seconds') AS value");
      this.function("unixepoch", () => Math.floor(now() / 1000));
      this.function("unixepoch", (value) => {
        if (/^subsec(ond)?$/i.test(value)) return now() / 1000;
        if (value === "now") return Math.floor(now() / 1000);
        return seconds.get(value).value;
      });
    }
    return original.apply(this, args);
  };
}

// Sowuu names a device after the computer, and that is not the one of whoever runs the story.
os.hostname = () => "Home-Mac";
syncBuiltinESMExports();

// Both versions use the same IPC for extensions. A watch stays open until shutdown.
if (process.send && process.argv[1] === join(import.meta.dirname, "../opt/sowuu/dist/worker.mjs")) {
  const busy = join(os.tmpdir(), `worker-${process.pid}`);
  const pending = new Set();
  const finish = (id) => {
    if (pending.delete(id) && !pending.size) rmSync(busy, { force: true });
  };
  // Installing a message listener during preload would consume calls before the worker is ready.
  const observe = ({ type, id, method }) => {
    if (type === "cancel") finish(id);
    if (type === "call" && method !== "watch") {
      if (!pending.size) writeFileSync(busy, "");
      pending.add(id);
    }
  };
  function ready(name) {
    if (name !== "message") return;
    process.off("newListener", ready);
    process.on("message", observe);
  }
  process.on("newListener", ready);
  const send = process.send.bind(process);
  process.send = function (message, ...args) {
    if (message.type === "result" || message.type === "error") finish(message.id);
    return send(message, ...args);
  };
}
