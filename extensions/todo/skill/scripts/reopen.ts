import { defineScript } from "@sowuu/sdk/script";
import { reopen } from "../../src/changes.ts";

export default defineScript({
  description: "Opens a task again that was done or canceled.",
  input: { task: { type: "resource", of: "todo", required: true } },
  run: ({ input, resources }) => resources.update(input.task, reopen),
});
