<script lang="ts">
  import type { ResourceSummary } from "@sowuu/sdk";
  import type { UiHost } from "@sowuu/sdk/ui";
  import { parseIsoDate, StatusMark, t } from "@sowuu/ui";
  import { untrack } from "svelte";
  import Card from "./Card.svelte";
  import { statusOf, Tasks, text } from "./tasks.svelte.ts";
  import type { Status } from "./tasks.svelte.ts";

  const { host }: { host: UiHost } = $props();
  const tasks = new Tasks(untrack(() => host));

  const COLUMNS: { status: Status; title: string }[] = [
    { status: "open", title: "Open" },
    { status: "doing", title: "In progress" },
    { status: "done", title: "Done" },
  ];
  const DONE_SHOWN = 15;

  let project = $state("");
  let title = $state("");
  let dragged = $state<string | null>(null);
  let over = $state<Status | null>(null);
  let allDone = $state(false);

  const names = $derived(new Map(tasks.projects.map((p) => [p.uri, p.title])));
  const shown = $derived(
    (tasks.list ?? []).filter((x) => project === "" || text(x.meta, "project") === project),
  );

  function orderColumn(list: ResourceSummary[], status: Status): ResourceSummary[] {
    const items = list.filter((x) => statusOf(x) === status);
    if (status === "done") {
      return items.toSorted((a, b) => b.updated - a.updated || a.uri.localeCompare(b.uri));
    }
    return items.toSorted((a, b) => {
      const left = parseIsoDate(text(a.meta, "due"))?.sortMs ?? null;
      const right = parseIsoDate(text(b.meta, "due"))?.sortMs ?? null;
      if (left !== null && right !== null && left !== right) return left - right;
      if (left !== null || right !== null) return left !== null ? -1 : 1;
      return b.updated - a.updated || a.uri.localeCompare(b.uri);
    });
  }

  async function add(event: SubmitEvent) {
    event.preventDefault();
    const name = title.trim();
    if (!name) return;
    title = "";
    if (!(await tasks.add(name, project)) && title === "") title = name;
  }
</script>

{#if tasks.list}
  {#if tasks.projects.length > 0}
    <div class="filter" role="radiogroup" aria-label={t("Project")}>
      {#each [{ uri: "", title: t("All") }, ...tasks.projects] as item (item.uri)}
        <button
          type="button"
          role="radio"
          aria-checked={project === item.uri}
          onclick={() => (project = item.uri)}
        >
          {item.title}
        </button>
      {/each}
    </div>
  {/if}
  <div class="columns">
    {#each COLUMNS as column (column.status)}
      {const all = $derived(orderColumn(shown, column.status))}
      {const cut = $derived(column.status === "done" && !allDone ? DONE_SHOWN : all.length)}
      <section
        aria-label={t(column.title)}
        class={{ over: over === column.status }}
        ondragover={(event) => {
          event.preventDefault();
          over = column.status;
        }}
        ondragleave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) over = null;
        }}
        ondrop={() => {
          over = null;
          if (dragged) tasks.move(dragged, column.status);
        }}
      >
        <h2>
          <StatusMark status={column.status} size={14} />
          {t(column.title)}
          <span>{all.length}</span>
        </h2>
        {#if column.status === "open"}
          <form onsubmit={add}>
            <input bind:value={title} placeholder={t("Add a task")} aria-label={t("Add a task")} />
          </form>
        {/if}
        {#each all.slice(0, cut) as task (task.uri)}
          <Card
            {task}
            project={project ? "" : (names.get(text(task.meta, "project")) ?? "")}
            dragging={dragged === task.uri}
            ondrag={(uri) => (dragged = uri)}
            menu={[
              ...COLUMNS.filter(({ status }) => status !== column.status).map((to) => ({
                label: t("Move to {column}", { column: t(to.title) }),
                run: () => tasks.move(task.uri, to.status),
              })),
              { label: t("Delete"), danger: true, run: () => tasks.remove(task.uri) },
            ]}
            ontoggle={() => tasks.move(task.uri, column.status === "done" ? "open" : "done")}
          />
        {/each}
        {#if all.length === 0 && column.status !== "open"}
          <p>{t("Drag tasks here")}</p>
        {/if}
        {#if all.length > cut}
          <button type="button" class="more" onclick={() => (allDone = true)}>
            {t("Show {n} more", { n: all.length - cut })}
          </button>
        {/if}
      </section>
    {/each}
  </div>
{/if}

<style>
  .filter {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    margin: 0 0 18px -9px;
  }
  .filter button {
    height: 26px;
    padding: 0 9px;
    border-radius: var(--radius);
    color: var(--muted);
    transition: background var(--quick);
  }
  .filter button:hover {
    background: var(--hover);
  }
  .filter button[aria-checked="true"] {
    background: var(--select);
    color: var(--ink);
    font-weight: 500;
  }
  .columns {
    display: grid;
    flex: 1;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 14px;
  }
  @container (width < 33rem) {
    .columns {
      grid-template-columns: 1fr;
    }
  }
  section {
    padding: 12px 8px 8px;
    border-radius: var(--radius-large);
    background: var(--sunken);
    box-shadow: inset 0 0 0 1px var(--line);
    transition: background var(--quick);
  }
  section.over {
    background: var(--select);
  }
  h2 {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 6px 10px;
    font-weight: 600;
  }
  h2 span {
    margin-left: auto;
    color: var(--faint);
    font: 400 11px var(--mono);
    font-variant-numeric: tabular-nums;
  }
  input {
    width: 100%;
    height: 34px;
    margin-bottom: 6px;
    padding: 0 12px;
    border-radius: 9px;
    box-shadow: inset 0 0 0 1px var(--line-strong);
    outline: none;
    user-select: text;
    transition: background var(--quick);
  }
  input::placeholder {
    color: var(--faint);
  }
  input:focus {
    background: var(--raised);
    box-shadow:
      inset 0 0 0 1.5px var(--accent-fill),
      0 0 0 3px var(--select);
  }
  p {
    padding: 4px 6px;
    color: var(--faint);
  }
  .more {
    padding: 4px 6px;
    color: var(--muted);
  }
  .more:hover {
    color: var(--ink);
  }
</style>
