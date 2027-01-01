<!-- Asks before a subscription is removed, and whether what it brought in goes too. -->
<script lang="ts">
  import { Button, Dialog, Problem, t } from "@sowuu/ui";
  import CollectedNote from "./CollectedNote.svelte";
  import { call, Task } from "./core.svelte.ts";
  import { deletedCount } from "./remove.ts";
  import { toast } from "./toasts.svelte.ts";

  const {
    id,
    name,
    kind = "content",
    onclose,
  }: {
    id: string;
    name: string;
    kind?: "content" | "agent" | "message";
    onclose: () => void;
  } = $props();
  let clear = $state(false);
  /** Fails when another subscription has the same source, because nobody knows what came from which. */
  const looking = $derived(
    kind === "message"
      ? Promise.resolve(null)
      : call("collected", { subscription: id }).catch(() => null),
  );
  const remove = new Task(
    async () => {
      const { cleared } = await call("unsubscribe", { id, clear, actor: "desktop" });
      onclose();
      if (cleared > 0) toast(deletedCount(cleared));
    },
    { inForm: true },
  );
  const consequence = $derived(
    kind === "message"
      ? t("Stops messages here. Computer reminders stay on.")
      : clear
        ? t("Nothing new arrives.")
        : kind === "agent"
          ? t("Won’t start your agent again. What it wrote stays.")
          : t("Stops checking for updates. What arrived stays."),
  );
</script>

<Dialog title={t("Remove {device}?", { device: name })} {onclose}>
  <p class="text-muted">{consequence}</p>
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
    <Button onclick={onclose}>{t("Cancel")}</Button>
    <Button kind="danger" disabled={remove.busy} onclick={remove.run}>
      {clear ? t("Remove and delete") : t("Remove")}
    </Button>
  </div>
</Dialog>
