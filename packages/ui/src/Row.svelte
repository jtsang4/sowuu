<script lang="ts">
  import type { Snippet } from "svelte";
  import { provideSubject } from "./subject.ts";

  interface Props {
    title: string | Snippet;
    detail?: string | Snippet;
    error?: string | null;
    icon?: Snippet;
    /** What the user can do with it, at the end of the row. */
    children?: Snippet;
  }
  const { title, detail, error, icon, children }: Props = $props();
  const titleId = $props.id();
  provideSubject({
    id: titleId,
    text: () => (typeof title === "string" ? title : undefined),
  });
</script>

{#snippet text(value: string | Snippet)}
  {#if typeof value === "string"}{value}{:else}{@render value()}{/if}
{/snippet}

<div class="flex min-h-14 flex-wrap items-center gap-x-2 gap-y-2 px-4 py-2.5">
  <div class="flex min-w-[min(11rem,100%)] flex-1 items-center">
    {#if icon}<span class="mr-3.5 shrink-0 text-muted">{@render icon()}</span>{/if}
    <div class="mr-2 min-w-0 flex-1">
      <div id={titleId} class="font-medium break-words">{@render text(title)}</div>
      {#if detail}<div class="text-small text-muted break-words">{@render text(detail)}</div>{/if}
      {#if error}<div class="text-small text-warn break-words select-text">{error}</div>{/if}
    </div>
  </div>
  {#if children}
    <div class="ml-auto flex max-w-full flex-wrap items-center justify-end gap-2">
      {@render children()}
    </div>
  {/if}
</div>
