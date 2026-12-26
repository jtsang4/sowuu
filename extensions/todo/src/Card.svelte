<script lang="ts">
  import type { ResourceSummary } from "@sowuu/sdk";
  import { Menu, shortDate, StatusMark, t } from "@sowuu/ui";
  import type { MenuItem } from "@sowuu/ui";
  import { statusOf, text } from "./tasks.svelte.ts";

  interface Props {
    task: ResourceSummary;
    /** Name of its project, or empty when that is clear already. */
    project: string;
    dragging: boolean;
    ondrag: (uri: string | null) => void;
    ontoggle: () => void;
    /** Where else it can go, for those who don't drag. */
    moves: MenuItem[];
  }
  const { task, project, dragging, ondrag, ontoggle, moves }: Props = $props();
  const status = $derived(statusOf(task));
  const done = $derived(status === "done");
  const due = $derived(text(task.meta, "due"));
  const late = $derived(!done && due !== "" && due < new Date().toLocaleDateString("sv"));
  const assignee = $derived(done ? "" : text(task.meta, "assignee"));
  const dueText = $derived.by(() => {
    const time = Date.parse(`${due}T00:00`);
    return Number.isNaN(time) ? due : shortDate(time);
  });
</script>

<article
  draggable="true"
  class={{ done, dragging }}
  ondragstart={(event) => {
    if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
    ondrag(task.uri);
  }}
  ondragend={() => ondrag(null)}
>
  <button
    type="button"
    class="mark"
    role="checkbox"
    aria-checked={done}
    aria-label="{t('Mark as done')}: {task.title}"
    onclick={ontoggle}
  >
    <StatusMark {status} />
  </button>
  <a href={task.uri} draggable="false">
    <span class="title">{task.title}</span>
    {#if project || assignee || due}
      <span class="details">
        {#if project}<span>{project}</span>{/if}
        {#if assignee}<span class="data">{assignee}</span>{/if}
        {#if due}<time datetime={due} class={{ late }}>{dueText}</time>{/if}
      </span>
    {/if}
  </a>
  <div class="move">
    <Menu label="{t('Move')}: {task.title}" items={moves}>
      <svg viewBox="0 0 16 16" width="16" fill="currentColor">
        <circle cx="4" cy="8" r="1.1" />
        <circle cx="8" cy="8" r="1.1" />
        <circle cx="12" cy="8" r="1.1" />
      </svg>
    </Menu>
  </div>
</article>

<style>
  article {
    position: relative;
    display: flex;
    gap: 9px;
    margin-bottom: 6px;
    border-radius: 9px;
    background: var(--raised);
    box-shadow: var(--shadow-1);
    transition:
      box-shadow var(--quick),
      opacity var(--quick);
  }
  article:hover {
    box-shadow:
      0 0 0 1px var(--line-strong),
      0 2px 6px rgb(0 0 0 / 6%);
  }
  .move {
    position: absolute;
    top: 5px;
    right: 5px;
    border-radius: 7px;
    background: var(--raised);
    opacity: 0;
  }
  article:hover .move,
  .move:focus-within {
    opacity: 1;
  }
  .dragging {
    opacity: 0.4;
  }
  .mark {
    align-self: start;
    margin-right: -9px;
    padding: 10px 9px 8px 11px;
  }
  .mark:hover {
    opacity: 0.6;
  }
  a {
    flex: 1;
    min-width: 0;
    padding: 9px 12px 9px 0;
    cursor: default;
  }
  .title {
    display: block;
    overflow-wrap: anywhere;
  }
  .done .title {
    color: var(--muted);
  }
  .details {
    display: flex;
    flex-wrap: wrap;
    gap: 0 12px;
    margin-top: 2px;
    color: var(--muted);
    font-size: 12px;
    line-height: 17px;
  }
  .data {
    font-family: var(--mono);
    font-size: 11px;
  }
  .late {
    color: var(--danger);
  }
</style>
