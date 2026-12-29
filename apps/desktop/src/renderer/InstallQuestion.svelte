<script lang="ts">
  import type { InstallPlan } from "@sowuu/core/extensions/manager";
  import { Button, t } from "@sowuu/ui";

  interface Props {
    plan: InstallPlan;
    busy: boolean;
    oncancel: () => void;
    onconfirm: () => void;
  }
  const { plan, busy, oncancel, onconfirm }: Props = $props();
</script>

<div class="space-y-4">
  <div>
    <p class="font-semibold">
      {plan.title}
      <span class="data font-normal text-muted">
        {plan.installed ? `${plan.installed} → ` : ""}{plan.version}
      </span>
    </p>
    <p class="text-muted">{plan.description}</p>
    <p class="mt-1 truncate font-mono text-micro text-muted">
      {plan.source}
      {plan.commit?.slice(0, 10)}
    </p>
  </div>
  <dl class="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
    <dt class="text-muted">{t("Writes to")}</dt>
    <dd>{plan.owns.join(", ") || "–"}</dd>
    {#if plan.skill !== null}
      <dt class="text-muted">{t("Instructs agents")}</dt>
      <dd>{plan.skill}</dd>
    {/if}
    {#each Object.entries(plan.permissions) as [kind, names] (kind)}
      <dt class="text-muted">{t(kind)}</dt>
      <dd>
        {#each names as name (name)}
          <span
            class={[
              "mr-2",
              plan.installed && plan.added.includes(`${kind}: ${name}`) && "font-medium text-warn",
            ]}
          >
            {name}
          </span>
        {/each}
      </dd>
    {/each}
  </dl>
  <p class="text-muted">
    {t(
      "You can use it on all your devices. It collects only on those that you choose for a source.",
    )}
  </p>
  <p class="rounded-lg bg-warn-soft px-3.5 py-2.5">
    {t("It runs with all of your user's rights. Install it only if you trust its author.")}
  </p>
  <div class="flex justify-end gap-2">
    <Button onclick={oncancel}>{t("Cancel")}</Button>
    <Button kind="primary" disabled={busy} onclick={onconfirm}>
      {plan.installed ? t("Update") : t("Install")}
    </Button>
  </div>
</div>
