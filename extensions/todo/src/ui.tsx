import type { ResourceSummary, Values } from "@sowuu/sdk";
import { defineUi } from "@sowuu/sdk/ui";
import type { UiHost } from "@sowuu/sdk/ui";
import { useCallback, useEffect, useMemo, useState } from "react";

const ZH: Record<string, string> = {
  Open: "待办",
  "In progress": "进行中",
  Done: "已完成",
  "All projects": "全部项目",
  "Add a task": "添加任务",
  "Mark as done": "标记为完成",
  "Show {n} more": "再显示 {n} 个",
  "Drag tasks here": "把任务拖到这里",
};
const chinese = navigator.language.toLowerCase().startsWith("zh");
const t = (text: string, n?: number) =>
  ((chinese && ZH[text]) || text).replace("{n}", String(n ?? ""));

const COLUMNS = [
  { status: "open", title: "Open" },
  { status: "doing", title: "In progress" },
  { status: "done", title: "Done" },
] as const;
type Status = (typeof COLUMNS)[number]["status"];

const DONE_SHOWN = 15;

const text = (values: Values, key: string) =>
  typeof values[key] === "string" ? (values[key] as string) : "";

function useTasks(host: UiHost) {
  const [tasks, setTasks] = useState<ResourceSummary[] | null>(null);
  const [projects, setProjects] = useState<ResourceSummary[]>([]);
  const load = useCallback(async () => {
    const [todo, project] = await Promise.all([host.list("todo"), host.list("project")]);
    setTasks(todo);
    setProjects(project);
  }, [host]);
  useEffect(() => {
    void load();
    const stops = [host.onChange("todo", load), host.onChange("project", load)];
    return () => stops.forEach((stop) => stop());
  }, [host, load]);
  return { tasks, projects, load };
}

