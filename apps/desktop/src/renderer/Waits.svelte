<!-- The things that wait, with one of them open. Each other one has a line that opens it. -->
<script lang="ts">
  import type { OverviewItem } from "@sowuu/core/core";
  import { Glyph, Rows, t } from "@sowuu/ui";
  import Card from "./Card.svelte";
  import { live } from "./core.svelte.ts";
  import Left from "./Left.svelte";
  import { looked } from "./looked.svelte.ts";
  import { forType } from "./possible.ts";
  import type { Turn } from "./turn.svelte.ts";
  import Until from "./Until.svelte";

  const { turn, moving }: { turn: Turn; moving: boolean } = $props();
  const { items, place } = $derived(turn);
  const types = live("types");
  const kindOf = ({ type }: OverviewItem) => forType(type, types.data, ({ id }) => id)?.title;
</script>

{@render lines(items.slice(0, Math.max(place, 0)))}
{#each items.slice(place, place + 1) as item (item.uri)}
  <Card {item} {moving} />
{/each}
{@render lines(items.slice(place + 1))}

{#snippet lines(some: OverviewItem[])}
  {#if some.length > 0}
    <Rows>
      {#each some as item (item.uri)}
        {const kind = $derived(kindOf(item))}
        <button
          type="button"
          aria-expanded="false"
          onclick={() => turn.choose(item)}
          class="flex min-h-11 w-full items-baseline gap-3 px-4 py-2.5 text-left transition-colors duration-120 hover:bg-hover focus-visible:-outline-offset-2"
        >
          <span class="self-center text-muted"><Glyph kind={item.type} /></span>
          {#if kind}<span class="sr-only">{t(kind)}</span>{/if}
          <span class="min-w-0 flex-1 wrap-anywhere">
            <span class="font-medium" {@attach looked.title(item.revision)}>{item.title}</span>
            {#if item.left?.isLate}<Left left={item.left} />{/if}
          </span>
          <span class="flex shrink-0 flex-col items-end text-small text-muted">
            {#if item.inProgress}
              {t("In progress")}
            {:else if item.left && !item.left.isLate}
              {item.left.by
                ? t("Waiting for {name}", { name: t(item.left.by) })
                : t("Waiting for an agent")}
            {:else if turn.isBack(item)}
              <span class="font-medium text-warn">{t("Needs you again")}</span>
            {/if}
            {#if item.date}<Until date={item.date} />{/if}
          </span>
        </button>
      {/each}
    </Rows>
  {/if}
{/snippet}
