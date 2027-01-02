<script lang="ts">
  import type { FileMatch } from "@sowuu/core/search";
  import { t } from "@sowuu/ui";
  import { fieldName } from "./dates.ts";
  import Highlight from "./Highlight.svelte";
  import { near } from "./kinds.svelte.ts";
  import { baseName } from "./resource.ts";

  const {
    matches,
    words,
    more = 0,
    compact = false,
  }: { matches: FileMatch[]; words: string; more?: number; compact?: boolean } = $props();

  /** The page itself, also in the version of another device, needs no name of a file. */
  const isPage = (file: string) => /^(conflicts\/[^/]+\/)?index\.md$/.test(file);
  /** A long path leaves room for the words, and its directories go before its name does. */
  const short = (file: string) => (file.length > 48 ? `…/${baseName(file)}` : file);
</script>

{#each matches as match (match.path)}
  <span
    data-match={match.path}
    class={["text-small text-muted", compact ? "block truncate" : "mt-0.5 line-clamp-2"]}
  >
    {#if match.conflict}
      <span class="mr-1.5 font-medium text-warn">{t("Other version")}</span>
    {/if}
    {#if match.similar}
      <span class="mr-1.5 text-faint">{t("Similar")}</span>
    {/if}
    {#if match.method === "recognised"}
      <span
        class="mr-1.5 font-medium text-warn"
        title={t("Recognised from a picture. Check amounts and dates in the original.")}
      >
        {t("OCR")}
      </span>
    {/if}
    {#if !isPage(match.path)}
      <span class="data mr-1.5 inline-block max-w-[60%] truncate align-bottom" title={match.path}>
        <Highlight text={short(match.path)} {words} />
      </span>
    {/if}
    {#each match.parts ?? [] as part, i (i)}
      {#if i > 0}{" · "}{/if}
      {#if part.field}{t("{field}: ", { field: fieldName(part.field) })}{/if}<Highlight
        text={near(part.text, words)}
        {words}
      />
    {:else}
      <Highlight text={near(match.snippet, words)} {words} />
    {/each}
  </span>
{/each}
{#if more > 0}
  <span data-more class="mt-0.5 block text-small text-faint">
    {more === 1 ? t("1 more in this folder") : t("{n} more in this folder", { n: more })}
  </span>
{/if}
