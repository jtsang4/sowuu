<script lang="ts">
  import { split } from "./kinds.svelte.ts";

  const { text, words }: { text: string; words: string } = $props();
</script>

{#each split(text, words) as part, i (i)}
  {#if part.found}
    <mark class="rounded-[3px] bg-accent-fill/22 text-ink">{part.text}</mark>
  {:else}
    {part.text}
  {/if}
{/each}
