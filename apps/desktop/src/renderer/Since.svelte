<!-- What has happened since the person looked last: what people and agents wrote, and how much the sources brought. -->
<script lang="ts">
  import type { OverviewChange } from "@sowuu/core/core";
  import type { UnlistedChanges } from "@sowuu/sdk";
  import { count, Glyph, shortDate, t } from "@sowuu/ui";
  import {
    actorName,
    amountsOf,
    authorOf,
    devicesOf,
    gistOf,
    writtenAt,
  } from "./changes.svelte.ts";
  import { live } from "./core.svelte.ts";
  import { kindNames } from "./kinds.svelte.ts";
  import { looked } from "./looked.svelte.ts";
  import { moment, PERIODS } from "./moments.ts";
  import { navigation } from "./navigation.svelte.ts";
  import type { News } from "./news.svelte.ts";
  import type { Snippet } from "svelte";

  interface Props {
    news: News;
    /** The name of this device. */
    device: string;
    /** How much changed, unless the page says it already. */
    heading: string | null;
    /** What belongs to the changes and is shown in another way. */
    children: Snippet;
  }
  const { news, device, heading, children }: Props = $props();
  const { answer, changes, since } = $derived(news);

  const KINDS_OF_CHANGE = ["new", "changed", "deleted", "back"] as const;
  const sources = live("sources");
  const nameOf = kindNames();
  const kindOf = (type: string) => type.split("/")[0] as string;
  const sourceTitle = ({ extension, source }: { extension: string; source?: string }) => {
    if (!source) return "";
    const found = sources.data?.find((s) => s.extension === extension && s.id === source);
    return found ? t(found.title) : (actorName(source) ?? source);
  };
  const isLate = $derived(
    changes.some(
      ({ written, time }) => written !== undefined && written < since.time && time >= since.time,
    ),
  );
  const groups = $derived.by(() => {
    const items = Map.groupBy(changes, ({ type }) => kindOf(type));
    const rest = new Map((answer?.rest ?? []).map((r) => [r.place.split("/")[1]!, r]));
    // Of a kind without any, the answer was full before its turn.
    return [...new Set([...items.keys(), ...rest.keys()])].map((kind) => {
      const listed = items.get(kind) ?? [];
      const unlisted = rest.get(kind);
      const numbers = { new: 0, changed: 0, deleted: 0, back: 0 };
      for (const { change } of listed) numbers[change]++;
      for (const change of KINDS_OF_CHANGE) numbers[change] += unlisted?.[change] ?? 0;
      return {
        kind,
        items: listed,
        unlisted,
        amounts: amountsOf(numbers),
        onlyNew:
          numbers.new > 0 && numbers.changed === 0 && numbers.deleted === 0 && numbers.back === 0,
      };
    });
  });
  /** Of a few kinds more fits on one screen. */
  const few = $derived(groups.length > 2 ? 3 : 5);
  let opened = $state<string | null>(null);
  const shownOf = (kind: string, items: OverviewChange[]) =>
    // One more line takes no more space than the words that say so.
    opened === kind || items.length <= few + 1 ? items : items.slice(0, few);
  const sizeOf = (rest: UnlistedChanges | undefined) =>
    KINDS_OF_CHANGE.reduce((sum, change) => sum + (rest?.[change] ?? 0), 0);
  const collected = $derived(answer?.collected ?? []);
  const sharedKinds = $derived(
    new Set(
      [...Map.groupBy(collected, ({ type }) => kindOf(type))]
        .filter(
          ([, items]) =>
            new Set(items.map(({ origin }) => `${origin.extension}/${origin.source ?? ""}`)).size >
            1,
        )
        .map(([kind]) => kind),
    ),
  );
  const browse = (prefix: string) => navigation.go({ name: "browse", prefix, uri: null });
</script>

