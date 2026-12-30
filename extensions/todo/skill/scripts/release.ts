import { defineScript } from "@sowuu/sdk/script";
import { release } from "../../src/changes.ts";

export default defineScript({
  description: "Gives a claimed task back, so that somebody else can take it.",
  input: { task: { type: "resource", of: "todo", required: true } },
  run: ({ input, resources }) => resources.update(input.task, release),
});
