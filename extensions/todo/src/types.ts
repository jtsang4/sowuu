import { defineTypes } from "@sowuu/sdk";
import * as change from "./changes.ts";

const STATUS = [...change.OPEN, ...change.CLOSED];

export default defineTypes((ctx) => {
  ctx.type({
    id: "project",
    title: "Project",
    plural: "Projects",
    create: change.newProject,
    actions: {
      archive: { title: "Archive", ...change.archiveProject },
      reopen: { title: "Reopen", ...change.reopenProject },
      edit: { title: "Edit", ...change.editProject },
    },
  });

  ctx.type({
    id: "todo",
    title: "Task",
    plural: "Tasks",
    date: { field: "due", order: "asc", overdue: { status: change.OPEN } },
    create: change.newTask,
    actions: {
      done: { title: "Complete", ...change.finish },
      reopen: { title: "Reopen", ...change.reopen },
      note: {
        title: "Add note",
        description: "Record progress or a finding without changing the description",
        ...change.note,
      },
      claim: {
        title: "Claim",
        description: "Take the task, so that nobody else works on it",
        // The app offers it only for these. Others learn from the action itself who has the task.
        when: { status: ["open"] },
        ...change.claim(ctx.device),
      },
      release: { title: "Release", description: "Give the task back", ...change.release },
      edit: {
        title: "Edit",
        ...change.edit,
        input: { ...change.changes, status: { type: "enum", label: "Status", options: STATUS } },
      },
      cancel: {
        title: "Cancel task",
        description: "Close this task without completing it",
        ...change.cancel,
      },
    },
  });
});
