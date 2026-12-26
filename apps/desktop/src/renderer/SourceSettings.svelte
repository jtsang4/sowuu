<script lang="ts">
  import type { Client } from "@sowuu/core/ipc";
  import {
    ago,
    Button,
    ConfirmButton,
    Dialog,
    FieldsForm,
    Row,
    Rows,
    Section,
    Switch,
    t,
  } from "@sowuu/ui";
  import { call, live, Task } from "./core.svelte.ts";

  type Source = Awaited<ReturnType<Client["sources"]>>[number];
  type Subscription = Awaited<ReturnType<Client["listSubscriptions"]>>[number];

  const sources = live("sources");
  const subscriptions = live("listSubscriptions");
  let adding = $state.raw<Source | null>(null);

  const subscribe = new Task(async (request: Parameters<Client["subscribe"]>[0]) => {
    await call("subscribe", request);
    adding = null;
  });
  const unsubscribe = new Task((id: string) => call("unsubscribe", { id }));
  const run = new Task((id: string) => call("runSubscription", { id }));
  const update = new Task((change: Parameters<Client["updateSubscription"]>[0]) =>
    call("updateSubscription", change),
  );

  const add = (source: Source) => {
    if (Object.values(source.params ?? {}).some((field) => field.required)) adding = source;
    else void subscribe.run({ extension: source.extension, source: source.id });
  };
  /** A source that reads the device itself can only be on or off. */
  const available = $derived(
    sources.data?.filter(
      (s) =>
        !s.perDevice ||
        !subscriptions.data?.some((x) => x.extension === s.extension && x.source === s.id),
    ) ?? [],
  );
  const nameOf = ({ title, params }: Subscription) =>
    [t(title), ...Object.values(params).filter((value) => typeof value === "string")].join(" · ");
  function progressOf({ enabled, here, state, device }: Subscription): string {
    const progress = !enabled
      ? t("Paused")
      : !here
        ? t("Pulled by another device")
        : state.running
          ? t("Checking…")
          : state.lastRun
            ? t("Checked {time}", { time: ago(state.lastRun) })
            : t("Not checked yet");
    return device === "*" ? `${progress} · ${t("on each of your devices")}` : progress;
  }
</script>

{#if subscriptions.data && sources.data}
  <Section
    title={t("Active")}
    hint={t("Content arrives by itself and stays on this device. Extensions add more sources.")}
  >
    {#if subscriptions.data.length > 0}
      <Rows>
        {#each subscriptions.data as item (item.id)}
          <Row title={nameOf(item)} detail={progressOf(item)} error={item.state.error}>
            {#if item.here && item.enabled}
              <Button kind="ghost" disabled={item.state.running} onclick={() => run.run(item.id)}>
                {t("Check now")}
              </Button>
            {/if}
            {#if !item.here}
              <Button kind="ghost" onclick={() => update.run({ id: item.id, device: "here" })}>
                {t("Pull here instead")}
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
              label={t("Active")}
              onchange={(enabled) => update.run({ id: item.id, enabled })}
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
