import { defineScript } from "@sowuu/sdk/script";
import { reopenProject } from "../../src/changes.ts";

export default defineScript({
  description: "Makes an archived project active again.",
  input: { project: { type: "resource", of: "project", required: true } },
  run: ({ input, resources }) => resources.update(input.project, reopenProject),
});
