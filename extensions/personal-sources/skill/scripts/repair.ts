import { randomUUID } from "node:crypto";
import { defineScript } from "@sowuu/sdk/script";
import { listTargets, trial } from "../../src/convert.ts";
import { detailCacheKey } from "../../src/details.ts";
import { isMultiProgram } from "../../src/input.ts";
import { open, reader } from "../../src/state.ts";

export default defineScript({
  description:
    "Replace the conversion after replaying both local samples. Access and schedule stay the same.",
  input: {
    name: { type: "string", required: true, description: "The approved source name" },
    reader: { type: "string", required: true, description: "File defining the new items(text)" },
    expect: {
      type: "number",
      required: true,
      description: "Number of entries counted in the failed input",
    },
  },
  async run(call) {
    const { name, expect } = call.input;
    const db = open(await call.localDir(), name);
    const source = db.source;
    const live = source?.live;
    if (!source || !live || live.device !== call.device.id || !live.failed || live.pending)
      throw new Error("No failed input awaiting repair here. Check sowuu auto ls.");
    const code = reader(call.input.reader);
    const multi = isMultiProgram(source.input);
    const old = await trial(code, live.good.text, source.empty, {
      details: live.good.details,
      multi,
    });
    const entries = (rows: typeof old.rows) =>
      JSON.stringify(rows.map((row) => JSON.stringify(row)).sort());
    if (entries(old.rows) !== entries(live.good.rows))
      throw new Error("The new conversion must reproduce every last good entry exactly.");
    const text = live.failed.text;
    let failedDetails: Record<string, string> | undefined;
    let failedDetailErrors: Record<string, string> | undefined;
    if (source.input.kind === "program" && source.input.detail) {
      const targets = await listTargets(code, text, source.empty, multi);
      const saved = live.failed.details ?? {};
      const savedErrors = live.failed.detailErrors ?? {};
      const cache = live.detailCache ?? {};
      const details: Record<string, string> = {};
      const detailErrors: Record<string, string> = {};
      const missingTargets = new Map<string, string>();
      for (const target of targets) {
        if (savedErrors[target.rowId]) {
          const reason = savedErrors[target.rowId]!;
          detailErrors[target.rowId] = reason;
          missingTargets.set(target.targetId, reason);
        } else if (Object.prototype.hasOwnProperty.call(saved, target.targetId)) {
          details[target.targetId] = saved[target.targetId]!;
        } else {
          const cached =
            cache[detailCacheKey(target.rowId, target.targetId)] ?? cache[target.targetId];
          if (
            cached &&
            cached.sig === target.sig &&
            cached.error === undefined &&
            cached.text !== undefined
          ) {
            details[target.targetId] = cached.text;
          } else {
            const reason = "Detail not yet fetched for repaired input";
            detailErrors[target.rowId] = reason;
            missingTargets.set(target.targetId, reason);
          }
        }
      }
      for (const [targetId, reason] of missingTargets) {
        delete details[targetId];
        for (const target of targets) {
          if (target.targetId === targetId) detailErrors[target.rowId] ??= reason;
        }
      }
      if (Object.keys(details).length > 0) failedDetails = details;
      if (Object.keys(detailErrors).length > 0) failedDetailErrors = detailErrors;
    }
    const fixed = await trial(code, text, source.empty, {
      details: failedDetails,
      multi,
    });
    if (fixed.rows.length !== expect)
      throw new Error(
        `Expected ${expect} entries in the failed input, received ${fixed.rows.length}.`,
      );
    live.code = code;
    live.forms = [...new Set([...live.forms, ...fixed.forms])];
    live.pending = {
      receipt: randomUUID(),
      sample: {
        text,
        ...fixed,
        ...(failedDetails && { details: failedDetails }),
        ...(failedDetailErrors && { detailErrors: failedDetailErrors }),
      },
    };
    db.save(source);
    console.log(
      `Both samples passed. The next check will apply ${expect} entries from the saved input.`,
    );
    console.log(
      "Find the ID with sowuu auto ls. Run sowuu auto run <id> to apply it now, then again to check the source.",
    );
  },
});
