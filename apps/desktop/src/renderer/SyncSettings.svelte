<script lang="ts">
  import { ago, Button, Dialog, Row, Rows, Section, t } from "@sowuu/ui";
  import ConnectForm from "./ConnectForm.svelte";
  import CopyBox from "./CopyBox.svelte";
  import { call, live } from "./core.svelte.ts";
  import Paused from "./Paused.svelte";
  import SpaceSettings from "./SpaceSettings.svelte";
  import Troubles from "./Troubles.svelte";
  import { troublesOf } from "./troubles.ts";

  const status = live("status");
  let recovery = $state<string | null>(null);
  const movedAside = new Set(["read-only", "mirror", "in-the-way"]);
  const onrecovery = (code: string) => (recovery = code);
</script>

{#if status.data}
  {const { paused, spaces, notices, device, savedEdits } = $derived(status.data)}
  {#if paused}<Paused {paused} />{/if}
  {const troubles = $derived(troublesOf(status.data))}
  {#if troubles.length > 0}
    <Section title={t("Needs attention")}><Troubles items={troubles} /></Section>
  {/if}
  {#if spaces[0]}
    <SpaceSettings space={spaces[0]} here={device.id} {onrecovery} />
  {:else}
    <ConnectForm {onrecovery} />
  {/if}
  {#if notices.length > 0}
    <Section title={t("Recent events")}>
      <Rows>
        {#each notices.slice(0, 20) as notice (notice.id)}
          <Row
            title={t(notice.message)}
            detail={[ago(notice.time), notice.path].filter(Boolean).join(" · ")}
          >
            {#if savedEdits && notice.path && movedAside.has(notice.kind)}
              <Button onclick={() => void window.sowuu.openPath(`${savedEdits}/${notice.path}`)}>
                {t("Show")}
              </Button>
            {/if}
            <Button kind="ghost" onclick={() => void call("dismissNotice", { id: notice.id })}>
              {t("Dismiss")}
            </Button>
          </Row>
        {/each}
      </Rows>
    </Section>
  {/if}
{/if}

{#if recovery !== null}
  <Dialog title={t("Your recovery code")} onclose={() => (recovery = null)} required>
    <div class="space-y-4">
      <CopyBox text={recovery} />
      <p class="text-muted">
        {t(
          "Keep it somewhere safe outside this device. It is shown only once. If you lose all devices, nothing else can decrypt your context.",
        )}
      </p>
      <div class="flex justify-end">
        <Button kind="primary" onclick={() => (recovery = null)}>{t("I have saved it")}</Button>
      </div>
    </div>
  </Dialog>
{/if}
