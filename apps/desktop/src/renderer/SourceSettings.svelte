<script lang="ts">
  import type { Client } from "@sowuu/core/ipc";
  import { CANNOT_PULL } from "@sowuu/core/messages";
  import {
    ago,
    Button,
    ConfirmButton,
    Dialog,
    FieldsForm,
    Menu,
    Row,
    Rows,
    Section,
    Switch,
    t,
  } from "@sowuu/ui";
  import { Ellipsis } from "@lucide/svelte";
  import { call, live, Task } from "./core.svelte.ts";
  import Credentials from "./Credentials.svelte";
  import Elsewhere from "./Elsewhere.svelte";
  import { toast } from "./toasts.svelte.ts";
  import { textOf } from "./troubles.ts";

  type Source = Awaited<ReturnType<Client["sources"]>>[number];
  type Subscription = Awaited<ReturnType<Client["listSubscriptions"]>>[number];

  const sources = live("sources");
  const subscriptions = live("listSubscriptions");
  const extensions = live("listExtensions");
  const status = live("status");
  const isConnected = $derived((status.data?.spaces.length ?? 0) > 0);
  /** A subscription that should move here, but first needs credentials on this device. */
  let moving = $state.raw<{ id: string; extension: string; names: string[] } | null>(null);
  let adding = $state.raw<Source | null>(null);

  const subscribe = new Task(async (request: Parameters<Client["subscribe"]>[0]) => {
    const { here, deviceName } = await call("subscribe", request);
    adding = null;
    if (!here)
      toast(t("{device} already pulls this", { device: deviceName ?? t("another device") }));
  });
  const unsubscribe = new Task((id: string) => call("unsubscribe", { id }));
  const run = new Task((id: string) => call("runSubscription", { id }));
  const update = new Task((change: Parameters<Client["updateSubscription"]>[0]) =>
    call("updateSubscription", change),
  );

  /** Credentials never leave a device, so this one may have none yet. */
  const pullHere = new Task(async ({ id, extension }: Subscription) => {
    const { permissions, state } = extensions.data?.find((e) => e.id === extension) ?? {};
    const present = state === "running" ? await call("listSecrets", { extension }) : [];
    const names = state === "running" ? (permissions?.secrets ?? []) : [];
    if (names.some((name) => !present.includes(name))) moving = { id, extension, names };
    else await tryHere(id);
  });
  const tryHere = async (id: string) => {
    try {
      await call("updateSubscription", { id, device: "here" });
    } catch (error) {
      const reason = (error as Error).message.replace(CANNOT_PULL, "");
      toast(t("This device cannot pull it: {reason}", { reason: t(reason) }), { kind: "error" });
    }
  };

  const add = (source: Source) => {
    if (Object.values(source.params ?? {}).some((field) => field.required)) adding = source;
    else void subscribe.run({ extension: source.extension, source: source.id });
  };
  /** One that reads the device itself, or has no parameters, needs no second subscription. */
  const available = $derived(
    sources.data?.filter(
      (s) =>
        (!s.perDevice && Object.keys(s.params ?? {}).length > 0) ||
        !subscriptions.data?.some((x) => x.extension === s.extension && x.source === s.id),
    ) ?? [],
  );
  const nameOf = ({ title, params }: Subscription) =>
    [t(title), ...Object.values(params).filter((value) => typeof value === "string")].join(" · ");
  function progressOf(item: Subscription): string {
    const { enabled, here, pausedHere, blocked, state, device, deviceName } = item;
    if (!enabled) return t("Paused");
    if (device === "nobody") return textOf({ kind: "nobody" });
    if (!here) {
      return t("Pulled by {device}", { device: deviceName ?? t("another device") });
    }
    const progress = pausedHere
      ? t("Off on this device")
      : blocked
        ? textOf({ kind: blocked })
        : state.running
          ? t("Checking…")
          : state.lastRun
            ? t("Checked {time}", { time: ago(state.lastRun) })
            : t("Not checked yet");
    return device === "*" ? `${progress} · ${t("each device has its own")}` : progress;
  }
  /** For another account, or a service that shows each device something else. */
  const alsoHere = ({ extension, source, params }: Subscription) =>
    subscribe.run({ extension, source, params, also: true });
  const isEach = ({ device }: Subscription) => device === "*" && isConnected;
</script>

{#if subscriptions.data && sources.data}
  <Section
    title={t("Subscribed")}
    hint={t("Content arrives by itself and stays on this device. Extensions add more sources.")}
  >
    {#if subscriptions.data.length > 0}
      <Rows>
        {#each subscriptions.data as item (item.id)}
          <Row title={nameOf(item)} error={item.here && item.enabled ? item.state.error : null}>
            {#snippet detail()}
              {progressOf(item)}
              {#if item.enabled}<Elsewhere items={item.elsewhere} />{/if}
            {/snippet}
            {#if item.here && item.enabled && !item.pausedHere && !item.blocked}
              <Button kind="ghost" disabled={item.state.running} onclick={() => run.run(item.id)}>
                {t("Check now")}
              </Button>
            {/if}
            {#if !item.here}
              <Button kind="ghost" disabled={pullHere.busy} onclick={() => pullHere.run(item)}>
                {pullHere.busy ? t("Trying it here…") : t("Pull here instead")}
              </Button>
            {/if}
            <ConfirmButton
              kind="ghost"
              label={t("Remove")}
              question={t("Remove {device}?", { device: nameOf(item) })}
              consequence={t("Nothing new arrives. What it brought in stays.")}
              onconfirm={() => unsubscribe.run(item.id)}
            />
            {#if !item.here && item.enabled}
              <Menu
                label={t("More")}
                items={[{ label: t("Pull here as well"), run: () => void alsoHere(item) }]}
              >
                <Ellipsis size={16} strokeWidth={1.6} />
              </Menu>
            {/if}
            {#if isEach(item) && item.enabled}
              <Menu
                label={t("More")}
                items={[
                  {
                    label: t("Pause on all devices"),
                    run: () => void update.run({ id: item.id, enabled: false }),
                  },
                ]}
              >
                <Ellipsis size={16} strokeWidth={1.6} />
              </Menu>
            {/if}
            <Switch
              checked={item.enabled && !item.pausedHere}
              label={isEach(item) ? t("Active on this device") : t("Turned on")}
              onchange={(on) =>
                isEach(item) && item.enabled
                  ? update.run({ id: item.id, pausedHere: !on })
                  : update.run({
                      id: item.id,
                      enabled: on,
                      ...(on && isEach(item) && { pausedHere: false }),
                    })
              }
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

{#if moving}
  {const { id, extension, names } = $derived(moving)}
  <Dialog title={t("Credentials for this device")} onclose={() => (moving = null)}>
    <Credentials
      {extension}
      {names}
      onclose={() => {
        moving = null;
        void tryHere(id);
      }}
    />
  </Dialog>
{/if}
{#if adding}
  {const source = $derived(adding)}
  <Dialog title={t(source.title)} onclose={() => (adding = null)}>
    <FieldsForm
      fields={source.params ?? {}}
      submit={t("Add")}
      busy={subscribe.busy}
      error={subscribe.error}
      onsubmit={(params) =>
        subscribe.run({ extension: source.extension, source: source.id, params })
      }
    />
  </Dialog>
{/if}
