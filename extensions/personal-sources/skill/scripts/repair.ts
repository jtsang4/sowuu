import { randomUUID } from "node:crypto";
import { defineScript } from "@sowuu/sdk/script";
import { newFields, trial } from "../../src/convert.ts";
import type { Result } from "../../src/convert.ts";
import { current, finish, listed } from "../../src/details.ts";
import { open, reader } from "../../src/state.ts";

export default defineScript({
  description:
    "Replace the conversion after replaying local samples. Access and schedule stay the same.",
  input: {
    name: { type: "string", required: true, description: "The approved source name" },
    reader: { type: "string", required: true, description: "File defining the new items(text)" },
    expect: {
      type: "number",
      required: true,
      description: "Number of entries counted in the input",
    },
  },
  async run(call) {
    const { name, expect } = call.input;
    const db = open(await call.localDir(), name);
    const source = db.source;
    const live = source?.live;
    const rawIds = new Set(live?.good.rows.filter((row) => row.raw).map((row) => row.id));
    if (
      !source ||
      !live ||
      live.device !== call.device.id ||
      (!live.failed && !rawIds.size) ||
      live.pending
    )
      throw new Error("No failed input awaiting repair here. Check sowuu auto ls.");
    const code = reader(call.input.reader);
    const { good } = live;
    const oldList = await trial(code, good.text, source.empty);
    const old = await finish(code, oldList, good.details);
    const unchanged = (rows: typeof old.rows) =>
      JSON.stringify(
        rows
          .filter((row) => !rawIds.has(row.id))
          .map(({ id, title, body, date, detail }) =>
            JSON.stringify({
              id,
              title,
              body,
              ...(date !== undefined && { date }),
              ...(detail && { detail }),
            }),
          )
          .sort(),
      );
    const oldIds = new Set(old.rows.map((row) => row.id));
    if (unchanged(old.rows) !== unchanged(good.rows) || [...rawIds].some((id) => !oldIds.has(id)))
      throw new Error("The new conversion must reproduce every last good entry exactly.");
    let text: string | string[];
    let fixed: Result;
    if (live.failed) {
      text = live.failed.text;
      const list = await trial(code, text, source.empty);
      fixed = await finish(code, list, current(list.rows, live.failed.details));
    } else {
      text = good.text;
      const wanted = listed(oldList.rows);
      const details = old.details
        ? Object.fromEntries(
            Object.entries(old.details)
              .filter(([id]) => wanted.has(id))
              .map(([id, detail]) => [id, { ...detail, of: wanted.get(id)! }]),
          )
        : undefined;
      fixed = { ...old, ...(details && Object.keys(details).length ? { details } : {}) };
    }
    if (fixed.rows.length !== expect)
      throw new Error(
        `Expected ${expect} entries in the ${live.failed ? "failed" : "saved"} input, received ${fixed.rows.length}.`,
      );
    const learned = newFields(text, live.forms, fixed.rows);
    live.code = code;
    live.forms = [...new Set([...live.forms, ...fixed.forms])];
    live.pending = { receipt: randomUUID(), sample: { text, ...fixed } };
    db.save(source);
    console.log(
      `${live.failed ? "Both samples" : "The sample"} passed. The next check will apply ${expect} entries from the saved input.`,
    );
    if (learned.known.length) {
      console.log(
        `Now known: ${learned.known.join(", ")}.${learned.unseen.length ? ` No entry shows a value for: ${learned.unseen.join(", ")}.` : ""}`,
      );
    }
    console.log(
      "Find the ID with sowuu auto ls. Run sowuu auto run <id> to apply it now, then again to check the source.",
    );
  },
});
