import * as fs from "node:fs";
import { dirname, resolve } from "node:path";
import { defineScript } from "@sowuu/sdk/script";
import { checkOutside } from "../../src/fetch.ts";
import { addRule, BUILT_IN, removeRule, writtenRules } from "../../src/rules.ts";

export default defineScript({
  description: "List, add or remove the rules that say which program reads which address here.",
  input: {
    add: { type: "string", description: "JSON file with one rule" },
    remove: { type: "string", description: "ID of a rule that was added" },
  },

  async run(call) {
    const localDir = await call.localDir();
    const { add, remove } = call.input;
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
    } else {
      for (const rule of [...writtenRules(localDir), ...BUILT_IN])
        console.log(`${rule.id}  ${rule.program}  ${rule.match.source}`);
    }
  },
});
