import { randomUUID } from "node:crypto";
import { defineBackend } from "@sowuu/sdk";
import type { ActionDefinition, Fields } from "@sowuu/sdk";

const STATUS = ["open", "doing", "done", "canceled"] as const;

const details: Fields = {
  title: { type: "string", label: "Title", required: true },
  description: { type: "text", label: "Description" },
  project: { type: "string", label: "Project", description: "Address of a project" },
  due: { type: "string", label: "Due", description: "Date, such as 2027-01-31" },
  tags: { type: "list", label: "Tags" },
};

const optional = (fields: Fields): Fields =>
  Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, { ...v, required: false }]));

const OPEN = ["open", "doing"];
const CLOSED = ["done", "canceled"];

const moveTo = (status: string, title: string): ActionDefinition => ({
  title,
  when: { status: OPEN },
  run: () => ({ set: { status }, message: `Now ${status}` }),
});

export default defineBackend((ctx) => {
  ctx.type({
    id: "project",
    title: "Project",
    plural: "Projects",
    fields: { status: { type: "enum", options: ["active", "archived"], list: true } },
    create: {
      input: {
        title: { type: "string", label: "Title", required: true },
        description: { type: "text", label: "Description" },
      },
      run: ({ input }) => ({
        title: input.title as string,
        meta: { status: "active" },
        body: (input.description as string | undefined) ?? "",
      }),
    },
    actions: {
      archive: {
        title: "Archive",
        when: { status: ["active"] },
        run: () => ({ set: { status: "archived" } }),
      },
      reopen: {
        title: "Reopen",
        when: { status: ["archived"] },
        run: () => ({ set: { status: "active" } }),
      },
    },
  });

  ctx.type({
    id: "todo",
    title: "Task",
    plural: "Tasks",
    fields: {
      status: { type: "enum", options: STATUS, list: true },
      assignee: { type: "string", list: true },
      project: { type: "string", list: true },
      due: { type: "string" },
      tags: { type: "list" },
    },
    create: {
      input: details,
      run({ input: { title, description, ...meta } }) {
        return {
          title: title as string,
          meta: { status: "open", ...meta },
          body: (description as string | undefined) ?? "",
        };
      },
    },
    actions: {
      claim: {
        title: "Claim",
        when: { status: ["open"] },
        description: "Take the task, so that nobody else works on it",
        exclusive: true,
        run({ resource: { meta }, actor }) {
          const owner = `${actor}@${ctx.device.slug}`;
          if (meta.assignee && meta.assignee !== owner) {
            throw new Error(`Already claimed by ${JSON.stringify(meta.assignee)}`);
          }
          if (meta.status === "done" || meta.status === "canceled") {
            throw new Error(`This task is ${meta.status}`);
          }
          return { set: { status: "doing", assignee: owner }, message: `Claimed by ${owner}` };
        },
      },
      release: {
        title: "Release",
        when: { status: ["doing"] },
        description: "Give the task back",
        run: () => ({ set: { status: "open", assignee: null }, message: "Released" }),
      },
      done: moveTo("done", "Complete"),
      cancel: moveTo("canceled", "Cancel"),
      reopen: {
        title: "Reopen",
        when: { status: CLOSED },
        run: () => ({ set: { status: "open", assignee: null }, message: "Now open" }),
      },
      edit: {
        title: "Edit",
        input: { ...optional(details), status: { type: "enum", label: "Status", options: STATUS } },
        run({ input: { title, description, ...set } }) {
          return {
            set,
            ...(typeof title === "string" && { title }),
            ...(typeof description === "string" && { body: `${description}\n` }),
          };
        },
      },
      note: {
        title: "Add note",
        description: "Record progress or a finding without changing the description",
        input: { text: { type: "text", label: "Note", required: true } },
        run({ input, actor }) {
          // One file per note, so that notes from several devices never conflict.
          const time = new Date().toISOString();
          const name = `notes/${time.slice(0, 19).replaceAll(":", "")}-${randomUUID().slice(0, 4)}.md`;
          const text = `---\nauthor: ${JSON.stringify(actor)}\ntime: ${time}\n---\n${input.text as string}\n`;
          return { files: { [name]: text }, message: "Note added" };
        },
      },
    },
  });
});
