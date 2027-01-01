<!-- What a source collects. The same form in the settings and beside what it brought in. -->
<script lang="ts">
  import type { ListedSubscription } from "@sowuu/core/core";
  import type { Setting, Values } from "@sowuu/sdk";
  import { Dialog, FieldsForm, t } from "@sowuu/ui";
  import { untrack } from "svelte";
  import { call, live, Task } from "./core.svelte.ts";
  import { DeviceFields } from "./deviceFields.ts";
  import { nameOf } from "./troubles.ts";

  interface Props {
    item: ListedSubscription;
    params: Record<string, Setting>;
    onclose: () => void;
  }
  const { item, params, onclose }: Props = $props();
  const status = live("status");
  // The form keeps what it began with, also when the source changes meanwhile.
  const { form, initial } = untrack(() => {
    const collecting = item.collectors.filter(({ leaving }) => !leaving);
    const form = new DeviceFields(params, collecting, t);
    const own = Object.fromEntries(item.collectors.map(({ id, params }) => [id, params]));
    return { form, initial: form.initial(item.params, own) };
  });
  const edit = new Task(
    async (after: Values) => {
      await call("updateSubscription", { id: item.id, ...form.changes(initial, after) });
      onclose();
    },
    { inForm: true },
  );
</script>

<Dialog title={nameOf(item)} {onclose}>
  <p class="mb-4 text-muted">
    {status.data?.receiveOnly
      ? t("Changes stay here until you turn on sending. What it brought in stays.")
      : form.isMixed
        ? t(
            "What names a device applies only there, and the rest to all of them. What is already there stays as it is.",
          )
        : t("For all devices that collect it. What is already there stays as it is.")}
  </p>
  {#if form.outdated.length > 0}
    <p class="mb-4 text-small text-muted">
      {t("Update Sowuu on {names} to choose something of its own there.", {
        names: form.outdated.join(", "),
      })}
    </p>
  {/if}
  <FieldsForm
    fields={form.fields}
    {initial}
    submit={t("Save")}
    busy={edit.busy}
    error={edit.error}
    onsubmit={edit.run}
  />
</Dialog>
