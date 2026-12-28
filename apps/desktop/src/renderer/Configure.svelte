<!-- What the user can enter for an extension: its settings, and credentials, which are never shown. -->
<script lang="ts">
  import type { ExtensionInfo } from "@sowuu/core/extensions/manager";
  import type { Values } from "@sowuu/sdk";
  import { Dialog, FieldsForm, Labeled, t } from "@sowuu/ui";
  import { changed } from "./configure.ts";
  import { call, live, Task } from "./core.svelte.ts";

  const { extension, onclose }: { extension: ExtensionInfo; onclose: () => void } = $props();
  const id = $derived(extension.id);
  const { fields, values } = $derived(extension.settings);
  const names = $derived(extension.permissions.secrets ?? []);
  const known = live("listSecrets", () => ({ extension: id }));
  const entered = $state<Record<string, string>>({});

  const save = new Task(
    async (after: Values) => {
      const change = changed(fields, values, after);
      if (Object.keys(change).length > 0) await call("configureExtension", { id, values: change });
      for (const [name, value] of Object.entries(entered)) {
        if (value) await call("setSecret", { extension: id, name, value });
      }
      onclose();
    },
    { inForm: true },
  );
</script>

<Dialog title={t("Settings for {name}", { name: t(extension.title) })} {onclose}>
  <FieldsForm
    {fields}
    initial={values}
    submit={t("Save")}
    busy={save.busy}
    error={save.error}
    onsubmit={save.run}
  >
    {#if names.length > 0}
      <fieldset>
        <legend class="font-semibold">{t("Credentials")}</legend>
        <p class="mt-0.5 text-small text-muted">
          {t("They stay on this device and are never synced.")}
        </p>
        <div class="mt-3 space-y-4">
          {#each names as name (name)}
            <Labeled label={name}>
              <input
                type="password"
                autocomplete="off"
                bind:value={entered[name]}
                placeholder={
                  known.data?.includes(name) ? t("Saved. Enter a new one to replace it.") : ""
                }
                class="field font-mono text-small"
              />
            </Labeled>
          {/each}
        </div>
      </fieldset>
    {/if}
  </FieldsForm>
</Dialog>
