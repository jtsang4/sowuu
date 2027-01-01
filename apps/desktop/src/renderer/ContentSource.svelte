<!-- Where a resource came from, whether it is current, and how to change or stop that. -->
<script lang="ts">
  import { Ellipsis } from "@lucide/svelte";
  import type { ListedSubscription } from "@sowuu/core/core";
  import { inactive } from "@sowuu/core/messages";
  import { ago, Button, Menu, t } from "@sowuu/ui";
  import type { MenuItem } from "@sowuu/ui";
  import { call, live, Task } from "./core.svelte.ts";
  import EditSource from "./EditSource.svelte";
  import { navigation } from "./navigation.svelte.ts";
  import { toast } from "./toasts.svelte.ts";
  import { nameOf, textOf } from "./troubles.ts";

  const { uri }: { uri: string } = $props();
  const answer = live("sourceOf", () => ({ uri }));
  const sources = live("sources");
  const source = $derived(answer.data);
  const id = $derived(source?.subscription ?? "");
  const params = $derived(
    sources.data?.find((s) => s.extension === source?.extension && s.id === source.source)
      ?.params ?? {},
  );
  const isPaused = $derived(source?.stopped?.kind === "paused");
  let editing = $state.raw<ListedSubscription | null>(null);

  const check = new Task(() => call("runSubscription", { id }));
  const resume = new Task((id: string, undo?: string) =>
    call("updateSubscription", { id, enabled: true, undo }),
  );
  const pause = new Task(async () => {
    if (!source?.subscription) return;
    const paused = source.subscription;
    const name = nameOf(source);
    const revision = await call("updateSubscription", { id: paused, enabled: false });
    if (!revision) return;
    toast(t("Paused {name}. What it brought in stays.", { name }), {
      undo: () => void resume.run(paused, revision),
    });
  });
  const edit = new Task(async () => {
    editing = (await call("listSubscriptions")).find((s) => s.id === id) ?? null;
  });

  const text = $derived.by(() => {
    if (!source) return "";
    const { stopped, checked, collected, collectedBy, running } = source;
    const name = nameOf(source);
    const device = stopped?.device ?? (checked ? null : collectedBy);
    const last = checked
      ? t("Checked {time}", { time: ago(checked) })
      : t("Collected {time}", { time: ago(collected) });
    return [
      device ? t("From {name} on {device}", { name, device }) : t("From {name}", { name }),
      ...(running
        ? [t("Checking…")]
        : [
            stopped && !inactive(stopped.kind) && t("May be old"),
            stopped && textOf(stopped),
            !stopped?.since && last,
          ]),
    ]
      .filter(Boolean)
      .join(" · ");
  });
  const items = $derived<MenuItem[]>([
    ...(source?.canCheck ? [{ label: t("Check now"), run: () => void check.run() }] : []),
    ...(source?.reach && Object.keys(params).length > 0
      ? [{ label: t("Change what it collects…"), run: () => void edit.run() }]
      : []),
    ...(source?.reach && !isPaused
      ? [
          {
            label:
              source.reach === "everywhere"
                ? t("Pause this source on all devices")
                : t("Pause here (syncs if you turn on sending)"),
            run: () => void pause.run(),
          },
        ]
      : []),
    { label: t("All sources"), run: () => navigation.go({ name: "settings", section: "sources" }) },
  ]);
</script>

{#if source}
  <div class="mt-2 flex items-center gap-1 text-small text-muted">
    <p class="min-w-0 wrap-anywhere select-text">{text}</p>
    {#if isPaused && source.reach}
      <Button kind="ghost" class="text-small" disabled={resume.busy} onclick={() => resume.run(id)}>
        {t("Resume this source")}
      </Button>
    {/if}
    <Menu label={t("Change this source")} {items}><Ellipsis size={14} strokeWidth={1.6} /></Menu>
  </div>
{/if}
{#if editing}
  <EditSource item={editing} {params} onclose={() => (editing = null)} />
{/if}
