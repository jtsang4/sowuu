<!-- What the resources of a list belong to, such as projects. Each opens the list of its own. -->
<script lang="ts">
  import { count, Glyph, shortDate, t } from "@sowuu/ui";

  interface Props {
    /** What the groups are, such as `project`. */
    field: string;
    label: string;
    values: { value: string; count: number; latest: number; latestDate?: string }[];
    onchoose: (value: string) => void;
  }
  const { field, label, values, onchoose }: Props = $props();

  /** The end of a path or a repository says the most. */
  function split(value: string): [start: string, end: string] {
    const at = value.replace(/[\\/]+$/, "").search(/[^\\/]+$/);
    return at > 1 ? [value.slice(0, at), value.slice(at)] : ["", value || t("Other")];
  }
  function onkeydown(event: KeyboardEvent & { currentTarget: HTMLElement }) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const { nextElementSibling: next, previousElementSibling: previous } = event.currentTarget;
    ((event.key === "ArrowDown" ? next : previous) as HTMLElement | null)?.focus();
  }
</script>

<div class="min-h-0 flex-1 overflow-y-auto px-2 pb-3" id="groups" role="group" aria-label={label}>
  {#each values as { value, count: n, latest, latestDate } (value)}
    {const [start, end] = $derived(split(value))}
    <button
      type="button"
      title={value || undefined}
      onclick={() => onchoose(value)}
      {onkeydown}
      class="flex w-full gap-2.5 rounded-lg px-3 py-2 text-left -outline-offset-2 hover:bg-hover"
    >
      <span class="mt-[1.5px] text-faint"><Glyph kind={field} /></span>
      <span class="min-w-0 flex-1">
        <span class="flex min-w-0">
          {#if start}<span class="truncate text-faint">{start}</span>{/if}
          <span class="max-w-full shrink-0 truncate">{end}</span>
        </span>
        <span class="data mt-px block text-small text-faint">
          {shortDate(latestDate ?? latest)}
        </span>
      </span>
      <span class="data mt-px text-small text-faint">{count(n)}</span>
    </button>
  {:else}
    <p class="px-3 py-8 text-center text-muted">{t("Nothing here")}</p>
  {/each}
</div>

<style>
  button {
    /* Rows out of view cost nothing. */
    content-visibility: auto;
    contain-intrinsic-size: auto 53px;
  }
</style>
