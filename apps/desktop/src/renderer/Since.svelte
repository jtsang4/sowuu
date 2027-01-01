<!-- What has happened since the person looked last: what people and agents wrote, and how much the sources brought. -->
<script lang="ts">
  import { Button, count, Glyph, shortDate, t } from "@sowuu/ui";
  import { amountsOf, authorOf, changesSince, gistOf } from "./changes.svelte.ts";
  import type { ResourceChange } from "./changes.svelte.ts";
  import { kindNames } from "./kinds.svelte.ts";
  import { looked } from "./looked.svelte.ts";
  import { dayBefore, moment } from "./moments.ts";
  import { navigation } from "./navigation.svelte.ts";
  import { untrack } from "svelte";

  /** `above`: addresses of what the Overview shows already. */
  const { above }: { above: Set<string> } = $props();

  const PERIODS = [
    { name: "Today", days: 0 },
    { name: "Past 7 days", days: 7 },
    { name: "Past 30 days", days: 30 },
  ];
  /** Days, or null for the last look. Who was never here sees a week. */
  let days = $state<number | null>(null);
  /** Where an answer ended that did not have everything. */
  let next = $state<string | null>(null);
  const isLast = $derived(days === null && looked.last !== null);
  const startOf = (day: string) => new Date(`${day}T00:00`).getTime();
  const since = $derived(
    isLast ? looked.since : { mark: null, time: startOf(dayBefore(days ?? 7)) },
  );
  const from = $derived(next === null ? since : { ...since, mark: next });
  const answer = changesSince(() => from);
  $effect(() => {
    // Another period says nothing about what they saw of the newest.
    if (!answer.data || days !== null) return;
    // Somebody who brought in thousands of files has looked, even if they did not read on to the last one. The mark would
    // show them the rest on all of the next days, so the day counts instead.
    const mark = answer.data.more > 0 ? "" : answer.data.mark;
    untrack(() => looked.shows(mark));
  });

  const nameOf = kindNames();
  const kindOf = (type: string) => type.split("/")[0] as string;
  const changes = $derived((answer.data?.changes ?? []).filter(({ uri }) => !above.has(uri)));
  const groups = $derived(
    [...Map.groupBy(changes, ({ type }) => kindOf(type))]
      .map(([kind, all]) => {
        const items = all.toSorted((a, b) => b.time - a.time);
        const numbers = { new: 0, changed: 0, deleted: 0, back: 0 };
        for (const { change } of items) numbers[change]++;
        return { kind, items, amounts: amountsOf(numbers) };
      })
      .sort((a, b) => b.items[0]!.time - a.items[0]!.time),
  );
  /** Of a few kinds more fits on one screen. */
  const few = $derived(groups.length > 2 ? 3 : 5);
  let opened = $state<string | null>(null);
  const shownOf = (kind: string, items: ResourceChange[]) =>
    // One more line takes no more space than the words that say so.
    opened === kind || items.length <= few + 1 ? items : items.slice(0, few);
  const collected = $derived(answer.data?.collected ?? []);
  const browse = (type: string) =>
    navigation.go({ name: "browse", prefix: `personal/${type}`, uri: null });
</script>

{#if answer.data}
  <section class="mt-12" aria-labelledby="since">
    <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
      <h2 id="since" class="wide text-lead font-semibold">{t("What has happened")}</h2>
      <select
        class="period field max-w-full"
        aria-label={t("Time")}
        value={isLast ? "" : String(days ?? 7)}
        onchange={({ currentTarget: { value } }) => {
          days = value === "" ? null : Number(value);
          next = null;
        }}
      >
        {#if looked.last}
          <option value="">
            {t("Since you last looked, {time}", { time: moment(looked.last.time) })}
          </option>
        {/if}
        {#each PERIODS as { name, days: n } (n)}
          <option value={String(n)}>{t(name)}</option>
        {/each}
      </select>
    </div>
    {#if answer.data.recentOnly}
      <p class="mt-3 text-muted">{t("Only the latest items are available.")}</p>
    {:else if answer.data.notedFrom !== undefined}
      <p class="mt-3 text-muted">
        {t("Some changes may be missing before {time}.", { time: moment(answer.data.notedFrom) })}
      </p>
    {/if}
    {#each groups as { kind, items, amounts } (kind)}
      {const shown = $derived(shownOf(kind, items))}
      <h3 class="mt-4 flex h-7 items-center gap-2.5">
        <span class="text-muted"><Glyph {kind} /></span>
        <span class="font-medium">{nameOf(kind)}</span>
        <!-- A part says nothing about how many there are. -->
        {#if !answer.data.recentOnly && answer.data.more === 0 && next === null}
          <span class="text-muted">{amounts}</span>
        {/if}
      </h3>
      <ol class="-mr-3">
        {#each shown as change (change.uri)}
          {const gist = $derived(gistOf(change))}
          <li>
            <button
              type="button"
              disabled={change.change === "deleted"}
              onclick={() => navigation.open(change.uri)}
              class="flex h-8 w-full items-center gap-3 rounded-lg pr-3 pl-6.5 text-left transition-colors duration-120 enabled:hover:bg-hover"
            >
              <span class="max-w-[55%] shrink-0 truncate">{change.title}</span>
              <span class="min-w-0 flex-1 truncate text-muted">{gist}</span>
              <span class="max-w-[40%] shrink-0 truncate text-small text-faint">
                {[authorOf(change), shortDate(change.time)].filter(Boolean).join(" · ")}
              </span>
            </button>
          </li>
        {/each}
      </ol>
      {#if items.length > shown.length}
        <button
          type="button"
          class="h-8 pl-6.5 text-accent hover:underline"
          onclick={() => (opened = kind)}
        >
          {t("{n} more", { n: count(items.length - shown.length) })}
        </button>
      {/if}
    {:else}
      {#if !collected.length && !answer.data.more && !answer.data.recentOnly}
        <p class="mt-3 text-muted">
          {answer.data.changes.length ? t("Nothing else has changed.") : t("Nothing has changed.")}
        </p>
      {/if}
    {/each}
    {#if answer.data.more > 0}
      {const { mark, more } = $derived(answer.data)}
      <p class="mt-3 flex items-center gap-3 text-muted">
        {t("These are the first. {n} more came after them.", { n: count(more) })}
        <Button onclick={() => (next = mark)}>{t("Show the next ones")}</Button>
      </p>
    {/if}
    {#if collected.length > 0}
      <h3 class="mt-6 text-small text-faint">{t("Collected from your sources")}</h3>
      <ul class="-mr-3 mt-1">
        {#each
          collected as { type, origin, actor, titles, ...numbers } (JSON.stringify([
            origin.extension,
            origin.source,
            actor,
            type,
          ]))
        }
          <li>
            <button
              type="button"
              onclick={() => browse(type)}
              class="flex h-8 w-full items-center gap-2.5 rounded-lg pr-3 text-left transition-colors duration-120 hover:bg-hover"
            >
              <span class="text-muted"><Glyph kind={type} /></span>
              <span class="shrink-0 font-medium">{nameOf(kindOf(type))}</span>
              {#if actor}
                <span class="truncate">{authorOf({ by: [{ actor, device: null }] })}</span>
              {/if}
              <span class="shrink-0 text-muted">{amountsOf(numbers)}</span>
              <span class="min-w-0 flex-1 truncate text-right text-small text-faint">
                {titles.join(" · ")}
              </span>
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  </section>
{/if}

<style>
  .period {
    width: auto;
    height: 28px;
    padding-block: 0;
    color: var(--muted);
  }
</style>
