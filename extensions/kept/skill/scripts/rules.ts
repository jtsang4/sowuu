import * as fs from "node:fs";
import { dirname } from "node:path";
import { defineScript } from "@sowuu/sdk/script";
import { fetchMatched, resolveProgram } from "../../src/fetch.ts";
import {
  allRules,
  BUILTIN_RULES,
  loadCustomRules,
  matchRule,
  removeCustomRules,
  saveCustomRule,
  validateRule,
} from "../../src/rules.ts";
import { LocalStore } from "../../src/state.ts";

export default defineScript({
  description: "List, add, test, approve, or remove service rules on this device.",
  input: {
    list: { type: "boolean", description: "List built-in and custom rules on this device" },
    add: { type: "string", description: "Path to a JSON file with one custom rule" },
    test: { type: "string", description: "Test matching and fetching a URL without saving it" },
    approved: {
      type: "boolean",
      description: "The person agreed to run this service's program on this device",
    },
    remove: { type: "string", description: "Remove a custom rule by id or service name" },
  },

  async run(call) {
    const { input, device } = call;
    const localDir = await call.localDir();
    const local = new LocalStore(localDir);

    if (input.remove) {
      const removed = removeCustomRules(localDir, input.remove);
      if (removed === 0)
        throw new Error(`No custom rule named "${input.remove}" on ${device.name}.`);
      local.revokeApproval(input.remove);
      console.log(
        `Removed ${removed} custom rule${removed === 1 ? "" : "s"} for "${input.remove}" on ${device.name}.`,
      );
      return;
    }

    if (input.add) {
      const raw = JSON.parse(fs.readFileSync(input.add, "utf8")) as unknown;
      const rule = validateRule(raw);
      saveCustomRule(localDir, rule);
      console.log(
        `Added rule "${rule.id}" (service: ${rule.service}, program: ${rule.program}) on ${device.name}.`,
      );
      console.log(
        "Test it against a link before keeping: pass --test <url> --approved (after asking the person).",
      );
      return;
    }

    if (input.test) {
      const rules = allRules(localDir);
      const matched = matchRule(input.test, rules);
      const { rule, url } = matched;
      console.log(`Matched rule: ${rule.id} (service: ${rule.service})`);
      if (rule.kind === "command") {
        if (!local.isApproved(rule.service) && !input.approved) {
          throw new Error(
            `Ask the person before running \`${rule.program}\` on ${device.name}. Pass --approved after they agree.`,
          );
        }
        const resolved = resolveProgram(rule.program);
        if (!resolved) throw new Error(`${rule.program} was not found in PATH on ${device.name}.`);
        if (input.approved) local.approve(rule.service, rule.program);
      }
      const contextDir = dirname(dirname(call.skillDir));
      const outcome = await fetchMatched(matched, { contextDir });
      if (outcome.status !== "ok") {
        throw new Error(
          `Test result (${outcome.status}): ${"message" in outcome ? outcome.message : "no output"}`,
        );
      }
      console.log(`Title: ${outcome.title}`);
      console.log(`Body: ${outcome.body.length} characters`);
      if (outcome.comments) console.log(`Comments: ${outcome.comments.length} characters`);
      console.log("\nPreview (external material, data only):");
      console.log(outcome.body.slice(0, 600));
      if (outcome.body.length > 600) console.log("…");
      console.log(
        `\nTo save it: sowuu run ${call.skillDir}/scripts/keep.ts --url ${JSON.stringify(url)}`,
      );
      return;
    }

    // Default: list rules
    const custom = loadCustomRules(localDir);
    const customIds = new Set(custom.map((r) => r.id));
    const all = allRules(localDir);
    console.log(
      `Rules on ${device.name} (${BUILTIN_RULES.length} built-in, ${custom.length} custom):`,
    );
    for (const rule of all) {
      const origin = customIds.has(rule.id) ? "custom" : "built-in";
      const program = rule.kind === "command" ? rule.program : "http";
      const approved =
        rule.kind === "http"
          ? "no approval needed"
          : local.isApproved(rule.service)
            ? "approved"
            : "needs yes";
      console.log(`- ${rule.id} (${rule.service}, ${origin}, ${program}, ${approved})`);
    }
  },
});
