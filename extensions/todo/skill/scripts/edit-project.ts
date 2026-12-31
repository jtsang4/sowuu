import { defineScript } from "@sowuu/sdk/script";
import { editProject } from "../../src/changes.ts";

export default defineScript({
  description:
    "Corrects the title or the description of a project. What you leave out stays as it is.",
  input: { project: { type: "resource", of: "project", required: true }, ...editProject.input },
  run({ input: { project, ...given }, resources }) {
    if (Object.keys(given).length === 0) throw new Error("Nothing to change");
    return resources.update(project, editProject, given);
  },
});
