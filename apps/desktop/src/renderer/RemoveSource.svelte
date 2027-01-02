<!-- Asks before a subscription is removed, and whether what it brought in goes too. -->
<script lang="ts">
  import type { ListedSubscription } from "@sowuu/core/core";
  import { roleOf } from "@sowuu/core/messages";
  import { Button, Dialog, Problem, t } from "@sowuu/ui";
  import CollectedNote from "./CollectedNote.svelte";
  import { call, Task } from "./core.svelte.ts";
  import { deletedCount } from "./remove.ts";
  import { toast } from "./toasts.svelte.ts";
  import { nameOf } from "./troubles.ts";

  const { item, onclose }: { item: ListedSubscription; onclose: () => void } = $props();
  const { id } = $derived(item);
  let clear = $state(false);
  /** Fails when another subscription has the same source, because nobody knows what came from which. */
  const looking = $derived(call("collected", { subscription: id }).catch(() => null));
  const remove = new Task(
    async () => {
      const { cleared, leftBehind } = await call("unsubscribe", { id, clear, actor: "desktop" });
      onclose();
      if (leftBehind?.error) {
        toast(
          t(
            "Removed, but local data on this device could not be cleared ({reason}). Files may still be in {dir}.",
            { reason: leftBehind.error, dir: leftBehind.dir },
          ),
          { kind: "error" },
        );
      } else if (leftBehind) {
        toast(
          t("Removed. Its extension is not running here, so any local data stays in {dir}.", {
            dir: leftBehind.dir,
          }),
          { kind: "error" },
        );
      } else if (cleared > 0) {
        toast(deletedCount(cleared));
      }
    },
    { inForm: true },
  );
</script>

<Dialog title={t("Remove {device}?", { device: nameOf(item) })} {onclose}>
  <p class="text-muted">{clear ? t("Nothing new arrives.") : t(roleOf(item).stops)}</p>
  {#await looking then found}
    {#if found && found.count > 0}
      <label class="mt-4 flex items-start gap-3">
        <input type="checkbox" bind:checked={clear} class="mt-[3px] accent-accent-fill" />
        <span class="font-medium">{t("Also delete what it brought in")}</span>
      </label>
      {#if clear}
        <div class="mt-2 pl-6"><CollectedNote {found} /></div>
      {/if}
    {/if}
  {/await}
  <Problem text={remove.error} />
  <div class="mt-5 flex justify-end gap-2">
    <Button autofocus onclick={onclose}>{t("Cancel")}</Button>
    <Button kind="danger" disabled={remove.busy} onclick={remove.run}>
      {clear ? t("Remove and delete") : t("Remove")}
    </Button>
  </div>
</Dialog>
