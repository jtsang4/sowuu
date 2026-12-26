<script lang="ts">
  import { ago, Button, Dialog, Glyph, Row, Rows, Section, t } from "@sowuu/ui";
  import ConnectForm from "./ConnectForm.svelte";
  import CopyBox from "./CopyBox.svelte";
  import { call, live } from "./core.svelte.ts";
  import { navigation } from "./navigation.svelte.ts";
  import SpaceSettings from "./SpaceSettings.svelte";

  const status = live("status");
  let recovery = $state<string | null>(null);
  const onrecovery = (code: string) => (recovery = code);
</script>

{#if status.data}
  {const { paused, conflicts, problems, spaces, notices, device } = $derived(status.data)}
  {#if paused}
    {const missing = $derived(paused.reason === "root-missing")}
    <Section
      title={missing ? t("The context directory is missing") : t("Many resources disappeared")}
      hint={
        missing
          ? t("Nothing is treated as deleted. Reconnect the disk, or restore the files here.")
          : t("{n} at once, for example {sample}. Was that on purpose?", {
              n: paused.count,
              sample: paused.sample[0] ?? "",
            })
      }
    >
      <Button kind="primary" onclick={() => void call("restoreMissing")}>
        {t("Put them back")}
      </Button>
      {#if !missing}
        <Button kind="danger" onclick={() => void call("scan", { confirmDeletions: true })}>
          {t("Delete them everywhere")}
        </Button>
      {/if}
    </Section>
  {/if}
  {#if conflicts.length + problems.length > 0}
    <Section title={t("Needs attention")}>
      <Rows>
        {#each conflicts as item (item.uri)}
          <Row title={item.title} detail={t("Two versions")}>
            {#snippet icon()}<Glyph kind={item.type} />{/snippet}
            <Button onclick={() => navigation.open(item.uri)}>{t("Compare")}</Button>
          </Row>
        {/each}
        {#each problems as problem (problem.path)}
          <Row title={problem.path} detail={t(problem.message)} />
        {/each}
      </Rows>
    </Section>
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
  <Dialog title={t("Your recovery code")} onclose={() => (recovery = null)}>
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
