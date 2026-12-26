<!-- What the agent did between two texts: one line, and every call when opened. -->
<script lang="ts">
  import { t } from "@sowuu/ui";
  import { countTools } from "./conversation.ts";
  import type { ToolCall } from "./conversation.ts";

  const { calls }: { calls: ToolCall[] } = $props();
  let open = $state(false);
</script>

<details bind:open>
  <summary>
    <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true">
      <path d="M3.5 2 6.5 5l-3 3" fill="none" stroke="currentColor" stroke-width="1.3" />
    </svg>
    {calls.length === 1 ? t("1 step") : t("{n} steps", { n: calls.length })}
    <span>
      {countTools(calls)
        .slice(0, 4)
        .map(([name, times]) => (times > 1 ? `${name} ×${times}` : name))
        .join("  ")}
    </span>
  </summary>
  {#if open}
    <ol>
      {#each calls as { name, input }, i (i)}
        <li><b>{name}</b> {input}</li>
      {/each}
    </ol>
  {/if}
</details>

<style>
  summary {
    display: inline-flex;
    max-width: 100%;
    align-items: center;
    gap: 7px;
    height: 26px;
    padding: 0 10px 0 8px;
    border-radius: 13px;
    box-shadow: inset 0 0 0 1px var(--line);
    color: var(--muted);
    font-size: 12px;
    list-style: none;
    white-space: nowrap;
    transition: background var(--quick);
  }
  summary:hover {
    background: var(--hover);
  }
  svg {
    flex: none;
    transition: transform var(--quick);
  }
  [open] svg {
    transform: rotate(90deg);
  }
  span {
    overflow: hidden;
    color: var(--faint);
    font: 11px var(--mono);
    text-overflow: ellipsis;
    white-space: pre;
  }
  ol {
    margin: 8px 0 0 12px;
    padding-left: 14px;
    border-left: 1px solid var(--line-strong);
    font: 11px / 18px var(--mono);
    user-select: text;
  }
  li {
    overflow: hidden;
    color: var(--muted);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  li:hover {
    overflow-wrap: anywhere;
    white-space: normal;
  }
  b {
    color: var(--ink);
    font-weight: 500;
  }
</style>
