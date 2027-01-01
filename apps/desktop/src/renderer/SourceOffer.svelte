<!-- The app owns the offer and the click. The viewer only names a source of its own. -->
<script lang="ts">
  import type { Values } from "@sowuu/sdk";
  import type { ViewerDefinition } from "@sowuu/sdk/ui";
  import { Button, fullDate, Problem, t } from "@sowuu/ui";
  import { call, live, Task } from "./core.svelte.ts";
  import { textOf } from "./troubles.ts";

  interface Props {
    extension: string;
    offer: NonNullable<ViewerDefinition["source"]>;
    meta: Values;
    onOverview?: boolean;
  }
  const { extension, offer, meta, onOverview = false }: Props = $props();
  const status = live("status");
  const sources = live("sources");
  const subscriptions = live("listSubscriptions");
  const source = $derived(
    sources.data?.find((s) => s.extension === extension && s.id === offer.id),
  );
  const fields = $derived(Object.entries(source?.params ?? {}));
  const needsInput = $derived(
    fields.some(([, field]) => field.required && (field.default == null || field.default === "")),
  );
  const subscription = $derived(
    subscriptions.data?.find(
      (s) =>
        s.extension === extension &&
        s.source === offer.id &&
        fields.every(
          ([key, field]) =>
            field.perDevice || JSON.stringify(s.params[key]) === JSON.stringify(field.default),
        ),
    ),
  );
  const slug = $derived(offer.device ? meta[offer.device] : undefined);
  const device = $derived(
    status.data?.devices.find((d) => (offer.device ? d.slug === slug : d.here)),
  );
  const collector = $derived(subscription?.collectors.find((c) => c.id === device?.id));
  const stopped = $derived(
    collector?.stopped ??
      (collector?.away ? { kind: "unseen" as const, lastSeen: collector.away } : null),
  );
  const paused = $derived(subscription?.enabled === false);
  const name = $derived(device?.name ?? (typeof slug === "string" ? slug : ""));
  const turnOn = new Task(
    async (event: MouseEvent) => {
      if (!event.isTrusted || !device?.here || !source || needsInput) return;
      const resume = paused && subscription?.id;
      if (!collector) await call("subscribe", { extension, source: source.id });
      if (resume) await call("updateSubscription", { id: resume, enabled: true });
    },
    { inForm: true },
  );
</script>

<div class="my-3 grid justify-items-start gap-2 text-base" aria-live="polite">
  {#if status.failed || sources.failed || subscriptions.failed}
    <p class="text-warn">{t("Could not check whether this runs automatically.")}</p>
  {:else if source && !needsInput && status.data && subscriptions.data}
    {#if !name && !device}
      <p class="text-warn">{t("Could not check whether this runs automatically.")}</p>
    {:else if collector && !paused && status.data.automaticPause}
      <p class="text-warn">
        {#if !device?.here && status.data.automaticPause.older.includes(name)}
          {t(
            "{device} runs an older version that keeps running while paused. Update Sowuu there.",
            { device: name },
          )}
        {:else}
          {device?.here
            ? t("Automatic runs are paused. Resume them to continue.")
            : t("Automatic runs are paused. Resume them so {device} can continue.", {
                device: name,
              })}
        {/if}
      </p>
    {:else if stopped && !paused}
      <p class="whitespace-pre-wrap text-warn">
        {#if stopped.kind === "unseen"}
          {stopped.lastSeen
            ? t("{device} was last seen {time}. It will pick this up when it is back online.", {
                device: name,
                time: fullDate(stopped.lastSeen),
              })
            : t("{device} is offline. It will pick this up when it is back online.", {
                device: name,
              })}
        {:else if onOverview && stopped.kind === "error"}
          <!-- The Overview already gives the reason once for the whole source. -->
          {t("Automatic work failed on {device}.", { device: name })}
        {:else}
          {t("On {device}: {text}", { device: name, text: textOf(stopped) })}
        {/if}
      </p>
    {:else if collector && !paused}
      <p class="font-medium text-ok">
        {device?.here
          ? t("This computer will pick this up automatically.")
          : t("This runs automatically on {device} when it is online.", { device: name })}
      </p>
    {:else if !device?.here}
      <p class="text-warn">
        {t("Open Sowuu on {device} to turn this on there.", { device: name })}
      </p>
    {:else}
      <p class="font-medium">
        {paused ? t("The source is paused") : t("Nobody will pick this up automatically.")}
      </p>
      {#if source.description}<p class="text-muted">{t(source.description)}</p>{/if}
      {#if source.perDevice && !subscription}
        <p>{t("This applies to all devices, including new ones.")}</p>
      {:else if paused && subscription?.collectors.some((c) => !c.here)}
        <p>{t("This also resumes the source on other selected devices.")}</p>
      {/if}
      <Button
        kind="primary"
        class="h-auto min-h-7 max-w-full whitespace-normal"
        disabled={turnOn.busy}
        onclick={turnOn.run}
      >
        {t(source.title)}
      </Button>
      <Problem text={turnOn.error} />
    {/if}
  {/if}
</div>
