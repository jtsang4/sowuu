import { defineScript } from "@sowuu/sdk/script";
import { archiveProject } from "../../src/changes.ts";

export default defineScript({
  description: "Archives a project that is over. Its tasks stay.",
  input: { project: { type: "resource", of: "project", required: true } },
  run: ({ input, resources }) => resources.update(input.project, archiveProject),
});