<section class={heading === null ? "mt-3" : "mt-12"} aria-label={t("Changes")}>
  <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
    {#if heading !== null}<h2 class="wide text-lead font-semibold">{heading}</h2>{/if}
    <select
      class="period field max-w-full"
      aria-label={t("Time")}
      value={news.isLast ? "" : String(news.before ?? 6)}
      onchange={({ currentTarget: { value } }) =>
        (news.before = value === "" ? null : Number(value))
      }
    >
      {#if looked.last}
        <option value="">
          {looked.last.hasTime === false
            ? t("Since your last visit")
            : t("Since your last visit · {time}", { time: moment(looked.last.time) })}
        </option>
      {/if}
      {#each PERIODS.slice(0, 3) as { name, before } (before)}
        <option value={String(before)}>{t(name)}</option>
      {/each}
    </select>
  </div>
  {@render children()}
  {#if answer}
    {#if answer.notedFrom !== undefined}
      <p class="mt-3 text-muted">
        {t("Some changes may be missing before {time}.", { time: moment(answer.notedFrom) })}
      </p>
    {/if}
    {#if isLate}
      <p class="mt-3 text-muted">
        {t("Some of this was written earlier and has only now arrived.")}
      </p>
    {/if}
    {#each groups as { kind, items, unlisted, amounts, onlyNew } (kind)}
      {const shown = $derived(shownOf(kind, items))}
      {const hidden = $derived(items.length - shown.length + sizeOf(unlisted))}
      <h3 class="mt-4 flex h-7 items-center gap-2.5">
        <span class="text-muted"><Glyph {kind} /></span>
        <span class="font-medium">{nameOf(kind)}</span>
        <span class="text-muted">{amounts}</span>
      </h3>
      <ol class="-mr-3">
        {#each shown as change (change.uri)}
          {const gist = $derived(gistOf(change, onlyNew))}
          {const isDeleted = $derived(change.change === "deleted")}
          <li>
            <button
              type="button"
              onclick={() =>
                isDeleted ? navigation.go({ name: "deleted" }) : navigation.open(change.uri)
              }
              class="flex h-8 w-full items-center gap-3 rounded-lg pr-3 pl-6.5 text-left transition-colors duration-120 hover:bg-hover"
            >
              {#if change.settled && !isDeleted && gist && (change.files?.length ?? 0) > 0}
                <span
                  class="min-w-0 flex-1 truncate text-muted"
                  {@attach looked.title(change.revision)}
                >
                  {gist}
                </span>
              {:else}
                <span class="max-w-[55%] shrink-0 truncate" {@attach looked.title(change.revision)}>
                  {change.title}
                </span>
                <span class={["min-w-0 flex-1 truncate", isDeleted ? "text-warn" : "text-muted"]}>
                  {gist}
                </span>
              {/if}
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
          onclick={() => {
            if (items.length > shown.length || !unlisted) opened = kind;
            else if (unlisted.deleted > 0 && unlisted.new + unlisted.changed + unlisted.back === 0)
              navigation.go({ name: "deleted" });
            else browse(unlisted.place);
          }}
        >
          {t("{n} more", { n: count(hidden) })}
        </button>
      {/if}
    {/each}
    {#if collected.length > 0}
      <h3 class="mt-6 text-small text-faint">{t("Collected automatically")}</h3>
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
            {const label = $derived(
              sharedKinds.has(kindOf(type))
                ? [nameOf(kindOf(type)), sourceTitle(origin)].filter(Boolean).join(" · ")
                : nameOf(kindOf(type)),
            )}
            <button
              type="button"
              onclick={() => browse(`personal/${type}`)}
              class="flex h-8 w-full items-center gap-2.5 rounded-lg pr-3 text-left transition-colors duration-120 hover:bg-hover"
            >
              <span class="text-muted"><Glyph kind={type} /></span>
              <span class="shrink-0 font-medium">{label}</span>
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
  {/if}
</section>

<style>
  .period {
    width: auto;
    height: 28px;
    padding-block: 0;
    color: var(--muted);
  }
</style>
