import { defineScript } from "@sowuu/sdk/script";
import { claim } from "../../src/changes.ts";

export default defineScript({
  description: "Takes an open task, so that nobody else works on it. Fails if somebody has it.",
  input: { task: { type: "resource", of: "todo", required: true } },
  run: ({ input, device, resources }) => resources.update(input.task, claim(device)),
});
