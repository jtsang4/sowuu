<!-- With what a source could go on. It is read here and approved with one click, and not typed into the settings. -->
<script lang="ts">
  import type { ListedSubscription } from "@sowuu/core/core";
  import { Button, Dialog, Problem, t } from "@sowuu/ui";
  import { untrack } from "svelte";
  import { call, live, Task } from "./core.svelte.ts";
  import SideBySide from "./SideBySide.svelte";
  import { nameOf, offerOf } from "./troubles.ts";

  const { item, onclose }: { item: ListedSubscription; onclose: () => void } = $props();
  const sources = live("sources");
  const params = $derived(
    sources.data?.find((s) => s.extension === item.extension && s.id === item.source)?.params ?? {},
  );
  // Only what is shown here is approved, also when the source offers something else meanwhile.
  const { message = "", offer = {} } = untrack(() => offerOf(item)) ?? {};
  const textOf = (value: unknown) =>
    Array.isArray(value) ? value.join(", ") : String(value ?? "");
  const approve = new Task(
    async () => {
      await call("updateSubscription", { id: item.id, params: offer });
      onclose();
    },
    { inForm: true },
  );
</script>

<Dialog wide title={nameOf(item)} {onclose}>
  <p class="text-muted">{t(message)}</p>
  {#each Object.entries(offer) as [name, value] (name)}
    <h3 class="mt-4 font-semibold">{t(params[name]?.label ?? name)}</h3>
    {const current = $derived(item.params[name])}
    {const before = $derived(
      params[name]?.type !== "list" && Array.isArray(current) ? "" : textOf(current),
    )}
    {#if before}
      <SideBySide
        sides={[
          { title: t("Until now"), text: before },
          { title: t("From now on"), text: textOf(value) },
        ]}
      />
    {:else}
      <p
        class="mt-2 max-h-72 overflow-auto rounded-lg bg-paper px-3 py-2 whitespace-pre-wrap shadow-[inset_0_0_0_1px_var(--line)] select-text"
      >
        {textOf(value)}
      </p>
    {/if}
  {/each}
  <Problem text={approve.error} />
  <div class="mt-5 flex justify-end gap-2">
    <Button onclick={onclose}>{t("Cancel")}</Button>
    <Button kind="primary" disabled={approve.busy} onclick={() => approve.run()}>
      {t("Approve")}
    </Button>
  </div>
</Dialog>
