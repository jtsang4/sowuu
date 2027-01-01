<script lang="ts">
  import type { NotifiedInfo } from "@sowuu/core/core";
  import { t } from "@sowuu/ui";
  import { call, Task } from "./core.svelte.ts";
  import { kindNames } from "./kinds.svelte.ts";
  import { moment } from "./moments.ts";
  import { toast } from "./toasts.svelte.ts";

  const {
    notified,
    typeId,
    class: cls,
  }: { notified: NotifiedInfo; typeId?: string; class?: string } = $props();
  const nameOf = kindNames();
  const stop = new Task(async () => {
    const { now } = notified;
    await call(
      "notify",
      now ? { target: now, on: true, now: false } : { target: typeId!, on: false },
    );
    toast(
      now
        ? t("Turned off “Tell me right away”")
        : t("Notifications muted for {kind}", { kind: nameOf(typeId!) }),
    );
  });
  const text = $derived.by(() => {
    const { way, at, error } = notified;
    const time = moment(at);
    const via = way ? t(way) : t("Desktop reminder");
    return error
      ? t("{way} · Couldn’t send {time}. {reason}", { way: via, time, reason: t(error) })
      : way
        ? t("Sent to {way} {time}", { way: via, time })
        : t("Desktop reminder {time}", { time });
  });
</script>

<p class={["text-small text-muted", cls]}>
  <span class={[notified.error && "text-warn"]}>{text}</span>
  {#if notified.now || (!notified.off && typeId)}
    ·
    <button
      type="button"
      class="text-accent hover:underline"
      disabled={stop.busy}
      onclick={stop.run}
    >
      {notified.now ? t("Stop telling me right away") : t("Mute {kind}", { kind: nameOf(typeId!) })}
    </button>
  {/if}
</p>
