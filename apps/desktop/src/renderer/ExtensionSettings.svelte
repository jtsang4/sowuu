<script lang="ts">
  import type { ExtensionInfo, InstallPlan } from "@sowuu/core/extensions/manager";
  import { Button, Dialog, Row, Rows, Section, Switch, t } from "@sowuu/ui";
  import { call, live, Task } from "./core.svelte.ts";
  import Credentials from "./Credentials.svelte";
  import InstallQuestion from "./InstallQuestion.svelte";
  import { toast } from "./toasts.svelte.ts";

  const extensions = live("listExtensions");
  let source = $state("");
  /** The extension whose credentials are being entered. */
  let signIn = $state.raw<ExtensionInfo | null>(null);
  let plan = $state.raw<InstallPlan | null>(null);

  const inspect = new Task(async () => {
    plan = await call("inspectExtension", { source: source.trim() });
  });
  const update = new Task(async (id: string) => {
    plan = await call("findExtensionUpdate", { id });
    if (!plan) toast(t("Already up to date"));
  });
  const install = new Task(async (token: string) => {
    const installed = await call("installExtension", { token });
    plan = null;
    source = "";
    if (installed.error) toast(installed.error, { kind: "error" });
    const present = await call("listSecrets", { extension: installed.id });
    if (installed.permissions.secrets?.some((name) => !present.includes(name))) signIn = installed;
  });
  const enable = new Task((id: string, enabled: boolean) =>
    call("enableExtension", { id, enabled }),
  );
  const remove = new Task((id: string) => call("removeExtension", { id }));
  const reload = new Task((id: string) => call("reloadExtension", { id }));
  const processHere = new Task((id: string) => call("processHere", { id }));
  const status = live("status");
  const devices = live("devices", () => ({}));
  /** The other device that does the background work, if there is one. */
  const worker = (id: string | null) =>
    id === null || id === status.data?.device.id
      ? null
      : (devices.data?.find((d) => d.id === id)?.name ?? t("another device"));
  const cancel = () => {
    if (plan && !install.busy) void call("cancelExtension", { token: plan.token });
    plan = null;
  };
</script>

<Section
  title={t("Install")}
  hint={t(
    "From npm, including the private registries in your .npmrc, from Git, or from a directory.",
  )}
>
  <form
    class="flex gap-2"
    onsubmit={(event) => {
      event.preventDefault();
      void inspect.run();
    }}
  >
    <input
      required
      bind:value={source}
      aria-label={t("Install")}
      placeholder="@me/sowuu-crm   git:git@example.com:me/ext.git#v1   /path/to/extension"
      class="field font-mono text-small"
    />
    <Button type="submit" class="h-auto" disabled={inspect.busy}>
      {inspect.busy ? t("Downloading…") : t("Continue")}
    </Button>
  </form>
</Section>
<Section title={t("Installed")}>
  <Rows>
    {#each extensions.data ?? [] as item (item.id)}
      <Row error={item.error}>
        {#snippet title()}
          {t(item.title)} <span class="data font-normal text-faint">{item.version}</span>
        {/snippet}
        {#snippet detail()}
          {t(item.description)}
          {#if item.origin !== "builtin"}
            <span class="block truncate font-mono text-micro">{item.source}</span>
          {/if}
          {#if item.hasProcessors && worker(item.processorsOn)}
            <span class="block">
              {t("Works in the background on {device}", {
                device: worker(item.processorsOn) ?? "",
              })}
            </span>
          {/if}
        {/snippet}
        {#if item.permissions.secrets?.length}
          <Button kind="ghost" onclick={() => (signIn = item)}>{t("Credentials")}</Button>
        {/if}
        {#if item.origin === "installed"}
          <Button kind="ghost" disabled={update.busy} onclick={() => update.run(item.id)}>
            {t("Update")}
          </Button>
        {/if}
        {#if item.hasProcessors && worker(item.processorsOn)}
          <Button kind="ghost" onclick={() => processHere.run(item.id)}>{t("Run here")}</Button>
        {/if}
        {#if item.origin === "local"}
          <Button kind="ghost" onclick={() => reload.run(item.id)}>{t("Reload")}</Button>
        {/if}
        {#if item.origin !== "builtin"}
          <Button kind="ghost" onclick={() => remove.run(item.id)}>{t("Remove")}</Button>
        {/if}
        {#if item.origin !== "local"}
          <Switch
            checked={item.enabled}
            label={t("Active")}
            onchange={(enabled) => enable.run(item.id, enabled)}
          />
        {/if}
      </Row>
    {/each}
  </Rows>
</Section>

{#if signIn}
  <Dialog
    title={t("Credentials for {name}", { name: t(signIn.title) })}
    onclose={() => (signIn = null)}
  >
    <Credentials
      extension={signIn.id}
      names={signIn.permissions.secrets ?? []}
      onclose={() => (signIn = null)}
    />
  </Dialog>
{/if}
{#if plan}
  {const present = $derived(plan)}
  <Dialog
    title={present.installed ? t("Update extension") : t("Install extension")}
    onclose={cancel}
  >
    <InstallQuestion
      plan={present}
      busy={install.busy}
      oncancel={cancel}
      onconfirm={() => install.run(present.token)}
    />
  </Dialog>
{/if}
