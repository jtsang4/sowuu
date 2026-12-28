<script lang="ts">
  import type { ExtensionInfo } from "@sowuu/core/extensions/manager";
  import type { Client } from "@sowuu/core/ipc";
  import type { Fields, Values } from "@sowuu/sdk";
  import {
    Button,
    ConfirmButton,
    Dialog,
    FieldsForm,
    Problem,
    Row,
    Rows,
    Section,
    Switch,
    t,
  } from "@sowuu/ui";
  import { call, live, Task } from "./core.svelte.ts";
  import Configure from "./Configure.svelte";
  import { changed, isIncomplete } from "./configure.ts";
  import DeviceChoice from "./DeviceChoice.svelte";
  import Collectors from "./Collectors.svelte";

  type Source = Awaited<ReturnType<Client["sources"]>>[number];
  type Subscription = Awaited<ReturnType<Client["listSubscriptions"]>>[number];

  const sources = live("sources");
  const subscriptions = live("listSubscriptions");
  const extensions = live("listExtensions");
  const status = live("status");
  const devices = $derived(status.data?.devices ?? []);
  const here = $derived(devices.find((d) => d.here)?.id ?? "");
  /** The extension that lacks something before this device can collect. */
  let configuring = $state.raw<ExtensionInfo | null>(null);
  let adding = $state.raw<Source | null>(null);
  let moving = $state.raw<Subscription | null>(null);
  /** The subscription whose parameters are open. */
  let editing = $state.raw<{ item: Subscription; fields: Fields } | null>(null);
  /** IDs of the devices in the open dialog. */
  let chosen = $state.raw<string[]>([]);

  const subscribe = new Task(async (source: Source, params?: Values) => {
    const { extension, id, perDevice } = source;
    await call("subscribe", {
      extension,
      source: id,
      params,
      ...(!perDevice && { devices: chosen }),
    });
    adding = null;
    if (chosen.includes(here)) await complete(extension);
  });
  const unsubscribe = new Task((id: string) => call("unsubscribe", { id }));
  const run = new Task((id: string) => call("runSubscription", { id }));
  const pause = new Task((id: string, enabled: boolean) =>
    call("updateSubscription", { id, enabled }),
  );
  const move = new Task(
    async ({ id, extension, here: wasHere }: Subscription) => {
      await call("updateSubscription", { id, devices: chosen });
      moving = null;
      if (!wasHere && chosen.includes(here)) await complete(extension);
    },
    { inForm: true },
  );

  const edit = new Task(
    async ({ item, fields }: NonNullable<typeof editing>, after: Values) => {
      const params = changed(fields, item.params, after);
      if (Object.keys(params).length > 0) await call("updateSubscription", { id: item.id, params });
      editing = null;
    },
    { inForm: true },
  );

  /** Credentials never leave a device, so this one may have none yet. */
  async function complete(id: string) {
    const extension = extensions.data?.find((e) => e.id === id);
    if (extension && (await isIncomplete(extension))) configuring = extension;
  }

  const add = (source: Source) => {
    chosen = [here];
    const mustChoose = devices.length > 1 && !source.perDevice;
    const isAsked = Object.keys(source.params ?? {}).length > 0;
    if (isAsked || mustChoose) adding = source;
    else void subscribe.run(source);
  };
  /** One that reads the device itself, or has no parameters, needs no second subscription. */
  const available = $derived(
    sources.data?.filter(
      (s) =>
        (!s.perDevice && Object.keys(s.params ?? {}).length > 0) ||
        !subscriptions.data?.some((x) => x.extension === s.extension && x.source === s.id),
    ) ?? [],
  );
  /** What can be changed about a subscription, unless its extension is not ready. */
  const fieldsOf = ({ extension, source }: Subscription): Fields =>
    sources.data?.find((s) => s.extension === extension && s.id === source)?.params ?? {};
  /** Without those that this device does not know yet, because nobody could see or change them. */
  const idsOf = ({ collectors }: Subscription) =>
    collectors.flatMap(({ id, leaving }) =>
      !leaving && devices.some((d) => d.id === id) ? [id] : [],
    );
  const nameOf = ({ title, params }: Subscription) =>
    [t(title), ...Object.values(params).filter((value) => typeof value === "string")].join(" · ");
