import type { ResourceSummary, Values } from "@sowuu/sdk";
import type { UiHost } from "@sowuu/sdk/ui";

export type Status = "open" | "doing" | "done";

export const text = (values: Values, key: string): string =>
  typeof values[key] === "string" ? values[key] : "";

export const statusOf = (task: ResourceSummary): string => text(task.meta, "status") || "open";

/** All tasks and projects, kept up to date while the page is open. */
export class Tasks {
  list = $state.raw<ResourceSummary[] | null>(null);
  projects = $state.raw<ResourceSummary[]>([]);
  readonly #host: UiHost;

  constructor(host: UiHost) {
    this.#host = host;
    $effect(() => {
      void this.#load();
      const stops = ["todo", "project"].map((type) => host.onChange(type, () => void this.#load()));
      return () => stops.forEach((stop) => stop());
    });
  }

  async #load(): Promise<void> {
    const [tasks, projects] = await Promise.all([
      this.#host.list("todo"),
      this.#host.list("project"),
    ]);
    this.list = tasks;
    this.projects = projects;
  }

  async #act(target: string, action: string, input?: Values): Promise<boolean> {
    try {
      await this.#host.act(target, action, input);
      return true;
    } catch (error) {
      this.#host.toast((error as Error).message, "error");
      return false;
    } finally {
      await this.#load();
    }
  }

  add(title: string, project: string): Promise<boolean> {
    return this.#act("todo", "create", { title, ...(project && { project }) });
  }

  async #each(uri: string, actions: string[]): Promise<void> {
    for (const action of actions) if (!(await this.#act(uri, action))) return;
  }

  move(uri: string, status: Status): void {
    const task = this.list?.find((x) => x.uri === uri);
    if (!task || statusOf(task) === status) return;
    const closed = !["open", "doing"].includes(statusOf(task));
    // Taking a task goes through "claim", which refuses when somebody else already has it.
    const actions = {
      open: [closed ? "reopen" : "release"],
      doing: closed ? ["reopen", "claim"] : ["claim"],
      done: ["done"],
    }[status];
    // Shown at once. The next answer corrects it if the move is refused.
    const moved = { ...task, meta: { ...task.meta, status } };
    this.list = (this.list ?? []).map((x) => (x === task ? moved : x));
    void this.#each(uri, actions);
  }
}
