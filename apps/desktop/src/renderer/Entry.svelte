<script lang="ts">
  import type { FileMatch } from "@sowuu/core/search";
  import type { ResourceSummary, TypeDate } from "@sowuu/sdk";
  import { Glyph, isStatus, StatusMark, t } from "@sowuu/ui";
  import { Check } from "@lucide/svelte";
  import { shownDateOf } from "./dates.ts";
  import Highlight from "./Highlight.svelte";
  import Matches from "./Matches.svelte";

  interface Props {
    item: ResourceSummary & { matches?: FileMatch[]; snippet?: string };
    /** Declared date field of the item's type, if any. */
    typeDate?: TypeDate;
    /** Label of that date field for the hover tooltip. */
    dateLabel?: string;
    /** What tells it apart from others with the same title. */
    detail: string;
    words: string;
    /** Whether the page shows it. */
    selected: boolean;
    /** Whether it is one of those that are chosen together. Null while there are none. */
    checked: boolean | null;
    /** `mark` when the click was on the box. */
    onclick: (event: MouseEvent, mark: boolean) => void;
  }
  const { item, typeDate, dateLabel, detail, words, selected, checked, onclick }: Props = $props();
  const shown = $derived(shownDateOf(item, typeDate, dateLabel));
</script>

<button
  id={item.uri}
  type="button"
  role="option"
  aria-selected={checked ?? selected}
  tabindex="-1"
  onclick={(event) => onclick(event, (event.target as Element).closest("[data-check]") !== null)}
  class={[
    "group/entry flex w-full gap-2.5 rounded-lg px-3 py-2 text-left",
    checked && !selected && "bg-hover",
    selected
      ? "bg-select -outline-offset-2 outline-accent-fill group-focus-visible/list:outline-2"
      : "hover:bg-hover",
  ]}
>
  <span class="relative -m-1.5 h-fit p-1.5 text-faint" data-check>
    <span
      class={["mt-[1.5px] block", checked === null ? "group-hover/entry:invisible" : "invisible"]}
    >
      {#if isStatus(item.meta.status)}
        <StatusMark status={item.meta.status} />
      {:else}
        <Glyph kind={item.type} />
      {/if}
    </span>
    <span
      class={[
        "absolute inset-0 m-auto size-3.5 items-center justify-center rounded-[4px]",
        checked ? "bg-accent-fill text-on-accent" : "shadow-[inset_0_0_0_1.5px_var(--line-strong)]",
        checked === null ? "hidden group-hover/entry:flex" : "flex",
      ]}
    >
      {#if checked}<Check size={11} strokeWidth={3} />{/if}
    </span>
  </span>
  <span class="min-w-0 flex-1">
    <span class="line-clamp-2">{item.title}</span>
    {#if item.matches?.length && words}
      <Matches matches={item.matches} {words} />
    {:else if item.snippet && words}
      <span class="mt-0.5 line-clamp-2 text-small text-muted">
        <Highlight text={item.snippet} {words} />
      </span>
    {/if}
    <span class="mt-px flex items-baseline gap-2 text-small text-faint">
      <span
        class={["data whitespace-nowrap", shown.overdue && "font-medium text-danger"]}
        title={shown.title}
      >
        {shown.overdue ? `${shown.text} · ${t("Overdue")}` : shown.text}
      </span>
      {#if item.conflicted}
        <span class="font-medium whitespace-nowrap text-warn">{t("Two versions")}</span>
      {/if}
      {#if item.gone}
        <span class="font-medium whitespace-nowrap text-muted">{t("Gone at its source")}</span>
      {/if}
      <span class="truncate">{detail}</span>
    </span>
  </span>
</button>

<style>
  button {
    /* Rows out of view cost nothing. */
    content-visibility: auto;
    contain-intrinsic-size: auto 53px;
  }
</style>
