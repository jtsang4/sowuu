import { defineScript } from "@sowuu/sdk/script";
import { newProject } from "../../src/changes.ts";

export default defineScript({
  description: "Records a new project and prints its path.",
  input: newProject.input,
  run: ({ input, resources }) => resources.create("project", newProject, input),
});
