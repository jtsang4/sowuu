<!-- What a source wrote for the person and nobody has seen elsewhere: a few whole titles, and the others when asked. -->
<script lang="ts">
  import { AUTHORED_FIRST } from "@sowuu/core/messages";
  import type { AuthoredChange } from "@sowuu/sdk";
  import { count, Glyph, Rows, shortDate, t } from "@sowuu/ui";
  import { writtenAt } from "./changes.svelte.ts";
  import { looked } from "./looked.svelte.ts";
  import { navigation } from "./navigation.svelte.ts";

  interface Props {
    items: AuthoredChange[];
    /** Unless the first line of the page says it already. */
    heading: string | null;
  }
  const { items, heading }: Props = $props();
  let all = $state(false);
  const shown = $derived(all ? items : items.slice(0, AUTHORED_FIRST));
</script>

<section class="mt-11" aria-label={t("Written for you")}>
  {#if heading !== null}<h2 class="wide mb-3.5 text-lead font-semibold">{heading}</h2>{/if}
  <Rows>
    {#each shown as item (item.uri)}
      <button
        type="button"
        onclick={() => navigation.open(item.uri)}
        class="flex w-full gap-3.5 px-4 py-3 text-left transition-colors duration-120 hover:bg-hover focus-visible:-outline-offset-2"
      >
        <span class="mt-0.5 text-muted"><Glyph kind={item.type} /></span>
        <span class="min-w-0 flex-1">
          <span class="block font-medium break-words" {@attach looked.title(item.revision)}>
            {item.title}
          </span>
          {#if item.begins}
            <span class="mt-0.5 block break-words text-muted">{item.begins}</span>
          {/if}
          <span class="mt-0.5 block text-small text-faint">
            {[t(item.sourceTitle), shortDate(writtenAt(item))].join(" · ")}
          </span>
        </span>
      </button>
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
