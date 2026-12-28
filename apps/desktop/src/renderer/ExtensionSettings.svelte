<script lang="ts">
  import type { ExtensionInfo, InstallPlan } from "@sowuu/core/extensions/manager";
  import { Button, ConfirmButton, Dialog, Problem, Row, Rows, Section, Switch, t } from "@sowuu/ui";
  import { call, live, Task } from "./core.svelte.ts";
  import CopyBox from "./CopyBox.svelte";
  import Credentials from "./Credentials.svelte";
  import DeviceChoice from "./DeviceChoice.svelte";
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
  const enable = new Task((id: string, enabled: boolean) =>
    call("enableExtension", { id, enabled }),
  );
  const remove = new Task((id: string) => call("removeExtension", { id }));
  const reload = new Task((id: string) => call("reloadExtension", { id }));
  const status = live("status");
  const devices = $derived(status.data?.devices ?? []);
  /** The extension whose background work gets another device. */
  let moving = $state.raw<ExtensionInfo | null>(null);
  let chosen = $state.raw<string[]>([]);
  const move = new Task(
    async (id: string) => {
      await call("processOn", { id, device: chosen[0] as string });
      moving = null;
    },
    { inForm: true },
  );
  /** Where the background work happens, if that is not obvious. */
  function workOf({ processorsOn: id }: ExtensionInfo): string {
    if (id === "nobody") return textOf({ kind: "nobody" });
    if (!id || id === "each" || devices.length < 2) return "";
    const device = devices.find((d) => d.id === id)?.name ?? t("another device");
    return t("Works in the background on {device}", { device });
  }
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
          {#if item.state !== "disabled"}<Elsewhere items={item.elsewhere} />{/if}
          {#if workOf(item)}<span class="block">{workOf(item)}</span>{/if}
        {/snippet}
        {#if item.permissions.secrets?.length && item.state === "ready"}
          <Button kind="ghost" onclick={() => (signIn = item)}>{t("Credentials")}</Button>
        {/if}
        {#if item.origin === "installed"}
          <Button kind="ghost" disabled={update.busy} onclick={() => update.run(item.id)}>
            {t("Update")}
          </Button>
        {/if}
        {#if workOf(item)}
          <Button
            kind="ghost"
            onclick={() => {
              chosen = devices.flatMap(({ id }) => (id === item.processorsOn ? [id] : []));
              moving = item;
            }}
          >
            {t("Devices")}
          </Button>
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
          <Switch
            checked={item.state !== "disabled"}
            label={t("Turned on")}
            onchange={(on) => enable.run(item.id, on)}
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
      "Write a Sowuu extension that … First run `{command} skills extensions` and follow it.",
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
{#if moving}
  {const { id, title } = $derived(moving)}
  <Dialog title={t(title)} onclose={() => (moving = null)}>
    <form
      class="space-y-4"
      onsubmit={(event) => {
        event.preventDefault();
        void move.run(id);
      }}
    >
      <DeviceChoice
        single
        question={t("Which device does the background work?")}
        hint={t("One is enough, so that the work and its cost occur only once.")}
        {devices}
        bind:chosen
      />
      <Problem text={move.error} />
      <div class="flex justify-end gap-2">
        <Button onclick={() => (moving = null)}>{t("Cancel")}</Button>
        <Button kind="primary" type="submit" disabled={move.busy || chosen.length === 0}>
          {t("Save")}
        </Button>
      </div>
    </form>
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
