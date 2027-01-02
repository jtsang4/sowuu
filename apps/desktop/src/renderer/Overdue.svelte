<!-- What is open and due soon or past its date. Short, without alarm, and never the headline. -->
<script lang="ts">
  import type { Client } from "@sowuu/core/ipc";
  import { count, Glyph, t } from "@sowuu/ui";
  import { kindNames } from "./kinds.svelte.ts";
  import { looked } from "./looked.svelte.ts";
  import { end } from "./moments.ts";
  import { navigation } from "./navigation.svelte.ts";

  const {
    count: total,
    upcoming = 0,
    items,
    places,
    besides = false,
  }: Awaited<ReturnType<Client["overview"]>>["overdue"] & { besides?: boolean } = $props();
  const FIRST = 4;
  const nameOf = kindNames();
  const shown = $derived(items.slice(0, FIRST));
  const soonCount = $derived(upcoming);
  const lateCount = $derived(Math.max(0, total - upcoming));
  const label = $derived(
    lateCount > 0 && soonCount === 0
      ? t("Overdue")
      : soonCount > 0 && lateCount === 0
        ? t("Due soon")
        : t("Due soon and overdue"),
  );
  const heading = $derived.by(() => {
    if (soonCount === 0) {
      return besides
        ? total === 1
          ? t("One other thing is overdue")
          : t("{n} other things are overdue", { n: count(total) })
        : total === 1
          ? t("One thing is overdue")
          : t("{n} things are overdue", { n: count(total) });
    }
    if (lateCount === 0) {
      return besides
        ? total === 1
          ? t("One other thing is due soon")
          : t("{n} other things are due soon", { n: count(total) })
        : total === 1
          ? t("One thing is due soon")
          : t("{n} things are due soon", { n: count(total) });
    }
    return t("{soon} due soon, {late} overdue", { soon: count(soonCount), late: count(lateCount) });
  });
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
  <section class="mt-11" aria-label={label}>
    <h2 class="wide text-lead font-semibold">{heading}</h2>
    <ol class="mt-2">
      {#each shown as { uri, type, title, revision, date, isOverdue } (uri)}
        <li>
          <button
            type="button"
            onclick={() => navigation.open(uri)}
            class="flex min-h-8 w-full items-center gap-3 rounded-lg pr-3 pl-1 py-1 text-left transition-colors duration-120 hover:bg-hover"
          >
            <span class="text-muted"><Glyph kind={type} /></span>
            <span class="min-w-0 flex-1 truncate" {@attach looked.title(revision)}>{title}</span>
            <span class="shrink-0 text-small text-faint">
              {isOverdue
                ? t("Overdue since {time}", { time: end(date) })
                : t("Due {time}", { time: end(date) })}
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
