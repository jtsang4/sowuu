<script lang="ts">
  import type { ExtensionInfo } from "@sowuu/core/extensions/manager";
  import type { Client } from "@sowuu/core/ipc";
  import type { Setting, Values } from "@sowuu/sdk";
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
  import { isIncomplete } from "./configure.ts";
  import { DeviceFields } from "./deviceFields.ts";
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
  let editing = $state.raw<{ item: Subscription; form: DeviceFields; initial: Values } | null>(
    null,
  );
  /** IDs of the devices in the open dialog. */
  let chosen = $state.raw<string[]>([]);

  const formFor = (params: Record<string, Setting> = {}, of: typeof devices) =>
    new DeviceFields(params, of, t);
  /** Which devices the open dialog asks about. */
  const adders = $derived(devices.filter((d) => adding?.perDevice || chosen.includes(d.id)));
  const addForm = $derived(formFor(adding?.params, adders));

  const subscribe = new Task(async (source: Source, values: Values = {}) => {
    const { extension, id, perDevice } = source;
    await call("subscribe", {
      extension,
      source: id,
      ...addForm.changes({}, values),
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
    async ({ item, form, initial }: NonNullable<typeof editing>, after: Values) => {
      await call("updateSubscription", { id: item.id, ...form.changes(initial, after) });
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
  const fieldsOf = ({ extension, source }: Subscription): Record<string, Setting> =>
    sources.data?.find((s) => s.extension === extension && s.id === source)?.params ?? {};
  function open(item: Subscription) {
    const collecting = item.collectors.filter(({ leaving }) => !leaving);
    const form = formFor(fieldsOf(item), collecting);
    const own = Object.fromEntries(item.collectors.map(({ id, params }) => [id, params]));
    editing = { item, form, initial: form.initial(item.params, own) };
  }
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
              <Button kind="ghost" onclick={() => open(item)}>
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
{#snippet outdated(form: DeviceFields)}
  {#if form.outdated.length > 0}
    <p class="mb-4 text-small text-muted">
      {t("Update Sowuu on {names} to choose something of its own there.", {
        names: form.outdated.join(", "),
      })}
    </p>
  {/if}
{/snippet}
{#if editing}
  {const present = $derived(editing)}
  <Dialog title={nameOf(present.item)} onclose={() => (editing = null)}>
    <p class="mb-4 text-muted">
      {present.form.isMixed
        ? t(
            "What names a device applies only there, and the rest to all of them. What is already there stays as it is.",
          )
        : t("For all devices that collect it. What is already there stays as it is.")}
    </p>
    {@render outdated(present.form)}
    <FieldsForm
      fields={present.form.fields}
      initial={present.initial}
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
    {@render outdated(addForm)}
    <FieldsForm
      fields={addForm.fields}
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
