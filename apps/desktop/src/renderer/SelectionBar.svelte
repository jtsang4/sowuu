<!-- How many there are, or what can be done with those that are chosen. -->
<script lang="ts">
  import { X } from "@lucide/svelte";
  import { Button, count, IconButton, t } from "@sowuu/ui";
  import type { Snippet } from "svelte";
  import { Task } from "./core.svelte.ts";
  import type { Selection } from "./selection.svelte.ts";

  interface Props {
    /** All that match, also those that the list has not loaded. */
    total: number;
    selection: Selection;
    addresses: () => Promise<string[]>;
    /** Actions for the chosen ones. */
    children: Snippet;
  }
  const { total, selection, addresses, children }: Props = $props();
  const { work } = $derived(selection);
  const all = new Task(async () => selection.set(await addresses()));
</script>

<div class="flex h-7 items-center gap-1 text-small text-muted">
  <span class="mr-auto truncate" role="status">
    {work
      ? `${work.name} ${t("{n} left", { n: count(Math.max(0, selection.size - (work.total - total))) })}`
      : selection.size > 0
        ? t("{n} selected", { n: count(selection.size) })
        : t("{n} in total", { n: count(total) })}
  </span>
  {#if !work && total > selection.size}
    <Button kind="ghost" class="px-2! text-small" disabled={all.busy} onclick={all.run}>
      {selection.size > 0 ? t("All {n}", { n: count(total) }) : t("Select all")}
    </Button>
  {/if}
  {#if !work && selection.size > 0}
    {@render children()}
    <IconButton label={t("Clear selection")} onclick={() => selection.clear()}>
      <X size={14} strokeWidth={1.6} />
    </IconButton>
  {/if}
</div>
