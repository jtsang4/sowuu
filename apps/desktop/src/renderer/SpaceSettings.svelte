<script lang="ts">
  import type { Client } from "@sowuu/core/ipc";
  import { ago, Button, ConfirmButton, count, Dialog, Row, Rows, Section, t } from "@sowuu/ui";
  import CopyBox from "./CopyBox.svelte";
  import { call, live, sayError, Task } from "./core.svelte.ts";
  import { syncProblem } from "./wording.ts";

  interface Props {
    space: Awaited<ReturnType<Client["status"]>>["spaces"][number];
    /** ID of this device. */
    here: string;
    olderFormat?: { id: string; name: string }[];
    onrecovery: (value: { server: string; code: string }) => void;
  }
  const { space, here, olderFormat = [], onrecovery }: Props = $props();
  const olderFormatIds = $derived(new Set(olderFormat.map((d) => d.id)));

  // The server does not announce it when a device joins.
  const devices = live("devices", () => ({}), 3000);
  const SYSTEMS: Record<string, string> = { darwin: "macOS", win32: "Windows", linux: "Linux" };
  let invitation = $state<string | null>(null);
  const invite = new Task(async () => {
    invitation = await call("invite", {});
  });
  const renew = new Task(async () =>
    onrecovery({ server: space.server, code: await call("renewRecoveryCode", {}) }),
  );
  const revoke = new Task((device: string) => call("revoke", { device }));
  const sync = new Task(() => call("sync"));
  const disconnect = new Task(() => call("disconnect", {}));
  const progress = $derived(
    space.state === "offline"
      ? syncProblem(space)
        ? space.unsent > 0
          ? t("{n} waiting", { n: count(space.unsent) })
          : t("Not syncing")
        : t("Offline, {n} waiting", { n: space.unsent })
      : space.lastSync
        ? t("Synced {time}", { time: ago(space.lastSync) })
        : t("Syncing…"),
  );
</script>

<Section
  title={t("Server")}
  hint={t("It stores only encrypted content and cannot read names or text.")}
>
  <Rows>
    <Row title={space.server} detail={progress} error={space.error && sayError(space.error)}>
      <Button disabled={sync.busy} onclick={sync.run}>{t("Sync now")}</Button>
      <ConfirmButton
        label={t("Disconnect")}
        question={t("Stop syncing on this device?")}
        consequence={t(
          "Files stay here. To connect again you need an invitation or the recovery code.",
        )}
        onconfirm={disconnect.run}
      />
    </Row>
  </Rows>
</Section>
<Section title={t("Devices")}>
  {#snippet action()}
    <Button
      kind="primary"
      aria-label={t("Add a device")}
      disabled={invite.busy}
      onclick={invite.run}
    >
      {t("Add a device")}
    </Button>
  {/snippet}
  <Rows>
    {#each (devices.data ?? []).filter((d) => !d.revoked) as device (device.id)}
      <Row
        title={device.name}
        detail={[
          device.id === here
            ? t("This device")
            : device.left
              ? t("Disconnected")
              : t("Seen {time}", { time: ago(device.lastSeen) }),
          ...(device.version
            ? [`${SYSTEMS[device.platform ?? ""] ?? device.platform} · Sowuu ${device.version}`]
            : []),
          ...(olderFormatIds.has(device.id)
            ? [t("Cannot receive some pages until Sowuu is updated there.")]
            : []),
        ].join(" · ")}
      >
        {#if device.id !== here}
          <ConfirmButton
            kind="danger"
            label={t("Remove")}
            question={t("Remove {device}?", { device: device.name })}
            consequence={t(
              "It stops receiving changes. What it already has stays on its disk. Sources that only it collected stop until you choose another device. If the recovery code was saved on it, create a new one afterwards.",
            )}
            onconfirm={() => revoke.run(device.id)}
          />
        {/if}
      </Row>
    {/each}
  </Rows>
</Section>
<Section
  title={t("Recovery code")}
  hint={t("Opens your files when no device is left. Creating a new one disables the old one.")}
>
  {#snippet action()}
    <ConfirmButton
      label={t("Create a new code")}
      question={t("Replace the recovery code?")}
      consequence={t("The code you saved before stops working.")}
      onconfirm={renew.run}
    />
  {/snippet}
</Section>

{#if invitation !== null}
  <Dialog title={t("Add a device")} onclose={() => (invitation = null)}>
    <div class="space-y-3">
      <p>
        {t("Within ten minutes, paste this into Sowuu on the other device. It works once.")}
      </p>
      <CopyBox text={invitation} />
      <p class="pt-2">
        {t("On a server without a screen, run this. pnpm and Bun can install it too.")}
      </p>
      <CopyBox text={`npm install -g sowuu\nsowuu join ${invitation}\nsowuu service install`} />
    </div>
  </Dialog>
{/if}