function Board({ host }: { host: UiHost }) {
  const { tasks, projects, load } = useTasks(host);
  const [project, setProject] = useState("");
  const [title, setTitle] = useState("");
  const [error, setError] = useState("");
  const [dragged, setDragged] = useState<string | null>(null);
  const [over, setOver] = useState<Status | null>(null);
  const [allDone, setAllDone] = useState(false);
  const names = useMemo(() => new Map(projects.map((p) => [p.uri, p.title])), [projects]);
  if (!tasks) return null;

  const act = async (target: string, action: string, input?: Values) => {
    setError("");
    try {
      await host.act(target, action, input);
      await load();
    } catch (reason) {
      setError((reason as Error).message);
    }
  };
  const move = (uri: string, status: Status) => {
    const task = tasks.find((x) => x.uri === uri);
    if (!task || text(task.meta, "status") === status) return;
    // Taking a task goes through "claim", which refuses when somebody else already has it.
    if (status === "doing") void act(uri, "claim");
    else void act(uri, status === "done" ? "done" : "reopen");
  };
  const shown = tasks.filter((x) => project === "" || text(x.meta, "project") === project);

  return (
    <div className="todo">
      <style>{CSS}</style>
      <div className="todo-bar">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const name = title.trim();
            if (!name) return;
            setTitle("");
            void act("todo", "create", { title: name, ...(project && { project }) });
          }}
        >
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t("Add a task")}
            aria-label={t("Add a task")}
          />
        </form>
        {projects.length > 0 && (
          <select
            value={project}
            aria-label={t("All projects")}
            onChange={(e) => setProject(e.target.value)}
          >
            <option value="">{t("All projects")}</option>
            {projects.map((p) => (
              <option key={p.uri} value={p.uri}>
                {p.title}
              </option>
            ))}
          </select>
        )}
      </div>
      {error && (
        <p className="todo-error" role="alert">
          {error}
        </p>
      )}
      <div className="todo-columns">
        {COLUMNS.map((column) => {
          const all = shown.filter((x) => (text(x.meta, "status") || "open") === column.status);
          const cut = column.status === "done" && !allDone ? DONE_SHOWN : all.length;
          return (
            <section
              key={column.status}
              aria-label={t(column.title)}
              data-over={over === column.status || undefined}
              onDragOver={(event) => {
                event.preventDefault();
                setOver(column.status);
              }}
              onDragLeave={() => setOver(null)}
              onDrop={() => {
                setOver(null);
                if (dragged) move(dragged, column.status);
              }}
            >
              <h2>
                {t(column.title)} <span>{all.length}</span>
              </h2>
              {all.slice(0, cut).map((task) => (
                <Card
                  key={task.uri}
                  task={task}
                  project={project ? "" : (names.get(text(task.meta, "project")) ?? "")}
                  onOpen={() => host.open(task.uri)}
                  onToggle={() => move(task.uri, column.status === "done" ? "open" : "done")}
                  onDrag={setDragged}
                />
              ))}
              {all.length === 0 && column.status !== "open" && (
                <p className="todo-empty">{t("Drag tasks here")}</p>
              )}
              {all.length > cut && (
                <button type="button" className="todo-more" onClick={() => setAllDone(true)}>
                  {t("Show {n} more", all.length - cut)}
                </button>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}

function Card(props: {
  task: ResourceSummary;
  project: string;
  onOpen: () => void;
  onToggle: () => void;
  onDrag: (uri: string | null) => void;
}) {
  const { task } = props;
  const due = text(task.meta, "due");
  const done = text(task.meta, "status") === "done";
  const late = !done && due !== "" && due < new Date().toLocaleDateString("sv");
  const assignee = done ? "" : text(task.meta, "assignee");
  return (
    <article
      draggable
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = "move";
        props.onDrag(task.uri);
      }}
      onDragEnd={() => props.onDrag(null)}
    >
      <input
        type="checkbox"
        checked={done}
        aria-label={`${t("Mark as done")}: ${task.title}`}
        onChange={props.onToggle}
      />
      <button type="button" onClick={props.onOpen}>
        <span className="todo-title">{task.title}</span>
        {(props.project || assignee || due) && (
          <span className="todo-details">
            {props.project && <span>{props.project}</span>}
            {assignee && <span>{assignee}</span>}
            {due && <span data-late={late || undefined}>{due}</span>}
          </span>
        )}
      </button>
    </article>
  );
}

const CSS = `
.todo { padding: 4px 24px 32px; min-width: 640px; }
.todo-bar { display: flex; gap: 8px; margin-bottom: 20px; }
.todo-bar form { flex: 1; max-width: 420px; }
.todo-bar input, .todo-bar select {
  width: 100%; height: 32px; padding: 0 10px; border: 1px solid var(--line); border-radius: 6px;
  background: var(--paper); color: var(--ink); outline: none; user-select: text;
}
.todo-bar select { width: auto; max-width: 220px; }
.todo-bar input:focus, .todo-bar select:focus { border-color: var(--accent); }
.todo-bar input::placeholder { color: var(--faint); }
.todo-error { margin: -8px 0 16px; color: var(--danger); user-select: text; }
.todo-columns { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; align-items: start; }
.todo-columns section { min-height: 180px; padding: 10px; border-radius: 10px; background: var(--side); }
.todo-columns section[data-over] { background: var(--select); }
.todo-columns h2 { padding: 0 4px 8px; font-weight: 600; }
.todo-columns h2 span { margin-left: 4px; color: var(--faint); font-weight: 400; font-variant-numeric: tabular-nums; }
.todo article {
  display: flex; gap: 8px; align-items: flex-start; margin-bottom: 6px; padding: 8px 10px;
  border: 1px solid var(--line); border-radius: 8px; background: var(--paper);
}
.todo article:hover { border-color: var(--faint); }
.todo article input { margin: 2px 0 0; accent-color: var(--accent); }
.todo article button { flex: 1; min-width: 0; text-align: left; }
.todo-title { display: block; line-height: 1.4; overflow-wrap: anywhere; }
.todo article:has(input:checked) .todo-title { color: var(--muted); }
.todo-details { display: flex; flex-wrap: wrap; gap: 0 10px; margin-top: 3px; color: var(--muted); font-size: 11.5px; }
.todo-details [data-late] { color: var(--danger); }
.todo-empty { padding: 8px 4px; color: var(--faint); }
.todo-more { padding: 4px; color: var(--muted); }
.todo-more:hover { color: var(--ink); }
`;

export default defineUi((ctx) => {
  ctx.page({ id: "board", title: "Tasks", component: Board });
});
