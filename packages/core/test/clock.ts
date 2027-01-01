import * as fs from "node:fs";
import { join } from "node:path";
import { files } from "./helpers.ts";

/** An extension that runs by itself and writes down what it does. */
export function fixture(dir: string, collector: string) {
  const builtinDir = join(dir, "builtin");
  files(join(builtinDir, "clock"), {
    "package.json": {
      name: "clock",
      version: "1.0.0",
      sowuu: {
        title: "Clock",
        api: 1,
        collector: "clock.ts",
        types: "types.ts",
        owns: ["tick", "count"],
      },
    },
    "types.ts": `export default (ctx) => ctx.type({ id: "tick", title: "Tick", actions: {} });`,
    "clock.ts": `
      import { spawn } from "node:child_process";
      import { appendFileSync, existsSync } from "node:fs";
      const log = (text) => appendFileSync(${JSON.stringify(join(dir, "events"))}, text + "\\n");
      const wait = () => new Promise(resolve => {
        const timer = setInterval(() => {
          if (existsSync(${JSON.stringify(join(dir, "finish"))})) { clearInterval(timer); resolve(); }
        }, 20);
      });
      export default (ctx) => {
        const source = { id: "ticks", title: "Ticks", writes: "tick", interval: 3600, relation: "own",
          fetch: ({ id }) => ({ title: id, body: id }) };
        ${collector}
      };`,
  });
  return { builtinDir };
}

export const events = (dir: string) =>
  fs.existsSync(join(dir, "events"))
    ? fs.readFileSync(join(dir, "events"), "utf8").trim().split("\n")
    : [];
export const ticks = { extension: "clock", source: "ticks" };
