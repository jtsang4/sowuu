<!-- Lines of a text with what changed in them. What was removed is struck out. -->
<script lang="ts">
  import type { Line } from "./lines.ts";

  const { lines }: { lines: Line[] } = $props();
</script>

{#each lines as { text, mark }, i (i)}
  {#if mark === "new"}
    <ins class="block min-h-[1lh] bg-accent-fill/14 px-4 no-underline">{text}</ins>
  {:else if mark === "removed"}
    <del class="block min-h-[1lh] bg-danger/8 px-4 text-muted line-through decoration-danger/40">
      {text}
    </del>
  {:else}
    <span class={["block min-h-[1lh] px-4", mark === "gap" && "text-faint select-none"]}>
      {text}
    </span>
  {/if}
{/each}
