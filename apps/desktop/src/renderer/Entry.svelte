<script lang="ts">
  import type { ResourceSummary } from "@sowuu/sdk";
  import { Glyph, isStatus, shortDate, StatusMark, t } from "@sowuu/ui";
  import Highlight from "./Highlight.svelte";

  interface Props {
    item: ResourceSummary & { snippet?: string };
    /** What tells it apart from others with the same title. */
    detail: string;
    words: string;
    selected: boolean;
    onclick: () => void;
  }
  const { item, detail, words, selected, onclick }: Props = $props();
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
    selected
      ? "bg-select -outline-offset-2 outline-accent-fill group-focus-visible/list:outline-2"
      : "hover:bg-hover",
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
      {#if item.conflicted}
        <span class="font-medium whitespace-nowrap text-warn">{t("Two versions")}</span>
      {/if}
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
