<!-- Who collects a source, and whether it works there. -->
<script lang="ts">
  import type { Client } from "@sowuu/core/ipc";
  import { ago, t } from "@sowuu/ui";
  import { textOf } from "./troubles.ts";

  interface Props {
    item: Awaited<ReturnType<Client["listSubscriptions"]>>[number];
    /** Whether there are other devices, so that names matter. */
    named: boolean;
  }
  const { item, named }: Props = $props();
  const { enabled, collectors, state } = $derived(item);
  const next = $derived(collectors.find((c) => !c.leaving)?.name ?? t("another device"));

  const progress = $derived(
    state.running
      ? t("Checking…")
      : state.lastRun
        ? t("Checked {time}", { time: ago(state.lastRun) })
        : t("Not checked yet"),
  );
  /** What was chosen for one device, such as a directory. */
  const chosenFor = ({ params }: (typeof collectors)[number]) =>
    Object.values(params).filter((value) => typeof value === "string" && value !== "");
  function stateOf({ here, stopped, leaving }: (typeof collectors)[number]): string {
    if (leaving) return t("Stops once {device} has succeeded", { device: next });
    // Only what stays has the colour of a warning, so that one lost connection alarms nobody.
    if (stopped) return textOf(stopped);
    // The error of a source that is still checked, but does not notice changes by itself.
    return here ? (state.error ?? progress) : "";
  }
</script>

{#if !enabled}
  {t("Paused")}
{:else}
  {#each collectors as collector (collector.id)}
    {const text = $derived(
      [...chosenFor(collector), stateOf(collector)].filter(Boolean).join(" · "),
    )}
    <span class="block">
      {#if named}
        {collector.name ?? t("another device")}{text && " · "}
      {/if}
      <span class={[collector.trouble && !collector.leaving && "text-warn", "select-text"]}>
        {text}
      </span>
    </span>
  {:else}
    <span class="text-warn">{textOf({ kind: "nobody" })}</span>
  {/each}
{/if}
