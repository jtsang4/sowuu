<!-- What a source wrote for the person and nobody has seen elsewhere: short ones whole, longer ones open in place. -->
<script lang="ts">
  import { AUTHORED_FIRST } from "@sowuu/core/messages";
  import type { AuthoredChange } from "@sowuu/sdk";
  import { count, Glyph, Markdown, Rows, shortDate, t } from "@sowuu/ui";
  import { writtenAt } from "./changes.svelte.ts";
  import { call } from "./core.svelte.ts";
  import { looked } from "./looked.svelte.ts";
  import { navigation } from "./navigation.svelte.ts";
  import { markdownOf, type FullResource } from "./resource.ts";

  const { items, heading }: { items: AuthoredChange[]; heading: string | null } = $props();
  let all = $state(false);
  const shown = $derived(all ? items : items.slice(0, AUTHORED_FIRST));
  const reads: Record<string, Promise<FullResource | null>> = {};
  let open = $state.raw<Record<string, boolean>>({});
  const isShort = (text: string) =>
    text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").length <= 420 &&
    text.split(/\n+/).filter(Boolean).length <= 4;
  const baseId = $props.id();
</script>

<section class="mt-11" aria-label={t("Written for you")}>
  {#if heading !== null}<h2 class="wide mb-3.5 text-lead font-semibold">{heading}</h2>{/if}
  <Rows>
    {#each shown as item, index (item.uri)}
      {const titleId = $derived(`${baseId}-title-${index}`)}
      {const toggleId = $derived(`${baseId}-toggle-${index}`)}
      <article class="flex w-full gap-3.5 px-4 py-3 text-left" aria-labelledby={titleId}>
        <span class="mt-0.5 text-muted"><Glyph kind={item.type} /></span>
        <div class="min-w-0 flex-1">
          <button
            id={titleId}
            type="button"
            class="block max-w-full text-left font-medium break-words hover:underline"
            onclick={() => navigation.open(item.uri)}
            {@attach looked.title(item.revision)}
          >
            {item.title}
          </button>
          {#await (reads[item.revision] ??= call("read", { uri: item.uri }).catch(() => null))}
            {#if item.begins}<p class="mt-0.5 break-words text-muted">{item.begins}</p>{/if}
          {:then full}
            {const md = $derived(full ? markdownOf(full, true) : null)}
            {const short = $derived(!md?.text.trim() || isShort(md.text.trim()))}
            {const expanded = $derived(Boolean(open[item.uri]))}
            {#if md?.text.trim() && (short || expanded)}
              <div class="body mt-1 select-text"><Markdown {...md} complete /></div>
            {:else if item.begins}
              <p class="mt-0.5 break-words text-muted">{item.begins}</p>
            {/if}
            <p class="mt-1 flex flex-wrap items-center gap-x-3 text-small text-faint">
              <span>{[t(item.sourceTitle), shortDate(writtenAt(item))].join(" · ")}</span>
              {#if !short}
                <button
                  id={toggleId}
                  type="button"
                  aria-expanded={expanded}
                  aria-labelledby="{toggleId} {titleId}"
                  class="text-accent hover:underline"
                  onclick={() => (open = { ...open, [item.uri]: !expanded })}
                >
                  {expanded ? t("Show less") : t("Show more")}
                </button>
              {/if}
            </p>
          {/await}
        </div>
      </article>
    {/each}
  </Rows>
  {#if items.length > shown.length}
    <button
      type="button"
      class="mt-1.5 h-8 px-4 text-accent hover:underline"
      onclick={() => (all = true)}
    >
      {t("{n} more", { n: count(items.length - shown.length) })}
    </button>
  {/if}
</section>

<style>
  .body :global(.prose) {
    font-size: inherit;
    line-height: inherit;
  }
</style>
