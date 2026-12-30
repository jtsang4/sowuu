import { defineScript } from "@sowuu/sdk/script";
import { note } from "../../src/changes.ts";

export default defineScript({
  description: "Adds a note to a task: progress, a finding, or why it was given back.",
  input: { task: { type: "resource", of: "todo", required: true }, ...note.input },
  run: ({ input: { task, text }, resources }) => resources.update(task, note, { text }),
});
