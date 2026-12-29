<!-- The agents that worked for a conversation. Each opens in place, and is only read then. -->
<script lang="ts">
  import type { Resource } from "@sowuu/sdk";
  import type { UiHost } from "@sowuu/sdk/ui";
  import { t } from "@sowuu/ui";
  import { SvelteSet } from "svelte/reactivity";
  import type { ListedAgent } from "./agents.ts";
  import AgentText from "./AgentText.svelte";

  const { agents, resource, host }: { agents: ListedAgent[]; resource: Resource; host: UiHost } =
    $props();
  const opened = new SvelteSet<string>();
</script>

<details class="all">
  <summary>
    {@render arrow()}
    {agents.length === 1
      ? t("1 agent worked on this")
      : t("{n} agents worked on this", { n: agents.length })}
  </summary>
  <ul>
    {#each agents as { file, title, detail } (file)}
      <li>
        <details
          ontoggle={({ currentTarget }) => {
            if (currentTarget.open) opened.add(file);
            else opened.delete(file);
          }}
        >
          <summary>{@render arrow()}<b>{title}</b><span>{detail}</span></summary>
          {#if opened.has(file)}
            <div><AgentText {file} {resource} {host} /></div>
          {/if}
        </details>
      </li>
    {/each}
  </ul>
</details>

{#snippet arrow()}
  <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true">
    <path d="M3.5 2 6.5 5l-3 3" fill="none" stroke="currentColor" stroke-width="1.3" />
  </svg>
{/snippet}

<style>
  .all {
    margin-bottom: 30px;
    border-radius: var(--radius-large);
    box-shadow: inset 0 0 0 1px var(--line);
  }
  summary {
    display: flex;
    min-width: 0;
    align-items: center;
    gap: 9px;
    height: 34px;
    padding: 0 14px;
    border-radius: 8px;
    list-style: none;
    white-space: nowrap;
    transition: background var(--quick);
  }
  .all > summary {
    height: 40px;
    border-radius: var(--radius-large);
    color: var(--muted);
  }
  summary:hover {
    background: var(--hover);
  }
  svg {
    flex: none;
    color: var(--faint);
    transition: transform var(--quick);
  }
  [open] > summary svg {
    transform: rotate(90deg);
  }
  ul {
    margin: 0;
    padding: 0 6px 6px;
    list-style: none;
  }
  li summary {
    padding: 0 8px;
  }
  b {
    overflow: hidden;
    font-weight: 400;
    text-overflow: ellipsis;
  }
  span {
    flex: none;
    margin-left: auto;
    color: var(--faint);
    font: 11px var(--mono);
  }
  div {
    margin: 8px 8px 0 12px;
    padding: 6px 0 2px 16px;
    border-left: 1px solid var(--line-strong);
  }
</style>
