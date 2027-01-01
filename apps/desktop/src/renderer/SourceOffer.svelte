<!-- The app owns the offer and the click. The viewer only names a source of its own. -->
<script lang="ts">
  import { Button, fullDate, Problem, t } from "@sowuu/ui";
  import { call, Task } from "./core.svelte.ts";
  import type { sourceState } from "./sourceState.svelte.ts";
  import { textOf } from "./troubles.ts";

  interface Props {
    extension: string;
    state: ReturnType<ReturnType<typeof sourceState>>;
    onOverview?: boolean;
    /** The person has not decided yet, so only what is missing is said. */
    isBefore?: boolean;
  }
  const { extension, state, onOverview = false, isBefore = false }: Props = $props();
  const { status, source, subscription, device, collector, name } = $derived(state);
  const paused = $derived(state.isPaused);
  const stopped = $derived(
    collector?.stopped ??
      (collector?.away ? { kind: "unseen" as const, lastSeen: collector.away } : null),
  );
  const canTurnOn = $derived(Boolean(device && (device.here || !status?.receiveOnly)));
  const command = $derived(
    paused && collector && subscription
      ? `sowuu auto resume ${subscription.id}`
      : `sowuu auto add ${extension}/${source?.id}`,
  );
  const turnOn = new Task(
    async (event: MouseEvent) => {
      if (!event.isTrusted || !canTurnOn || !device || !source || state.needsInput) return;
      if (!subscription)
        await call("subscribe", { extension, source: source.id, devices: [device.id] });
      else {
        const devices = collector
          ? undefined
          : [...subscription.collectors.filter((c) => !c.leaving).map((c) => c.id), device.id];
        if (devices || paused)
          await call("updateSubscription", {
            id: subscription.id,
            ...(devices && { devices }),
            ...(paused && { enabled: true }),
          });
      }
    },
    { inForm: true },
  );
</script>

<div class="my-3 grid empty:hidden justify-items-start gap-2 text-base" aria-live="polite">
  {#if state.hasFailed}
    <p class="text-warn">{t("Could not check whether this runs automatically.")}</p>
  {:else if source && !state.needsInput && state.isKnown}
    {#if !name && !device}
      <p class="text-warn">{t("Could not check whether this runs automatically.")}</p>
    {:else if collector && !paused && status?.automaticPause}
      <p class="text-warn">
        {#if !device?.here && status?.automaticPause.older.includes(name)}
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
      {#if !isBefore}
        <p class="font-medium text-ok">
          {device?.here
            ? t("This computer will pick this up automatically.")
            : t("This runs automatically on {device} when it is online.", { device: name })}
        </p>
      {/if}
    {:else if !canTurnOn}
      <p class="text-warn">
        {t("On {device}, run this command to turn it on:", { device: name })}
        <code class="ml-1 font-mono select-text">{command}</code>
      </p>
    {:else}
      <p class="font-medium">
        {paused
          ? t("The source is paused")
          : device?.here
            ? t("Nobody will pick this up automatically.")
            : t("Nobody will pick this up automatically on {device}.", { device: name })}
      </p>
      {#if source.description}<p class="text-muted">{t(source.description)}</p>{/if}
      {#if source.perDevice && !subscription}
        <p>{t("This applies to all devices, including new ones.")}</p>
      {:else if paused && subscription?.collectors.some((c) => c.id !== device?.id)}
        <p>{t("This also resumes the source on other selected devices.")}</p>
      {/if}
      <Button
        kind="primary"
        class="h-auto min-h-7 max-w-full whitespace-normal"
        disabled={turnOn.busy}
        onclick={turnOn.run}
      >
        {device?.here ? t(source.title) : t("Turn on for {device}", { device: name })}
      </Button>
      <Problem text={turnOn.error} />
    {/if}
  {/if}
</div>
