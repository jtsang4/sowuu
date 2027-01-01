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
  /** One change after the other, because each builds on the state the one before left. */
  #work: Promise<unknown> = Promise.resolve();
  #waiting = 0;

  constructor(host: UiHost) {
    this.#host = host;
    $effect(() => {
      void this.#load();
      const stops = ["todo", "project"].map((type) => host.onChange(type, () => void this.#load()));
      return () => stops.forEach((stop) => stop());
    });
  }

  async #load(): Promise<void> {
    // Until all changes are made, the board shows where they lead.
    if (this.#waiting > 0) return;
    const [tasks, projects] = await Promise.all([
      this.#host.list("todo"),
      this.#host.list("project"),
    ]);
    if (this.#waiting > 0) return;
    this.list = tasks;
    this.projects = projects;
  }

  async #change(make: () => Promise<unknown>): Promise<boolean> {
    this.#waiting++;
    const work = this.#work.then(async () => {
      try {
        await make();
        return true;
      } catch (error) {
        this.#host.toast((error as Error).message, "error");
        return false;
      }
    });
    this.#work = work;
    const done = await work;
    this.#waiting--;
    await this.#load();
    return done;
  }

  add(title: string, project: string): Promise<boolean> {
    const input = { title, ...(project && { project }) };
    return this.#change(() => this.#host.act("todo", "create", input));
  }

  remove(uri: string): void {
    this.list = (this.list ?? []).filter((x) => x.uri !== uri);
    void this.#change(() => this.#host.remove(uri));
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
    const moved = { ...task, updated: Date.now(), meta: { ...task.meta, status } };
    this.list = (this.list ?? []).map((x) => (x === task ? moved : x));
    void this.#change(async () => {
      for (const action of actions) await this.#host.act(uri, action);
    });
  }
}
