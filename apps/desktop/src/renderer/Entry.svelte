<script lang="ts">
  import type { ResourceSummary } from "@sowuu/sdk";
  import { Glyph, isStatus, shortDate, StatusMark } from "@sowuu/ui";
  import Highlight from "./Highlight.svelte";

  interface Props {
    item: ResourceSummary & { snippet?: string };
    words: string;
    selected: boolean;
    onclick: () => void;
  }
  const { item, words, selected, onclick }: Props = $props();

  const detail = $derived(
    [item.meta.assignee, item.meta.directory]
      .filter((value) => typeof value === "string")
      .map((value) => (value as string).split(/[\\/]/).at(-1))
      .join(" · "),
  );
</script>

<button
  id={item.uri}
  type="button"
  role="option"
  aria-selected={selected}
  tabindex="-1"
  {onclick}
  class={[
    "flex w-full gap-2.5 rounded-lg px-3 py-2 text-left",
    selected ? "bg-select" : "hover:bg-hover",
  ]}
>
  <span class="mt-[1.5px] text-faint">
    {#if isStatus(item.meta.status)}
      <StatusMark status={item.meta.status} />
    {:else}
      <Glyph kind={item.type} />
    {/if}
  </span>
  <span class="min-w-0 flex-1">
    <span class="line-clamp-2">{item.title}</span>
    {#if item.snippet && words}
      <span class="mt-0.5 line-clamp-2 text-small text-muted">
        <Highlight text={item.snippet} {words} />
      </span>
    {/if}
    <span class="mt-px flex items-baseline gap-2 text-small text-faint">
      <span class="data">{shortDate(item.updated)}</span>
      <span class="truncate">{detail}</span>
    </span>
  </span>
</button>

<style>
  button {
    /* Rows out of view cost nothing. */
    content-visibility: auto;
    contain-intrinsic-size: auto 53px;
  }
</style>