</script>

{#if subscriptions.data && sources.data}
  <Section
    title={t("Subscribed")}
    hint={t("Content arrives by itself and stays on this device. Extensions add more sources.")}
  >
    {#if subscriptions.data.length > 0}
      <Rows>
        {#each subscriptions.data as item (item.id)}
          <Row title={nameOf(item)}>
            {#snippet detail()}<Collectors {item} named={devices.length > 1} />{/snippet}
            {#if item.here && item.enabled && !item.blocked}
              <Button kind="ghost" disabled={item.state.running} onclick={() => run.run(item.id)}>
                {t("Check now")}
              </Button>
            {/if}
            {#if Object.keys(fieldsOf(item)).length > 0}
              <Button kind="ghost" onclick={() => (editing = { item, fields: fieldsOf(item) })}>
                {t("Settings")}
              </Button>
            {/if}
            {#if devices.length > 1 || item.collectors.length === 0}
              <Button
                kind={item.collectors.length === 0 ? "plain" : "ghost"}
                onclick={() => {
                  chosen = idsOf(item);
                  moving = item;
                }}
              >
                {t("Devices")}
              </Button>
            {/if}
            <ConfirmButton
              kind="ghost"
              label={t("Remove")}
              question={t("Remove {device}?", { device: nameOf(item) })}
              consequence={t("Nothing new arrives. What it brought in stays.")}
              onconfirm={() => unsubscribe.run(item.id)}
            />
            <Switch
              checked={item.enabled}
              label={t("Turned on")}
              onchange={(on) => pause.run(item.id, on)}
            />
          </Row>
        {/each}
      </Rows>
    {:else}
      <p class="text-muted">{t("Nothing yet.")}</p>
    {/if}
  </Section>
  {#if available.length > 0}
    <Section title={t("Available")}>
      <Rows>
        {#each available as source (`${source.extension}/${source.id}`)}
          <Row title={t(source.title)} detail={source.description && t(source.description)}>
            <Button disabled={subscribe.busy} onclick={() => add(source)}>{t("Add")}</Button>
          </Row>
        {/each}
      </Rows>
    </Section>
  {/if}
{/if}

{#if configuring}
  <Configure extension={configuring} onclose={() => (configuring = null)} />
{/if}
{#if editing}
  {const present = $derived(editing)}
  <Dialog title={nameOf(present.item)} onclose={() => (editing = null)}>
    <p class="mb-4 text-muted">
      {t("For all devices that collect it. What is already there stays as it is.")}
    </p>
    <FieldsForm
      fields={present.fields}
      initial={present.item.params}
      submit={t("Save")}
      busy={edit.busy}
      error={edit.error}
      onsubmit={(after) => edit.run(present, after)}
    />
  </Dialog>
{/if}
{#if moving}
  {const item = $derived(moving)}
  <Dialog title={nameOf(item)} onclose={() => (moving = null)}>
    <form
      class="space-y-4"
      onsubmit={(event) => {
        event.preventDefault();
        void move.run(item);
      }}
    >
      <DeviceChoice
        question={t("Which devices collect it?")}
        hint={
          item.devices === "all"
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
      <Problem text={move.error} />
      <div class="flex justify-end gap-2">
        <Button onclick={() => (moving = null)}>{t("Cancel")}</Button>
        <Button kind="primary" type="submit" disabled={move.busy || chosen.length === 0}>
          {t("Save")}
        </Button>
      </div>
    </form>
  </Dialog>
{/if}
{#if adding}
  {const source = $derived(adding)}
  <Dialog title={t(source.title)} onclose={() => (adding = null)}>
    <FieldsForm
      fields={source.params ?? {}}
      submit={t("Add")}
      busy={subscribe.busy || chosen.length === 0}
      error={subscribe.error}
      onsubmit={(params) => subscribe.run(source, params)}
    >
      {#if devices.length > 1 && !source.perDevice}
        <DeviceChoice
          question={t("Which devices collect it?")}
          hint={t("Usually one, where you are logged in. All your devices see the content.")}
          {devices}
          bind:chosen
        />
      {/if}
    </FieldsForm>
  </Dialog>
{/if}
