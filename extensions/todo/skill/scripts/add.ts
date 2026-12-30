import { defineScript } from "@sowuu/sdk/script";
import { newTask } from "../../src/changes.ts";

export default defineScript({
  description: "Records a new task and prints its path.",
  input: newTask.input,
  run: ({ input, resources }) => resources.create("todo", newTask, input),
});
