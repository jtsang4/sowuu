<!-- Adds or changes a message destination, always confirming with the code from a test message. -->
<script lang="ts">
  import type { KnownDevice, ListedSubscription } from "@sowuu/core/core";
  import type { Client } from "@sowuu/core/ipc";
  import type { Values } from "@sowuu/sdk";
  import { Button, Dialog, FieldsForm, Labeled, Problem, t } from "@sowuu/ui";
  import { untrack } from "svelte";
  import { call, Task } from "./core.svelte.ts";
  import DeviceChoice from "./DeviceChoice.svelte";

  type Source = Awaited<ReturnType<Client["sources"]>>[number];

  interface Props {
    source: Source;
    devices: KnownDevice[];
    here: string;
    edit?: ListedSubscription;
    onclose: () => void;
  }
  const { source, devices, here, edit, onclose }: Props = $props();
  const initialDevices = untrack(() =>
    edit
      ? edit.collectors.flatMap(({ id, leaving }) =>
          !leaving && devices.some((d) => d.id === id) ? [id] : [],
        )
      : [here].filter(Boolean),
  );
  let chosen = $state.raw<string[]>(initialDevices);
  let shows = $state(untrack(() => String(edit?.params.shows ?? "title")));
  let changeDestination = $state(false);
  let readers = $state<string | null>(null);
  let code = $state("");

  const destFields = $derived(
    Object.fromEntries(Object.entries(source.params ?? {}).filter(([k]) => k !== "shows")),
  );
  const SHOWS_OPTIONS = [
    ["title", t("Title and deadline")],
    ["all", t("Title, deadline and text")],
    ["nothing", t("Deadline only")],
  ] as const;

  const sendTest = new Task(
    async (entered: Values = {}) => {
      const sameShows = edit && shows === String(edit.params.shows ?? "title");
      if (edit && sameShows && !changeDestination) {
        await call("updateSubscription", { id: edit.id, devices: [...chosen] });
        onclose();
        return;
      }
      const params: Values = { ...(changeDestination || !edit ? entered : {}), shows };
      const result = await call("tryNotifier", {
        extension: source.extension,
        source: source.id,
        params,
        devices: [...chosen],
        ...(edit && { replace: edit.id }),
      });
      readers = result.readers;
    },
    { inForm: true },
  );

  const confirm = new Task(
    async () => {
      await call("confirmNotifier", { number: code.trim() });
      onclose();
    },
    { inForm: true },
  );
</script>

<Dialog title={t(source.title)} {onclose}>
  {#if readers !== null}
    <form
      class="space-y-4"
      onsubmit={(event) => {
        event.preventDefault();
        void confirm.run();
      }}
    >
      <p class="text-muted">
        {t(
          "Test message sent. {readers} can read your reminders. Enter the code from that message.",
          {
            readers,
          },
        )}
      </p>
      <Labeled label={t("Confirmation code")}>
        <input
          required
          inputmode="numeric"
          bind:value={code}
          placeholder="1234"
          class="field max-w-36 font-mono"
        />
      </Labeled>
      <Problem text={confirm.error} />
      <div class="flex justify-end gap-2">
        <Button onclick={() => ((readers = null), (code = ""))}>{t("Back")}</Button>
        <Button kind="primary" type="submit" disabled={confirm.busy || !code.trim()}>
          {t("Confirm")}
        </Button>
      </div>
    </form>
  {:else if !edit || changeDestination}
    <FieldsForm
      fields={destFields}
      submit={t("Send test message")}
      busy={sendTest.busy || chosen.length === 0}
      error={sendTest.error}
      onsubmit={(values) => sendTest.run(values)}
    >
      <Labeled label={t("What a message shows")}>
        <select class="field" bind:value={shows}>
          {#each SHOWS_OPTIONS as [value, label] (value)}
            <option {value}>{label}</option>
          {/each}
        </select>
      </Labeled>
      {#if devices.length > 1 || chosen.length === 0}
        <DeviceChoice
          question={t("Send from")}
          hint={t(
            "Choose a computer that stays awake. Nothing sends while all chosen computers sleep.",
          )}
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
        void sendTest.run();
      }}
    >
      <Labeled
        label={t("What a message shows")}
        hint={t("Changing what is sent asks for a new confirmation code.")}
      >
        <select class="field" bind:value={shows}>
          {#each SHOWS_OPTIONS as [value, label] (value)}
            <option {value}>{label}</option>
          {/each}
        </select>
      </Labeled>
      {#if devices.length > 1 || chosen.length === 0}
        <DeviceChoice
          question={t("Send from")}
          hint={t(
            "Choose a computer that stays awake. Nothing sends while all chosen computers sleep.",
          )}
          {devices}
          bind:chosen
        />
      {/if}
      {#if Object.keys(destFields).length > 0}
        <Button kind="ghost" onclick={() => (changeDestination = true)}>
          {t("Change destination address…")}
        </Button>
      {/if}
      <Problem text={sendTest.error} />
      <div class="flex justify-end gap-2">
        <Button onclick={onclose}>{t("Cancel")}</Button>
        <Button kind="primary" type="submit" disabled={sendTest.busy || chosen.length === 0}>
          {shows === String(edit.params.shows ?? "title") ? t("Save") : t("Send test message")}
        </Button>
      </div>
    </form>
  {/if}
</Dialog>
