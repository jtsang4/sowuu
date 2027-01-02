<script lang="ts">
  import { ago, Button, Dialog, Row, Rows, Section, t } from "@sowuu/ui";
  import ConnectForm from "./ConnectForm.svelte";
  import CopyBox from "./CopyBox.svelte";
  import { call, live } from "./core.svelte.ts";
  import Paused from "./Paused.svelte";
  import SpaceSettings from "./SpaceSettings.svelte";

  const status = live("status");
  let recovery = $state<{ server: string; code: string } | null>(null);
  const movedAside = new Set(["read-only", "mirror", "in-the-way"]);
  const onrecovery = (value: { server: string; code: string }) => (recovery = value);
</script>

{#if status.data}
  {const { paused, spaces, notices, device, savedEdits, olderFormat } = $derived(status.data)}
  {#if paused}<Paused {paused} />{/if}
  {#if spaces[0]}
    <SpaceSettings space={spaces[0]} here={device.id} {olderFormat} {onrecovery} />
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
      <CopyBox
        text={`${t("Server address")}: ${recovery.server}\n${t("Recovery code")}: ${recovery.code}`}
      />
      <p class="text-muted">
        {t(
          "Keep both the server address and the code somewhere safe outside this device. The code is shown only once. If you lose all devices, you need both to recover your files.",
        )}
      </p>
      <div class="flex justify-end">
        <Button kind="primary" onclick={() => (recovery = null)}>{t("I have saved it")}</Button>
      </div>
    </div>
  </Dialog>
{/if}
