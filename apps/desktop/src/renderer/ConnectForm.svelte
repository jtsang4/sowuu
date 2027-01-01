<script lang="ts">
  import { Button, Labeled, Problem, Section, t, Tabs } from "@sowuu/ui";
  import { call, Task } from "./core.svelte.ts";

  const { onrecovery }: { onrecovery: (value: { server: string; code: string }) => void } =
    $props();
  let mode = $state<"new" | "join" | "recover">("new");
  let server = $state("");
  let secret = $state("");
  const secretName = $derived(
    { new: t("Access token"), join: t("Invitation"), recover: t("Recovery code") }[mode],
  );
  const send = async () => {
    if (mode === "join") await call("join", { invite: secret });
    else if (mode === "recover") await call("join", { server, recoveryCode: secret });
    else {
      const normalized = server.trim().replace(/\/+$/, "");
      const { recoveryCode } = await call("connect", { server: normalized, token: secret.trim() });
      onrecovery({ server: normalized, code: recoveryCode });
    }
  };
  const connect = new Task(send, { inForm: true });
</script>

<Section
  title={t("Connect your devices")}
  hint={t(
    "Sync runs through a server of your own, started with sowuu server. It stores only encrypted content.",
  )}
>
  <Tabs
    value={mode}
    onchange={(value) => {
      mode = value;
      connect.error = null;
    }}
    items={[
      ["new", t("First device")],
      ["join", t("Invitation")],
      ["recover", t("Recovery code")],
    ]}
  />
  <form
    class="mt-5 max-w-md space-y-5"
    oninput={() => (connect.error = null)}
    onsubmit={(event) => {
      event.preventDefault();
      void connect.run();
    }}
  >
    {#if mode !== "join"}
      <Labeled label={t("Server address")}>
        <input
          required
          type="url"
          bind:value={server}
          placeholder="https://sync.example.com"
          class="field"
        />
      </Labeled>
    {/if}
    <Labeled
      label={secretName}
      hint={mode === "new" ? t("Printed by the server when it starts") : undefined}
    >
      <input required bind:value={secret} class="field font-mono text-small" />
    </Labeled>
    <Problem text={connect.error} />
    <Button kind="primary" type="submit" disabled={connect.busy}>
      {connect.busy ? t("Connecting…") : t("Connect")}
    </Button>
  </form>
</Section>
