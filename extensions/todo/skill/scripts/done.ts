import { defineScript } from "@sowuu/sdk/script";
import { finish } from "../../src/changes.ts";

export default defineScript({
  description: "Marks a task as done.",
  input: { task: { type: "resource", of: "todo", required: true } },
  run: ({ input, resources }) => resources.update(input.task, finish),
});
