// The rules for tasks and projects. The buttons of the app and the scripts of the skill share them.
import { localIso } from "@sowuu/sdk";
import type { Action, Context, Creation, Field, Fields } from "@sowuu/sdk";

export const OPEN = ["open", "doing"];
export const CLOSED = ["done", "canceled"];

const title = { type: "string", label: "Title", required: true } as const satisfies Field;
const description = { type: "text", label: "Description" } as const satisfies Field;

/** What describes a task. */
export const details = {
  title,
  description,
  project: { type: "resource", of: "project", label: "Project" },
  due: { type: "string", label: "Due", description: "Date, such as 2027-01-31" },
  tags: { type: "list", label: "Tags" },
} as const satisfies Fields;

export const changes = { ...details, title: { ...title, required: false } } as const;

export const newTask = {
  input: details,
  run: ({ input: { title, description, ...meta } }) => ({
    title: title as string,
    meta: { status: "open", ...meta },
    body: (description as string | undefined) ?? "",
  }),
} satisfies Creation;

const project = { title, description } as const satisfies Fields;

export const newProject = {
  input: project,
  run: ({ input: { title, description } }) => ({
    title: title as string,
    meta: { status: "active" },
    body: (description as string | undefined) ?? "",
  }),
} satisfies Creation;

export const claim = (device: Context["device"]): Action => ({
  exclusive: true,
  run({ resource: { meta }, actor }) {
    const owner = `${actor}@${device.slug}`;
    const { assignee } = meta;
    const status = meta.status as string;
    if (CLOSED.includes(status)) throw new Error(`This task is ${status}`);
    // Two agents of the same kind on one device have the same name, so the name does not tell who it was.
    if (status === "doing" || (assignee && assignee !== owner)) {
      const who = typeof assignee === "string" ? assignee : "somebody";
      throw new Error(`Already claimed by ${who}. Unless that was you, choose another task`);
    }
    return { set: { status: "doing", assignee: owner }, message: `Claimed by ${owner}` };
  },
});

export const release: Action = {
  when: { status: ["doing"] },
  run: () => ({ set: { status: "open", assignee: null }, message: "Released" }),
};

const moveTo = (status: string): Action => ({
  when: { status: OPEN },
  run: () => ({ set: { status }, message: `Now ${status}` }),
});
export const finish = moveTo("done");
export const cancel = moveTo("canceled");

export const reopen: Action = {
  when: { status: CLOSED },
  run: () => ({ set: { status: "open", assignee: null }, message: "Now open" }),
};

/** An input that is `null` empties the field. */
export const edit = {
  input: changes,
  run: ({ input: { title, description, ...set } }) => ({
    set,
    ...(typeof title === "string" && { title }),
    ...(description !== undefined && { body: description ? `${description as string}\n` : "" }),
  }),
} satisfies Action;

export const note = {
  input: { text: { type: "text", label: "Note", required: true } },
  run({ input, actor }) {
    // One file per note, so that notes from several devices never conflict.
    const time = localIso();
    const name = `notes/${time.slice(0, 19).replaceAll(":", "")}-${crypto.randomUUID().slice(0, 4)}.md`;
    const text = `---\nauthor: ${JSON.stringify(actor)}\ntime: ${time}\n---\n${input.text as string}\n`;
    return { files: { [name]: text }, message: "Note added" };
  },
} as const satisfies Action;

export const editProject = {
  input: { ...project, title: { ...title, required: false } },
  run: edit.run,
} as const satisfies Action;

export const archiveProject: Action = {
  when: { status: ["active"] },
  run: () => ({ set: { status: "archived" }, message: "Now archived" }),
};

export const reopenProject: Action = {
  when: { status: ["archived"] },
  run: () => ({ set: { status: "active" }, message: "Now active" }),
};
