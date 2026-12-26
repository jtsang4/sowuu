<script lang="ts">
  import type { Snippet } from "svelte";

  interface Props {
    title: string | Snippet;
    detail?: string | Snippet;
    error?: string | null;
    icon?: Snippet;
    /** What the user can do with it, at the end of the row. */
    children?: Snippet;
  }
  const { title, detail, error, icon, children }: Props = $props();
</script>

{#snippet text(value: string | Snippet)}
  {#if typeof value === "string"}{value}{:else}{@render value()}{/if}
{/snippet}

<div class="flex min-h-14 items-center gap-2 px-4 py-2.5">
  {#if icon}<span class="mr-1.5 text-muted">{@render icon()}</span>{/if}
  <div class="mr-2 min-w-0 flex-1">
    <div class="truncate font-medium">{@render text(title)}</div>
    {#if detail}<div class="text-small text-muted">{@render text(detail)}</div>{/if}
    {#if error}<div class="text-small text-warn select-text">{error}</div>{/if}
  </div>
  {@render children?.()}
</div>
