<!-- How a folder that somebody already keeps gets into the context directory. -->
<script lang="ts">
  import { Button, Dialog, t } from "@sowuu/ui";
  import { live } from "./core.svelte.ts";

  const { onclose }: { onclose: () => void } = $props();
  const status = live("status");
  const place = $derived(
    status.data && `${status.data.root}/${status.data.spaces[0]?.name ?? "personal"}/note`,
  );
</script>

{#if place}
  <Dialog title={t("Bring in a folder")} {onclose}>
    <ol class="list-decimal space-y-3 pl-5">
      <li>
        {t("Move your folder here:")}
        <span class="data mt-1 block break-all text-muted select-text">{place}</span>
      </li>
      <li>
        {t("Give it a name of lowercase letters, digits and hyphens, such as my-archive.")}
      </li>
      <li>
        {t("It appears in the overview. Choose “Save this folder…” there.")}
      </li>
    </ol>
    <p class="mt-4 text-small text-muted">
      {t("The names and contents of the files in it stay as they are.")}
    </p>
    <div class="mt-4 flex justify-end">
      <Button kind="primary" onclick={() => void window.sowuu.openPlace(place)}>
        {t("Open this place")}
      </Button>
    </div>
  </Dialog>
{/if}
