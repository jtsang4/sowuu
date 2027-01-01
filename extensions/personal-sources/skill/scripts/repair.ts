import { randomUUID } from "node:crypto";
import { defineScript } from "@sowuu/sdk/script";
import { trial } from "../../src/convert.ts";
import { current, finish } from "../../src/details.ts";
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
    const { good } = live;
    const old = await finish(code, await trial(code, good.text, source.empty), good.details);
    const entries = (rows: typeof old.rows) =>
      JSON.stringify(rows.map(({ unread: _, ...row }) => JSON.stringify(row)).sort());
    if (entries(old.rows) !== entries(good.rows))
      throw new Error("The new conversion must reproduce every last good entry exactly.");
    const { text, details } = live.failed;
    const list = await trial(code, text, source.empty);
    const fixed = await finish(code, list, current(list.rows, details));
    if (fixed.rows.length !== expect)
      throw new Error(
        `Expected ${expect} entries in the failed input, received ${fixed.rows.length}.`,
      );
    live.code = code;
    live.forms = [...new Set([...live.forms, ...fixed.forms])];
    live.pending = { receipt: randomUUID(), sample: { text, ...fixed } };
    db.save(source);
    console.log(
      `Both samples passed. The next check will apply ${expect} entries from the saved input.`,
    );
    console.log(
      "Find the ID with sowuu auto ls. Run sowuu auto run <id> to apply it now, then again to check the source.",
    );
  },
});
