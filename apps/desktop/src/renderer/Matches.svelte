<script lang="ts">
  import type { FileMatch } from "@sowuu/core/search";
  import { t } from "@sowuu/ui";
  import { fieldName } from "./dates.ts";
  import Highlight from "./Highlight.svelte";

  const {
    matches,
    words,
    more = 0,
    compact = false,
  }: { matches: FileMatch[]; words: string; more?: number; compact?: boolean } = $props();

  /** The page itself, also in the version of another device, needs no name of a file. */
  const isPage = (file: string) => /^(conflicts\/[^/]+\/)?index\.md$/.test(file);
</script>

{#each matches as match (match.path)}
  <span
    data-match={match.path}
    class={["text-small text-muted", compact ? "block truncate" : "mt-0.5 line-clamp-2"]}
  >
    {#if match.conflict}
      <span class="mr-1.5 font-medium text-warn">{t("Other version")}</span>
    {/if}
    {#if !isPage(match.path)}
      <span class="data mr-1.5" title={match.path}>
        <Highlight text={match.path} {words} />
      </span>
    {/if}
    {#each match.parts ?? [] as part, i (i)}
      {#if i > 0}{" · "}{/if}
      {#if part.field}{t("{field}: ", { field: fieldName(part.field) })}{/if}<Highlight
        text={part.text}
        {words}
      />
    {:else}
      <Highlight text={match.snippet} {words} />
    {/each}
  </span>
{/each}
{#if more > 0}
  <span data-more class="mt-0.5 block text-small text-faint">
    {more === 1 ? t("1 more in this folder") : t("{n} more in this folder", { n: more })}
  </span>
{/if}
