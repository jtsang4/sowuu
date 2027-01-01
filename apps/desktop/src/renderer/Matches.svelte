<script lang="ts">
  import type { FileMatch } from "@sowuu/core/search";
  import { t } from "@sowuu/ui";
  import Highlight from "./Highlight.svelte";

  const {
    matches,
    words,
    compact = false,
  }: { matches: FileMatch[]; words: string; compact?: boolean } = $props();
</script>

{#each matches as match (match.file)}
  <span
    data-match={match.file}
    class={["text-small text-muted", compact ? "block truncate" : "mt-0.5 line-clamp-2"]}
  >
    {#if match.conflict}
      <span class="mr-1.5 font-medium text-warn">{t("Other version")}</span>
    {/if}
    <span class="data mr-1.5" title={match.file}>{match.file}</span>
    <Highlight text={match.snippet} {words} />
  </span>
{/each}
