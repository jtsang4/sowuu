import type { ResourceSummary } from "@sowuu/sdk";
import { defineScript } from "@sowuu/sdk/script";
import { OPEN } from "../../src/changes.ts";

const DATE = /^\d{4}-\d{2}-\d{2}/;

/** A day in the time zone of the user. */
function day(offset = 0): string {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

function endOf(due: string): number {
  const trimmed = due.trim();
  if (trimmed.length === 10) return Date.parse(`${trimmed}T23:59:59.999`);
  return Date.parse(trimmed.replace(" ", "T"));
}

function isOverdue(due: string, today: string): boolean {
  const trimmed = due.trim();
  if (trimmed.length === 10) return trimmed < today;
  const at = endOf(trimmed);
  return !Number.isNaN(at) && at <= Date.now();
}

export default defineScript({
  description: "Lists tasks that are due soon or overdue, the most urgent first.",
  input: {
    within: { type: "number", default: 7, description: "Days from today" },
    project: { type: "resource", of: "project", description: "Only those of this project" },
  },
  async run({ input: { within, project }, resources }) {
    const [today, last] = [day(), day(within)];
    const dueOf = ({ meta }: ResourceSummary) => (typeof meta.due === "string" ? meta.due : "");
    const tasks = (await resources.list("todo")).filter(
      (task) =>
        OPEN.includes(task.meta.status as string) &&
        dueOf(task) !== "" &&
        (project === undefined || task.meta.project === project),
    );
    const [dated, unclear] = [
      tasks.filter((t) => DATE.test(dueOf(t))),
      tasks.filter((t) => !DATE.test(dueOf(t))),
    ];
    const placeOf = (due: string): [number, number] => {
      const end = endOf(due);
      return isOverdue(due, today) ? [0, -end] : [1, end];
    };
    const soon = dated
      .filter((task) => dueOf(task).slice(0, 10) <= last)
      .sort((a, b) => {
        const [ap, at] = placeOf(dueOf(a));
        const [bp, bt] = placeOf(dueOf(b));
        return ap - bp || at - bt;
      });
    for (const task of soon) {
      const { status, assignee } = task.meta;
      const overdue = isOverdue(dueOf(task), today) ? "overdue" : "";
      const about = [status, assignee, overdue]
        .filter((v): v is string => typeof v === "string" && v !== "")
        .join(", ");
      console.log(`${dueOf(task)}  ${task.title}  (${about})\n    ${task.dir}`);
    }
    if (soon.length === 0) console.log(`Nothing is due until ${last}.`);
    for (const task of unclear) {
      console.error(`"${dueOf(task)}" is not a date: ${task.title}  ${task.dir}`);
    }
  },
});
