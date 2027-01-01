<!-- What a source collects and on which devices. The same form in the settings and beside what it brought in. -->
<script lang="ts">
  import type { ListedSubscription } from "@sowuu/core/core";
  import type { Setting, Values } from "@sowuu/sdk";
  import { Dialog, FieldsForm, t } from "@sowuu/ui";
  import { untrack } from "svelte";
  import { call, live, Task } from "./core.svelte.ts";
  import DeviceChoice from "./DeviceChoice.svelte";
  import { DeviceFields } from "./deviceFields.ts";
  import { nameOf } from "./troubles.ts";

  interface Props {
    item: ListedSubscription;
    params: Record<string, Setting>;
    onclose: () => void;
    /** With the devices that do it now. */
    onsaved?: (devices: string[]) => void;
  }
  const { item, params, onclose, onsaved }: Props = $props();
  const status = live("status");
  const hereZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  // The form keeps what it began with, also when the source changes meanwhile.
  const { form, initial } = untrack(() => {
    const collecting = item.collectors.filter(({ leaving }) => !leaving);
    const form = new DeviceFields(params, collecting, t);
    const own = Object.fromEntries(item.collectors.map(({ id, params }) => [id, params]));
    return { form, initial: form.initial(item.params, own) };
  });
  const devices = $derived(status.data?.devices ?? []);
  const before = untrack(() => item.collectors.flatMap((c) => (c.leaving ? [] : [c.id])));
  let chosen = $state.raw(before);
  /** Without those that this device does not know yet, because nobody could see or change them. */
  const known = $derived(chosen.filter((id) => devices.some((d) => d.id === id)));
  const asksWhere = $derived(devices.length > 1 || before.length === 0);
  const thing = $derived(
    item.extension === "personal-sources" && (item.source === "file" || item.source === "program")
      ? item.source === "file"
        ? t("file")
        : t("program")
      : "",
  );
  const namesOf = (ids: string[]) =>
    ids.map((id) => devices.find((d) => d.id === id)?.name ?? t("another device")).join(t(", "));
  const added = $derived(known.filter((id) => !before.includes(id)));
  const fields = $derived.by(() => {
    const runner =
      devices.length > 1 && form.fields.at ? devices.find((d) => known.includes(d.id)) : null;
    if (!runner?.name) return form.fields;
    const label =
      runner.zone && runner.zone !== hereZone
        ? t("Time on {device} ({zone})", { device: runner.name, zone: runner.zone })
        : t("Time on {device}", { device: runner.name });
    return { ...form.fields, at: { ...form.fields.at!, label } };
  });
  const edit = new Task(
    async (after: Values) => {
      const change = form.changes(initial, after);
      const where = chosen === before ? {} : { devices: known };
      await call("updateSubscription", { id: item.id, ...change, ...where });
      onclose();
      onsaved?.(known);
    },
    { inForm: true },
  );
</script>

<Dialog title={nameOf(item)} {onclose}>
  {#if Object.keys(form.fields).length > 0}
    <p class="mb-4 text-muted">
      {status.data?.receiveOnly
        ? t("Changes stay here until you turn on sending. What it brought in stays.")
        : form.isMixed
          ? t(
              "What names a device applies only there, and the rest to all of them. What is already there stays as it is.",
            )
          : t("For all devices that collect it. What is already there stays as it is.")}
    </p>
  {/if}
  {#if form.outdated.length > 0}
    <p class="mb-4 text-small text-muted">
      {t("Update Sowuu on {names} to choose something of its own there.", {
        names: form.outdated.join(", "),
      })}
    </p>
  {/if}
  <FieldsForm
    {fields}
    {initial}
    submit={t("Save")}
    busy={edit.busy || (asksWhere && known.length === 0)}
    error={edit.error}
    onsubmit={edit.run}
  >
    {#if asksWhere}
      <DeviceChoice
        question={item.notifies ? t("Which devices send it?") : t("Which devices collect it?")}
        hint={
          item.notifies
            ? t("Choose one that is always on. Nothing is sent while all of them sleep.")
            : thing && before.length > 0
              ? t("On {devices}. Only that computer has this {thing}.", {
                  devices: namesOf(before),
                  thing,
                })
              : item.devices === "all"
                ? t(
                    "Each device has its own. Devices that join later collect theirs too, until you leave them out here.",
                  )
                : t(
                    "Usually one, where you are logged in. The present one goes on until the new one has succeeded.",
                  )
        }
        {devices}
        bind:chosen
      />
      {#if thing && added.length > 0}
        <p class="text-small text-warn">
          {t("The {thing} has to be on {devices} too, or collection will fail there.", {
            thing,
            devices: namesOf(added),
          })}
        </p>
      {/if}
    {/if}
  </FieldsForm>
</Dialog>
