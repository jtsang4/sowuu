<script lang="ts">
  import type { Client } from "@sowuu/core/ipc";
  import type { ExtensionInfo, InstallPlan } from "@sowuu/core/extensions/manager";
  import {
    Button,
    ConfirmButton,
    count,
    Dialog,
    Problem,
    Row,
    Rows,
    Section,
    Switch,
    t,
  } from "@sowuu/ui";
  import { call, live, Task } from "./core.svelte.ts";
  import Configure from "./Configure.svelte";
  import { isIncomplete } from "./configure.ts";
  import CopyBox from "./CopyBox.svelte";
  import DeviceChoice from "./DeviceChoice.svelte";
  import Elsewhere from "./Elsewhere.svelte";
  import { extensionUi } from "./extensions.svelte.ts";
  import InstallQuestion from "./InstallQuestion.svelte";
  import { navigation } from "./navigation.svelte.ts";
  import { toast } from "./toasts.svelte.ts";
  import { textOf } from "./troubles.ts";

  type ListedExtension = Awaited<ReturnType<Client["listExtensions"]>>[number];
  const extensions = live("listExtensions");
  const status = live("status");
  const devices = $derived(status.data?.devices ?? []);
  const all = $derived(extensions.data ?? []);
  const thirdParty = $derived(all.filter((e) => e.origin !== "builtin"));
  const builtins = $derived(all.filter((e) => e.origin === "builtin"));
  const hasBuiltinTrouble = $derived(
    builtins.some((e) => e.state === "failed" || e.elsewhere.length > 0),
  );

  let source = $state("");
  let configuring = $state.raw<ExtensionInfo | null>(null);
  let plan = $state.raw<InstallPlan | null>(null);
  let moving = $state.raw<ExtensionInfo | null>(null);
  let chosen = $state.raw<string[]>([]);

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
    if (await isIncomplete(installed)) configuring = installed;
  });
  const enable = new Task((id: string, enabled: boolean) =>
    call("enableExtension", { id, enabled }),
  );
  const remove = new Task((id: string) => call("removeExtension", { id }));
  const reload = new Task((id: string) => call("reloadExtension", { id }));
  const move = new Task(
    async (id: string) => {
      await call("processOn", { id, device: chosen[0] as string });
      moving = null;
    },
    { inForm: true },
  );

  function workOf({ processorsOn: id }: ExtensionInfo): string {
    if (id === "nobody") return textOf({ kind: "nobody" });
    if (!id || id === "each" || devices.length < 2) return "";
    const device = devices.find((d) => d.id === id)?.name ?? t("another device");
    return t("Works in the background on {device}", { device });
  }
  const hasSettings = ({ permissions, settings }: ExtensionInfo) =>
    Boolean(permissions.secrets?.length) || Object.keys(settings.fields).length > 0;
  const pagesOf = (id: string) => extensionUi.pages.filter((p) => p.extension === id);
  const cancel = () => {
    if (plan && !install.busy) void call("cancelExtension", { token: plan.token });
    plan = null;
  };
</script>

{#snippet extRow(item: ListedExtension)}
  {const pages = $derived(item.state === "disabled" ? [] : pagesOf(item.id))}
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
    {#each pages as page (page.id)}
      <Button kind="ghost" onclick={() => navigation.go({ name: "page", id: page.id })}>
        {t("Open {name}", { name: t(page.title) })}
      </Button>
    {/each}
    {#if hasSettings(item)}
      <Button kind="ghost" onclick={() => (configuring = item)}>{t("Settings")}</Button>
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
{/snippet}

<Section
  title={t("Extensions")}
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
  {#if thirdParty.length > 0}
    <div class="mt-4">
      <Rows>
        {#each thirdParty as item (item.id)}{@render extRow(item)}{/each}
      </Rows>
    </div>
  {/if}
  {#if builtins.length > 0}
    <details class="mt-4" open={hasBuiltinTrouble}>
      <summary class="cursor-pointer py-1 text-small text-muted hover:text-ink">
        {t("Built-in extensions ({n})", { n: count(builtins.length) })}
      </summary>
      <div class="mt-2">
        <Rows>
          {#each builtins as item (item.id)}{@render extRow(item)}{/each}
        </Rows>
      </div>
    </details>
  {/if}
  <details class="mt-3">
    <summary class="cursor-pointer py-1 text-small text-muted hover:text-ink">
      {t("Write your own")}
    </summary>
    <p class="mt-2 mb-2 text-small text-muted">
      {t(
        "Give this to your coding agent, and say what you want. It tries everything apart from your own context.",
      )}
    </p>
    <CopyBox
      text={t(
        "Write a Sowuu extension that … First run `{command} skills extensions` and follow it.",
        { command: window.sowuu.cli },
      )}
    />
  </details>
</Section>

{#if configuring}
  <Configure extension={configuring} onclose={() => (configuring = null)} />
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
