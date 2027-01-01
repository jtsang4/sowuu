<script lang="ts">
  import { Pause, Play } from "@lucide/svelte";
  import type { Client } from "@sowuu/core/ipc";
  import { Button, fullDate, t } from "@sowuu/ui";
  import { call, Task } from "./core.svelte.ts";

  type Status = Awaited<ReturnType<Client["status"]>>;
  const { status }: { status: Status } = $props();
  const pause = $derived(status.automaticPause);
  const change = new Task(() => call(pause ? "resume" : "pause"));
</script>

{#if pause}
  <section
    class="mb-6 flex flex-wrap items-start gap-3 rounded-lg bg-sunken p-4"
    aria-live="polite"
  >
    <Pause size={16} class="mt-0.5 shrink-0 text-muted" />
    <div class="min-w-[min(12rem,100%)] flex-1 wrap-anywhere">
      <h2 class="font-semibold">
        {pause.stopping ? t("Stopping automatic runs…") : t("Automatic runs paused")}
      </h2>
      <p class="mt-1 text-muted">
        {t("Paused from {device} at {time}. Notifications stop. Saving and sync continue.", {
          device: pause.device,
          time: fullDate(pause.since),
        })}
      </p>
      {#if pause.sending}
        <p class="mt-1 text-muted">{t("Waiting to sync the pause.")}</p>
      {/if}
      {#if pause.pending.length}
        <p class="mt-1 text-warn">
          {t("No confirmation yet from {devices}. Work may still be running there.", {
            devices: pause.pending.join(", "),
          })}
        </p>
      {/if}
      {#if pause.older.length}
        <p class="mt-1 text-warn">
          {t("Older versions keep running. Update Sowuu on {devices}.", {
            devices: pause.older.join(", "),
          })}
        </p>
      {/if}
      {#if
        !pause.stopping &&
        !pause.sending &&
        !pause.pending.length &&
        !pause.older.length &&
        pause.confirmed
      }
        <p class="mt-1 text-muted">{t("All known devices have confirmed.")}</p>
      {/if}
    </div>
    <Button disabled={change.busy || pause.stopping} onclick={change.run}>
      <Play size={14} />{t("Resume")}
    </Button>
  </section>
{:else if status.runsByItself}
  <Button
    kind="ghost"
    class="float-right -mr-2.5 ml-4 text-small"
    title={t("Pause automatic runs and notifications on all devices. Saving and sync continue.")}
    disabled={change.busy}
    onclick={change.run}
  >
    <Pause size={14} />{t("Pause automatic runs")}
  </Button>
{/if}
