<!-- Asks what agents should read first in a folder that has no first page yet, and writes that page. -->
<script lang="ts">
  import { Button, Dialog, Labeled, Problem, t } from "@sowuu/ui";
  import { chosen } from "./chosen.svelte.ts";
  import { call, live, Task } from "./core.svelte.ts";

  const { folder, onclose }: { folder: string; onclose: () => void } = $props();
  const status = live("status");
  const syncs = $derived(
    status.data &&
      !status.data.receiveOnly &&
      status.data.spaces.some(({ name }) => folder.startsWith(`${name}/`)),
  );
  let text = $state("");
  const create = new Task(
    async () => {
      await call("createIndex", { path: folder, text });
      // What was promised during setup is done.
      chosen.folder = false;
      onclose();
    },
    { inForm: true },
  );
</script>

<Dialog title={t("Save this folder")} {onclose}>
  <form
    class="space-y-4"
    onsubmit={(event) => {
      event.preventDefault();
      void create.run();
    }}
  >
    <p class="break-words text-muted">
      {t("Sowuu will save the files in {folder} and its subfolders together.", { folder })}
      {#if syncs}{t("The files will sync to your other devices.")}{/if}
    </p>
    <Labeled label={t("What should agents read first? (optional)")}>
      <input class="field" placeholder={t("Start with the house rules.")} bind:value={text} />
    </Labeled>
    <p class="text-small text-muted">
      {t("Saved as an introduction page in the folder. Your other files stay as they are.")}
    </p>
    <Problem text={create.error} />
    <div class="flex justify-end">
      <Button kind="primary" type="submit" disabled={create.busy}>{t("Save")}</Button>
    </div>
  </form>
</Dialog>
