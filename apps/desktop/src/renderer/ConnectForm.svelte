<script lang="ts">
  import { Button, Labeled, Problem, Section, t, Tabs } from "@sowuu/ui";
  import { call, Task } from "./core.svelte.ts";

  const { onrecovery }: { onrecovery: (value: { server: string; code: string }) => void } =
    $props();
  let mode = $state<"new" | "join" | "recover">("new");
  let server = $state("");
  let secret = $state("");
  let existing = $state(false);
  const secretName = $derived(
    { new: t("Access token"), join: t("Invitation"), recover: t("Recovery code") }[mode],
  );
  const send = async () => {
    if (mode === "join") await call("join", { invite: secret });
    else if (mode === "recover") await call("join", { server, recoveryCode: secret });
    else {
      const normalized = server.trim().replace(/\/+$/, "");
      if (
        !existing &&
        (await call("serverSpaces", { server: normalized, token: secret.trim() })).count > 0
      ) {
        existing = true;
        return;
      }
      const { recoveryCode } = await call("connect", { server: normalized, token: secret.trim() });
      existing = false;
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
    label={t("Connection method")}
    value={mode}
    onchange={(value) => {
      mode = value;
      existing = false;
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
    oninput={() => {
      existing = false;
      connect.error = null;
    }}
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
    {#if existing}
      <p class="text-warn">
        {t(
          "This server already has a space. Join with an invitation or recovery code to sync with your other devices.",
        )}
      </p>
      <div class="flex flex-wrap gap-2">
        <Button kind="primary" onclick={() => ((mode = "join"), (existing = false), (secret = ""))}>
          {t("Join instead")}
        </Button>
        <Button type="submit" disabled={connect.busy}>
          {connect.busy ? t("Connecting…") : t("Create another space")}
        </Button>
      </div>
    {:else}
      <Button kind="primary" type="submit" disabled={connect.busy}>
        {connect.busy ? t("Connecting…") : t("Connect")}
      </Button>
    {/if}
  </form>
</Section>
