import { defineScript } from "@sowuu/sdk/script";
import { cancel } from "../../src/changes.ts";

export default defineScript({
  description: "Marks a task as canceled, because nobody will do it.",
  input: { task: { type: "resource", of: "todo", required: true } },
  run: ({ input, resources }) => resources.update(input.task, cancel),
});
