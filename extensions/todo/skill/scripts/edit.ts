import { defineScript } from "@sowuu/sdk/script";
import { changes, edit } from "../../src/changes.ts";

const { title: _, ...optional } = changes;
const names = Object.keys(optional);

export default defineScript({
  description: "Corrects a task. What you leave out stays as it is.",
  input: {
    task: { type: "resource", of: "todo", required: true },
    ...changes,
    clear: { type: "list", description: `Fields to empty, any of ${names.join(",")}` },
  },
  run({ input: { task, clear = [], ...given }, resources }) {
    const unknown = clear.filter((name) => !names.includes(name));
    if (unknown.length > 0) {
      throw new Error(`--clear takes ${names.join(", ")}, not ${unknown.join(", ")}`);
    }
    if (Object.keys(given).length + clear.length === 0) throw new Error("Nothing to change");
    const emptied = Object.fromEntries(clear.map((name) => [name, null]));
    return resources.update(task, edit, { ...given, ...emptied });
  },
});
