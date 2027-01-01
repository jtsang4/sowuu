<!-- What has happened since the person looked last: what people and agents wrote, and how much the sources brought. -->
<script lang="ts">
  import type { ResourceChange, UnlistedChanges } from "@sowuu/sdk";
  import { count, Glyph, shortDate, t } from "@sowuu/ui";
  import {
    amountsOf,
    authorOf,
    changesSince,
    devicesOf,
    gistOf,
    writtenAt,
  } from "./changes.svelte.ts";
  import { kindNames } from "./kinds.svelte.ts";
  import { looked } from "./looked.svelte.ts";
  import { dayBefore, moment, PERIODS } from "./moments.ts";
  import { navigation } from "./navigation.svelte.ts";
  import { untrack } from "svelte";

  interface Props {
    /** Addresses of what the Overview shows already. */
    above: Set<string>;
    /** The name of this device. */
    device: string;
  }
  const { above, device }: Props = $props();

  const KINDS_OF_CHANGE = ["new", "changed", "deleted", "back"] as const;
  /** Days, or null for the last look. Who was never here sees a week. */
  let days = $state<number | null>(null);
  const isLast = $derived(days === null && looked.last !== null);
  const startOf = (day: string) => new Date(`${day}T00:00`).getTime();
  const since = $derived(
    isLast ? looked.since : { mark: null, time: startOf(dayBefore(days ?? 6)) },
  );
  const answer = changesSince(() => since);
  $effect(() => {
    // Another period says nothing about what they saw of the newest.
    if (!answer.data || days !== null) return;
    const { mark } = answer.data;
    untrack(() => looked.shows(mark));
  });

  const nameOf = kindNames();
  const kindOf = (type: string) => type.split("/")[0] as string;
  /** In the order in which they were written, because that is the time beside them. */
  const changes = $derived(
    (answer.data?.changes ?? [])
      .filter(({ uri }) => !above.has(uri))
      .sort((a, b) => writtenAt(b) - writtenAt(a)),
  );
  const isLate = $derived(changes.some((change) => writtenAt(change) < since.time));
  const groups = $derived.by(() => {
    const items = Map.groupBy(changes, ({ type }) => kindOf(type));
    const rest = new Map((answer.data?.rest ?? []).map((r) => [r.place.split("/")[1]!, r]));
    // Of a kind without any, the answer was full before its turn.
    return [...new Set([...items.keys(), ...rest.keys()])].map((kind) => {
      const listed = items.get(kind) ?? [];
      const unlisted = rest.get(kind);
      const numbers = { new: 0, changed: 0, deleted: 0, back: 0 };
      for (const { change } of listed) numbers[change]++;
      for (const change of KINDS_OF_CHANGE) numbers[change] += unlisted?.[change] ?? 0;
      return { kind, items: listed, unlisted, amounts: amountsOf(numbers) };
    });
  });
  /** Of a few kinds more fits on one screen. */
  const few = $derived(groups.length > 2 ? 3 : 5);
  let opened = $state<string | null>(null);
  const shownOf = (kind: string, items: ResourceChange[]) =>
    // One more line takes no more space than the words that say so.
    opened === kind || items.length <= few + 1 ? items : items.slice(0, few);
  const sizeOf = (rest: UnlistedChanges | undefined) =>
    KINDS_OF_CHANGE.reduce((sum, change) => sum + (rest?.[change] ?? 0), 0);
  const collected = $derived(answer.data?.collected ?? []);
  const browse = (prefix: string) => navigation.go({ name: "browse", prefix, uri: null });
</script>

{#if answer.data}
  <section class="mt-12" aria-labelledby="since">
    <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
      <h2 id="since" class="wide text-lead font-semibold">{t("What has happened")}</h2>
      <select
        class="period field max-w-full"
        aria-label={t("Time")}
        value={isLast ? "" : String(days ?? 6)}
        onchange={({ currentTarget: { value } }) => (days = value === "" ? null : Number(value))}
      >
        {#if looked.last}
          <option value="">
            {t("Since your last visit · {time}", { time: moment(looked.last.time) })}
          </option>
        {/if}
        {#each PERIODS.slice(0, 3) as { name, before } (before)}
          <option value={String(before)}>{t(name)}</option>
        {/each}
      </select>
    </div>
    {#if answer.data.notedFrom !== undefined}
      <p class="mt-3 text-muted">
        {t("Some changes may be missing before {time}.", { time: moment(answer.data.notedFrom) })}
      </p>
    {/if}
    {#if isLate}
      <p class="mt-3 text-muted">
        {t("Some of this was written earlier and has only now arrived.")}
      </p>
    {/if}
    {#each groups as { kind, items, unlisted, amounts } (kind)}
      {const shown = $derived(shownOf(kind, items))}
      {const hidden = $derived(items.length - shown.length + sizeOf(unlisted))}
      <h3 class="mt-4 flex h-7 items-center gap-2.5">
        <span class="text-muted"><Glyph {kind} /></span>
        <span class="font-medium">{nameOf(kind)}</span>
        <span class="text-muted">{amounts}</span>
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
                {[authorOf(change), ...devicesOf(change, device), shortDate(writtenAt(change))]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </button>
          </li>
        {/each}
      </ol>
      {#if hidden > 0}
        <button
          type="button"
          class="h-8 pl-6.5 text-accent hover:underline"
          onclick={() =>
            items.length > shown.length || !unlisted ? (opened = kind) : browse(unlisted.place)
          }
        >
          {t("{n} more", { n: count(hidden) })}
        </button>
      {/if}
    {:else}
      {#if !collected.length}
        <p class="mt-3 text-muted">
          {answer.data.changes.length ? t("Nothing else has changed.") : t("Nothing has changed.")}
        </p>
      {/if}
    {/each}
    {#if collected.length > 0}
      <h3 class="mt-6 text-small text-faint">{t("Imported automatically")}</h3>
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
              onclick={() => browse(`personal/${type}`)}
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
