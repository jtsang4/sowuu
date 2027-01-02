<!-- Asks before all that sources brought in at one place is deleted. -->
<script lang="ts">
  import { Button, Dialog, Problem, t } from "@sowuu/ui";
  import CollectedNote from "./CollectedNote.svelte";
  import { call, sayError, Task } from "./core.svelte.ts";
  import { deletedCount } from "./remove.ts";
  import { toast } from "./toasts.svelte.ts";

  const { prefix, name, onclose }: { prefix: string; name: string; onclose: () => void } = $props();
  const looking = $derived(call("collected", { prefix }));
  const clear = new Task(
    async () => {
      const { count: n } = await call("clear", { prefix, actor: "desktop" });
      onclose();
      toast(deletedCount(n));
    },
    { inForm: true },
  );
</script>

<Dialog title={t("Delete collected content in {name}?", { name })} {onclose}>
  {#await looking}
    <p class="text-muted">{t("Checking…")}</p>
  {:then found}
    <CollectedNote {found} />
  {:catch error}
    <Problem text={sayError((error as Error).message)} />
  {/await}
  <Problem text={clear.error} />
  <div class="mt-5 flex justify-end gap-2">
    <Button autofocus onclick={onclose}>{t("Cancel")}</Button>
    {#await looking}
      <Button kind="danger" disabled>{t("Delete")}</Button>
    {:then found}
      <Button kind="danger" disabled={clear.busy || found.count === 0} onclick={clear.run}>
        {t("Delete")}
      </Button>
    {:catch}
      <Button kind="danger" disabled>{t("Delete")}</Button>
    {/await}
  </div>
</Dialog>
