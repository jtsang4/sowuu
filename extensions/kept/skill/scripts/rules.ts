import * as fs from "node:fs";
import { dirname, resolve } from "node:path";
import { defineScript } from "@sowuu/sdk/script";
import { withoutQuery } from "../../src/address.ts";
import { checkOutside } from "../../src/fetch.ts";
import { addRule, BUILT_IN, describeScope, removeRule, writtenRules } from "../../src/rules.ts";
import { State } from "../../src/state.ts";

export default defineScript({
  description: "List, add or remove rules, or take back permission for a program on this device.",
  input: {
    add: { type: "string", description: "JSON file with one rule" },
    remove: { type: "string", description: "ID of a rule that was added" },
    revoke: {
      type: "string",
      description: "Program name (as allowed here) whose permission to take back. Copies stay.",
    },
  },

  async run(call) {
    const localDir = await call.localDir();
    const { add, remove, revoke } = call.input;
    if (add) {
      const raw = JSON.parse(fs.readFileSync(add, "utf8")) as { program?: unknown; args?: unknown };
      if (typeof raw?.program === "string" && Array.isArray(raw.args)) {
        checkOutside(resolve(dirname(call.skillDir), ".."), [
          raw.program,
          ...raw.args.filter((a): a is string => typeof a === "string"),
        ]);
      }
      const rule = addRule(localDir, raw);
      console.log(`Added ${rule.id} on ${call.device.name}. To try it, keep a page with keep.ts.`);
    } else if (remove) {
      if (!removeRule(localDir, remove)) throw new Error(`There is no added rule ${remove}.`);
      console.log(`Removed ${remove}. The copies stay.`);
    } else if (revoke) {
      const state = new State(localDir);
      try {
        if (!state.disallow(revoke)) {
          const known = state.allowedAll().map((a) => a.program);
          throw new Error(
            known.length > 0
              ? `\`${revoke}\` is not allowed on ${call.device.name}. Allowed here: ${known.join(", ")}.`
              : `No program is allowed on ${call.device.name}.`,
          );
        }
      } finally {
        state.close();
      }
      console.log(
        `Took back permission for ${revoke} on ${call.device.name}. Future checks will not run it; copies stay.`,
      );
    } else {
      for (const rule of [...writtenRules(localDir), ...BUILT_IN])
        console.log(`${rule.id}  ${rule.program}  ${rule.match.source}`);
      const state = new State(localDir);
      try {
        const allowed = state.allowedAll();
        if (allowed.length > 0) {
          console.log(`\nAllowed on ${call.device.name}:`);
          for (const { program, path } of allowed) {
            const urls = state.pages(program).map((row) => withoutQuery(row.url));
            console.log(`  ${program}  ${path}  ${describeScope(urls, program, localDir)}`);
          }
        }
      } finally {
        state.close();
      }
    }
  },
});
