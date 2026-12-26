<!-- What an extension needs to sign in somewhere. It can be replaced here but not shown. -->
<script lang="ts">
  import { Button, Labeled, t } from "@sowuu/ui";
  import { call, live, Task } from "./core.svelte.ts";

  interface Props {
    extension: string;
    names: string[];
    onclose: () => void;
  }
  const { extension, names, onclose }: Props = $props();
  const known = live("listSecrets", () => ({ extension }));
  const entered = $state<Record<string, string>>({});

  const save = new Task(async () => {
    for (const [name, value] of Object.entries(entered)) {
      if (value) await call("setSecret", { extension, name, value });
    }
    onclose();
  });
</script>

<form
  class="space-y-4"
  onsubmit={(event) => {
    event.preventDefault();
    void save.run();
  }}
>
  <p class="text-muted">{t("They stay on this device and are never synced.")}</p>
  {#each names as name (name)}
    <Labeled label={name}>
      <input
        type="password"
        autocomplete="off"
        bind:value={entered[name]}
        placeholder={known.data?.includes(name) ? t("Saved. Enter a new one to replace it.") : ""}
        class="field font-mono text-small"
      />
    </Labeled>
  {/each}
  <div class="flex justify-end gap-2">
    <Button onclick={onclose}>{t("Cancel")}</Button>
    <Button
      type="submit"
      kind="primary"
      disabled={save.busy || !Object.values(entered).some(Boolean)}
    >
      {t("Save")}
    </Button>
  </div>
</form>
