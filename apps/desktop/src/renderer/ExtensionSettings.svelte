<script lang="ts">
  import { Ellipsis } from "@lucide/svelte";
  import type { ExtensionInfo, InstallPlan } from "@sowuu/core/extensions/manager";
  import {
    Button,
    ConfirmButton,
    Dialog,
    Menu,
    Problem,
    Row,
    Rows,
    Section,
    Switch,
    t,
  } from "@sowuu/ui";
  import { call, live, Task } from "./core.svelte.ts";
  import CopyBox from "./CopyBox.svelte";
  import Credentials from "./Credentials.svelte";
  import Elsewhere from "./Elsewhere.svelte";
  import InstallQuestion from "./InstallQuestion.svelte";
  import { toast } from "./toasts.svelte.ts";
  import { textOf } from "./troubles.ts";

  const extensions = live("listExtensions");
  let source = $state("");
  /** The extension whose credentials are being entered. */
  let signIn = $state.raw<ExtensionInfo | null>(null);
  let plan = $state.raw<InstallPlan | null>(null);

  const inspect = new Task(
    async () => {
      plan = await call("inspectExtension", { source: source.trim() });
    },
    { inForm: true },
  );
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
  const enable = new Task((id: string, enabled: boolean, here?: boolean) =>
    call("enableExtension", { id, enabled, here }),
  );
  /** An extension from another device that waits for the user's approval. */
  let asking = $state.raw<ExtensionInfo | null>(null);
  const approve = new Task(async (id: string) => {
    const approved = await call("approveExtension", { id });
    asking = null;
    if (approved.error) toast(approved.error, { kind: "error" });
  });
  const remove = new Task((id: string) => call("removeExtension", { id }));
  const reload = new Task((id: string) => call("reloadExtension", { id }));
  const processHere = new Task((id: string) => call("processHere", { id }));
  const status = live("status");
  const devices = live("devices", () => ({}));
  const isConnected = $derived((status.data?.spaces.length ?? 0) > 0);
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
    oninput={() => (inspect.error = null)}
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
  <div class="mt-3 empty:hidden"><Problem text={inspect.error} /></div>
</Section>
<Section title={t("Installed")}>
  <Rows>
    {#each extensions.data ?? [] as item (item.id)}
      <Row error={item.state === "failed" ? item.error : null}>
        {#snippet title()}
          {t(item.title)} <span class="data font-normal text-faint">{item.version}</span>
        {/snippet}
        {#snippet detail()}
          {t(item.description)}
          {#if item.origin !== "builtin"}
            <span class="block truncate font-mono text-micro">{item.source}</span>
          {/if}
          {#if item.enabled && ["waiting", "unsupported"].includes(item.state)}
            <span class="block">
              {item.state === "waiting"
                ? t("Another device installed it. It waits for your approval.")
                : textOf({ kind: "unsupported" })}
            </span>
          {/if}
          {#if item.enabled}<Elsewhere items={item.elsewhere} />{/if}
          {#if item.hasProcessors && worker(item.processorsOn)}
            <span class="block">
              {item.processorsOn === "nobody"
                ? textOf({ kind: "nobody" })
                : t("Works in the background on {device}", {
                    device: worker(item.processorsOn) ?? "",
                  })}
            </span>
          {/if}
        {/snippet}
        {#if item.state === "waiting"}
          <Button onclick={() => (asking = item)}>{t("Review")}</Button>
        {/if}
        {#if item.permissions.secrets?.length && item.state === "running"}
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
          <ConfirmButton
            kind="ghost"
            label={t("Remove")}
            question={t("Remove {device}?", { device: t(item.title) })}
            consequence={
              item.origin === "local"
                ? t("What it brought in stays. Its directory is not touched.")
                : t("It stops on all your devices. What it brought in stays.")
            }
            onconfirm={() => remove.run(item.id)}
          />
        {/if}
        {#if item.origin !== "local"}
          {#if isConnected && item.enabled}
            <Menu
              label={t("More")}
              items={[
                { label: t("Turn off on all devices"), run: () => void enable.run(item.id, false) },
              ]}
            >
              <Ellipsis size={16} strokeWidth={1.6} />
            </Menu>
          {/if}
          <Switch
            checked={item.enabled && !item.offHere}
            label={isConnected ? t("Active on this device") : t("Turned on")}
            onchange={(on) => enable.run(item.id, on, isConnected && item.enabled)}
          />
        {/if}
      </Row>
    {/each}
  </Rows>
</Section>
<Section
  title={t("Write your own")}
  hint={t(
    "Give this to your coding agent, and say what you want. It tries everything apart from your own context.",
  )}
>
  <CopyBox
    text={t(
      "Write a Sowuu extension that … First run `{command} skill extensions` and follow it.",
      {
        command: window.sowuu.cli,
      },
    )}
  />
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
{#if asking}
  {const { id, title, description, version, source, owns, permissions, added } = $derived(asking)}
  <Dialog title={t("Allow it on this device?")} onclose={() => (asking = null)}>
    <InstallQuestion
      plan={{
        title,
        description,
        version,
        source,
        owns,
        permissions,
        added,
        installed: null,
        commit: null,
      }}
      isApproval
      busy={approve.busy}
      oncancel={() => (asking = null)}
      onconfirm={() => approve.run(id)}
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
