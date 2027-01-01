<!-- Files went missing. Nothing is deleted or sent until the user has answered. -->
<script lang="ts">
  import type { Client } from "@sowuu/core/ipc";
  import { Button, ConfirmButton, t } from "@sowuu/ui";
  import { call, Task } from "./core.svelte.ts";

  interface Props {
    paused: NonNullable<Awaited<ReturnType<Client["status"]>>["paused"]>;
  }
  const { paused }: Props = $props();
  const missing = $derived(paused.reason === "root-missing");
  const allEmptied = $derived(!missing && paused.emptied === paused.count);
  const someEmptied = $derived(!missing && (paused.emptied ?? 0) > 0 && !allEmptied);
  const restore = new Task(() => call("restoreMissing"));
  const confirm = new Task(() => call("scan", { confirmDeletions: true }));
</script>

<section
  class="rounded-xl bg-warn-soft p-4 shadow-[inset_0_0_0_1px_var(--warn-line)]"
  aria-label={t("Deletions paused")}
>
  <h2 class="font-semibold text-warn">
    {missing
      ? t("The context directory is missing")
      : allEmptied
        ? t("Many pages became empty")
        : someEmptied
          ? t("Many resources disappeared or became empty")
          : t("Many resources disappeared")}
  </h2>
  <p class="mt-0.5 text-muted">
    {missing
      ? t("Nothing is treated as deleted. Reconnect the disk, or restore the files here.")
      : t("{n} at once, for example {sample}. Was that on purpose?", {
          n: paused.count,
          sample: paused.titles?.[0] || paused.sample[0] || "",
        })}
  </p>
  <div class="mt-3.5 flex flex-wrap gap-2">
    <Button kind="primary" disabled={restore.busy} onclick={restore.run}>
      {t("Put them back")}
    </Button>
    {#if !missing}
      <ConfirmButton
        kind="danger"
        label={allEmptied ? t("Keep them empty") : t("Delete them everywhere")}
        question={
          allEmptied
            ? t("Keep {n} pages empty on all devices?", { n: paused.count })
            : t("Delete {n} resources on all devices?", { n: paused.count })
        }
        consequence={
          allEmptied
            ? t("Each device keeps its earlier versions, but the files become empty.")
            : t("Each device keeps its earlier versions, but the files disappear.")
        }
        onconfirm={confirm.run}
      />
    {/if}
  </div>
</section>
