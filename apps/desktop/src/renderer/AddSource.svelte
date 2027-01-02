<!-- Adds a source, or a way to send messages. That one first shows with a number that the person gets them. -->
<script lang="ts">
  import type { KnownDevice, ListedSubscription } from "@sowuu/core/core";
  import type { Client } from "@sowuu/core/ipc";
  import type { Values } from "@sowuu/sdk";
  import { Button, Dialog, FieldsForm, Labeled, Problem, t } from "@sowuu/ui";
  import { untrack } from "svelte";
  import { call, Task } from "./core.svelte.ts";
  import DeviceChoice from "./DeviceChoice.svelte";
  import { DeviceFields } from "./deviceFields.ts";
  import { SHOWS } from "./troubles.ts";

  interface Props {
    source: Awaited<ReturnType<Client["sources"]>>[number];
    devices: KnownDevice[];
    /** The one that sends messages so far. It does until the new number is entered. */
    replace?: ListedSubscription;
    /** Devices proposed by default. */
    proposed?: string[];
    onclose: () => void;
    /** With the devices that were chosen. */
    onadded?: (devices: string[]) => void;
  }
  const { source, devices, replace, proposed, onclose, onadded }: Props = $props();
  const asksWhere = $derived(devices.length > 1 && !source.perDevice && !replace);
  let chosen = $state.raw(
    untrack(() =>
      proposed?.length ? proposed : devices.flatMap(({ id, here }) => (here ? [id] : [])),
    ),
  );
  let shows = $state(untrack(() => String(replace?.params.shows ?? "title")));
  let code = $state("");
  /** Who can read the messages, as soon as the first one was sent. */
  let readers = $state<string | null>(null);

  const params = $derived(
    Object.fromEntries(
      Object.entries(source.params ?? {}).flatMap(([name, field]) =>
        source.notifies && name === "shows"
          ? []
          : // What it has now can itself open the messages to others, so it is not shown.
            replace
            ? [
                [
                  name,
                  { type: field.type, label: field.label, description: "Empty stays as it is" },
                ],
              ]
            : [[name, field]],
      ),
    ),
  );
  const form = $derived(
    new DeviceFields(
      params,
      devices.filter(({ id }) => source.perDevice || chosen.includes(id)),
      t,
    ),
  );

  const add = new Task(
    async (values: Values) => {
      const { extension, id } = source;
      const change = form.changes({}, values);
      const where = asksWhere ? { devices: chosen } : {};
      if (source.notifies) {
        const all = { ...change.params, shows };
        const request = { extension, source: id, params: all, ...where, replace: replace?.id };
        ({ readers } = await call("tryNotifier", request));
        return;
      }
      await call("subscribe", { extension, source: id, ...change, ...where });
      onclose();
      onadded?.(chosen);
    },
    { inForm: true },
  );
  const confirm = new Task(
    async () => {
      await call("confirmNotifier", { number: code });
      onclose();
    },
    { inForm: true },
  );
</script>

<Dialog title={t(source.title)} {onclose}>
  {#if readers === null}
    {#if source.description}<p class="mb-4 text-muted">{t(source.description)}</p>{/if}
    {#if form.outdated.length > 0}
      <p class="mb-4 text-small text-muted">
        {t("Update Sowuu on {names} to choose something of its own there.", {
          names: form.outdated.join(", "),
        })}
      </p>
    {/if}
    <FieldsForm
      fields={form.fields}
      submit={source.notifies ? t("Send test message") : t("Add")}
      busy={add.busy || chosen.length === 0}
      error={add.error}
      onsubmit={add.run}
    >
      {#if source.notifies}
        <Labeled
          label={t("What a message shows")}
          hint={t(
            "Messages come 10 minutes after the reminder on your computer, if you still haven’t seen it, and only between 07:00 and 22:00.",
          )}
        >
          <select class="field" bind:value={shows}>
            {#each Object.entries(SHOWS) as [value, label] (value)}
              <option {value}>{t(label)}</option>
            {/each}
          </select>
        </Labeled>
      {/if}
      {#if asksWhere}
        <DeviceChoice
          question={source.notifies ? t("Which devices send it?") : t("Which devices collect it?")}
          hint={
            source.notifies
              ? t("Choose one that is always on. Nothing is sent while all of them sleep.")
              : t("Usually one, where you are logged in. All your devices see the content.")
          }
          {devices}
          bind:chosen
        />
      {/if}
    </FieldsForm>
  {:else}
    <form
      class="space-y-4"
      onsubmit={(event) => {
        event.preventDefault();
        void confirm.run();
      }}
    >
      <p class="text-muted">
        {t("Test message sent. {readers} can read your reminders.", { readers })}
        {replace && t("The present one stays until you confirm.")}
      </p>
      <Labeled label={t("If you agree, enter the number in the message")}>
        <input required inputmode="numeric" bind:value={code} class="field max-w-36 font-mono" />
      </Labeled>
      <Problem text={confirm.error} />
      <div class="flex justify-end gap-2">
        <Button onclick={() => (readers = null)}>{t("Back")}</Button>
        <Button kind="primary" type="submit" disabled={confirm.busy}>{t("Confirm")}</Button>
      </div>
    </form>
  {/if}
</Dialog>
