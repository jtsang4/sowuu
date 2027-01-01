<!-- What is open after its date. Much of it can be old, so it is short, without alarm, and never the headline. -->
<script lang="ts">
  import type { Client } from "@sowuu/core/ipc";
  import { count, Glyph, t } from "@sowuu/ui";
  import { kindNames } from "./kinds.svelte.ts";
  import { end } from "./moments.ts";
  import { navigation } from "./navigation.svelte.ts";

  const {
    count: total,
    items,
    places,
    besides = false,
  }: Awaited<ReturnType<Client["overview"]>>["overdue"] & { besides?: boolean } = $props();
  const FIRST = 4;
  const nameOf = kindNames();
  const shown = $derived(items.slice(0, FIRST));
  const rest = $derived(
    places
      .map(({ place, count: all }) => ({
        place,
        hidden: all - shown.filter((item) => item.place === place).length,
      }))
      .filter(({ hidden }) => hidden > 0),
  );
</script>

{#if total > 0}
  <section class="mt-11" aria-label={t("Overdue")}>
    <h2 class="wide text-lead font-semibold">
      {besides
        ? total === 1
          ? t("One other thing is overdue")
          : t("{n} other things are overdue", { n: count(total) })
        : total === 1
          ? t("One thing is overdue")
          : t("{n} things are overdue", { n: count(total) })}
    </h2>
    <ol class="mt-2">
      {#each shown as { uri, type, title, date } (uri)}
        <li>
          <button
            type="button"
            onclick={() => navigation.open(uri)}
            class="flex min-h-8 w-full items-center gap-3 rounded-lg pr-3 pl-1 py-1 text-left transition-colors duration-120 hover:bg-hover"
          >
            <span class="text-muted"><Glyph kind={type} /></span>
            <span class="min-w-0 flex-1 truncate">{title}</span>
            <span class="shrink-0 text-small text-faint">
              {t("Due {time}", { time: end(date) })}
            </span>
          </button>
        </li>
      {/each}
    </ol>
    {#if rest.length > 0}
      <p class="flex min-h-8 flex-wrap items-center gap-x-4 pl-8">
        {#each rest as { place, hidden } (place)}
          <button
            type="button"
            class="text-muted hover:underline"
            onclick={() => navigation.go({ name: "browse", prefix: place, uri: null })}
          >
            {[
              t("{n} more", { n: count(hidden) }),
              ...(rest.length > 1 ? [nameOf(place.split("/").slice(1).join("/"))] : []),
            ].join(" · ")}
          </button>
        {/each}
      </p>
    {/if}
  </section>
{/if}
