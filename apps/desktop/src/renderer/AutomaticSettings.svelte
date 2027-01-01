<!-- One place for everything Sowuu runs by itself, and where messages reach the person. -->
<script lang="ts">
  import { Ellipsis, Pause } from "@lucide/svelte";
  import type { ExtensionInfo } from "@sowuu/core/extensions/manager";
  import type { Client } from "@sowuu/core/ipc";
  import { sentenceOf } from "@sowuu/core/summary";
  import type { Setting, Values } from "@sowuu/sdk";
  import {
    ago,
    Button,
    Dialog,
    FieldsForm,
    Menu,
    Problem,
    Row,
    Rows,
    Section,
    Switch,
    t,
  } from "@sowuu/ui";
  import type { MenuItem } from "@sowuu/ui";
  import Approve from "./Approve.svelte";
  import AutomaticRuns from "./AutomaticRuns.svelte";
  import Configure from "./Configure.svelte";
  import { isIncomplete } from "./configure.ts";
  import { call, live, Task } from "./core.svelte.ts";
  import DeviceChoice from "./DeviceChoice.svelte";
  import { DeviceFields } from "./deviceFields.ts";
  import EditSource from "./EditSource.svelte";
  import { kindNames } from "./kinds.svelte.ts";
  import NotifierDialog from "./NotifierDialog.svelte";
  import RemoveSource from "./RemoveSource.svelte";
  import { toast } from "./toasts.svelte.ts";
  import { nameOf, offerOf, textOf } from "./troubles.ts";

  type Source = Awaited<ReturnType<Client["sources"]>>[number];
  type Subscription = Awaited<ReturnType<Client["listSubscriptions"]>>[number];

  const sources = live("sources");
  const subscriptions = live("listSubscriptions");
  const extensions = live("listExtensions");
  const notifications = live("notifications");
  const status = live("status");
  const kindName = kindNames();

  const devices = $derived(status.data?.devices ?? []);
  const here = $derived(devices.find((d) => d.here)?.id ?? "");
  const subs = $derived(subscriptions.data ?? []);
  const rules = $derived(notifications.data?.rules ?? []);

  let configuring = $state.raw<ExtensionInfo | null>(null);
  let adding = $state.raw<Source | null>(null);
  let picking = $state.raw<{ title: string; items: Source[] } | null>(null);
  let notifying = $state.raw<{ source: Source; edit?: Subscription } | null>(null);
  let moving = $state.raw<Subscription | null>(null);
  let removing = $state.raw<Subscription | null>(null);
  let approving = $state.raw<Subscription | null>(null);
  let editing = $state.raw<Subscription | null>(null);
  let chosen = $state.raw<string[]>([]);

  const adders = $derived(devices.filter((d) => adding?.perDevice || chosen.includes(d.id)));
  const addForm = $derived(new DeviceFields(adding?.params ?? {}, adders, t));

  const subscribe = new Task(async (source: Source, values: Values = {}) => {
    const { extension, id, perDevice } = source;
    await call("subscribe", {
      extension,
      source: id,
      ...addForm.changes({}, values),
      ...(!perDevice && { devices: chosen }),
    });
    adding = null;
    if (chosen.includes(here)) await complete(extension);
  });
  const run = new Task((id: string) => call("runSubscription", { id }));
  const pauseAll = new Task(() => call("pause"));
  const unmute = new Task((target: string, on: boolean) => call("notify", { target, on: !on }));
  const move = new Task(
    async ({ id, extension, here: wasHere }: Subscription) => {
      await call("updateSubscription", { id, devices: chosen });
      moving = null;
      if (!wasHere && chosen.includes(here)) await complete(extension);
    },
    { inForm: true },
  );

  async function complete(id: string) {
    const extension = extensions.data?.find((e) => e.id === id);
    if (extension && (await isIncomplete(extension))) configuring = extension;
  }

  const sourceOf = (item: Pick<Subscription, "extension" | "source">) =>
    sources.data?.find((s) => s.extension === item.extension && s.id === item.source);
  const fieldsOf = (item: Subscription): Record<string, Setting> => sourceOf(item)?.params ?? {};
  const hasEditableFields = (item: Subscription) =>
    Object.values(fieldsOf(item)).some((f) => !f.hidden);
  const extOf = (id: string) => extensions.data?.find((e) => e.id === id);
  const hasExtSettings = (id: string) => {
    const ext = extOf(id);
    return Boolean(
      ext && (ext.permissions.secrets?.length || Object.keys(ext.settings.fields).length > 0),
    );
  };
  const idsOf = ({ collectors }: Subscription) =>
    collectors.flatMap(({ id, leaving }) =>
      !leaving && devices.some((d) => d.id === id) ? [id] : [],
    );

  const kindOf = (item: Subscription): "agent" | "message" | "content" =>
    item.notifies ? "message" : item.startsAgent ? "agent" : "content";

  function offLine(item: Subscription): string {
    if (item.notifies) return t("Paused · Stops messages here. Computer reminders stay on.");
    if (item.startsAgent) return t("Paused · Won’t start your agent. What it wrote stays.");
    return t("Paused · Stops checking for updates. What arrived stays.");
  }

  const pauseOne = new Task(async (item: Subscription, enabled: boolean) => {
    const revision = await call("updateSubscription", { id: item.id, enabled });
    if (enabled) return;
    const message = item.notifies
      ? t("Paused {name}. Computer reminders stay on.", { name: nameOf(item) })
      : item.startsAgent
        ? t("Paused {name}. What it wrote stays.", { name: nameOf(item) })
        : t("Paused {name}. What arrived stays.", { name: nameOf(item) });
    toast(message, {
      undo: () =>
        void call("updateSubscription", {
          id: item.id,
          enabled: true,
          undo: revision ?? undefined,
        }),
    });
  });

  /** First persistent trouble or local error on an active collector, if any. */
  function troubleOf(item: Subscription): { device?: string; text: string; hint?: string } | null {
    if (!item.enabled) return null;
    if (item.collectors.length === 0) return { text: textOf({ kind: "nobody" }) };
    for (const c of item.collectors) {
      if (c.leaving) continue;
      if (c.trouble) {
        return {
          device: devices.length > 1 ? (c.name ?? t("another device")) : undefined,
          text: textOf(c.trouble),
          hint: c.trouble.hint,
        };
      }
      if (c.here && item.state.error) {
        return {
          device: devices.length > 1 ? (c.name ?? undefined) : undefined,
          text: item.state.error,
          hint: item.state.hint,
        };
      }
    }
    return null;
  }

  const isBroken = (item: Subscription) => Boolean(offerOf(item) || troubleOf(item));
  const sortItems = (list: Subscription[]) =>
    list.toSorted((a, b) => {
      const rank = (x: Subscription) => (isBroken(x) ? 0 : x.enabled ? 1 : 2);
      return rank(a) - rank(b) || nameOf(a).localeCompare(nameOf(b));
    });

  const agentItems = $derived(sortItems(subs.filter((s) => s.startsAgent && !s.notifies)));
  const contentItems = $derived(sortItems(subs.filter((s) => !s.startsAgent && !s.notifies)));
  const messageItems = $derived(sortItems(subs.filter((s) => s.notifies)));
  const isEmpty = $derived(subs.length === 0 && rules.length === 0 && !status.data?.automaticPause);

  const notifierSources = $derived((sources.data ?? []).filter((s) => s.notifies));
  const directSources = $derived(
    (sources.data ?? []).filter(
      (s) =>
        !s.notifies &&
        !s.setup &&
        ((!s.perDevice && Object.values(s.params ?? {}).some((f) => !f.hidden)) ||
          !subs.some((x) => x.extension === s.extension && x.source === s.id)),
    ),
  );
  type DirectGroup =
    | { kind: "many"; title: string; items: Source[] }
    | { kind: "one"; source: Source };
  /** Collapse extensions offering more than two direct sources into one quiet chooser row. */
  const directGroups = $derived.by((): DirectGroup[] => {
    const byExt = new Map<string, { title: string; items: Source[] }>();
    for (const s of directSources) {
      const entry = byExt.get(s.extension) ?? { title: s.extensionTitle, items: [] };
      entry.items.push(s);
      byExt.set(s.extension, entry);
    }
    return [...byExt.values()].flatMap<DirectGroup>((group) =>
      group.items.length > 2
        ? [{ kind: "many", title: group.title, items: group.items }]
        : group.items.map((source) => ({ kind: "one", source })),
    );
  });
  /** Deduplicate agent-setup sources that share one copyable sentence. */
  const setupGroups = $derived.by(() => {
    const seen = new Map<string, { extensionTitle: string; titles: string[]; prompt: string }>();
    for (const s of sources.data ?? []) {
      if (s.notifies || !s.setup) continue;
      const key = `${s.extension}\0${s.setup}`;
      const entry = seen.get(key) ?? {
        extensionTitle: s.extensionTitle,
        titles: [],
        prompt: s.setup,
      };
      entry.titles.push(s.title);
      seen.set(key, entry);
    }
    return [...seen.entries()].map(([key, { extensionTitle, titles, prompt }]) => ({
      key,
      title: titles.length > 1 ? extensionTitle : titles[0]!,
      prompt,
    }));
  });

  function showsLabel(value: unknown): string {
    if (value === "all") return t("Title, deadline and text");
    if (value === "nothing") return t("Deadline only");
    return t("Title and deadline");
  }

  function activeLine(item: Subscription): string {
    const { collectors, state } = item;
    const names = collectors
      .filter((c) => !c.leaving)
      .map((c) => c.name ?? t("another device"))
      .join(t(", "));
    if (item.notifies) {
      const from = devices.length > 1 && names ? t("Sent from {devices}", { devices: names }) : "";
      const sent = state.lastSuccess
        ? t("Last message {time}", { time: ago(state.lastSuccess) })
        : "";
      return [showsLabel(item.params.shows), from, sent].filter(Boolean).join(" · ");
    }
    const progress = state.running
      ? t("Checking…")
      : state.lastRun
        ? t("Checked {time}", { time: ago(state.lastRun) })
        : t("Not checked yet");
    const next = collectors.find((c) => !c.leaving)?.name ?? t("another device");
    const ownValues = collectors.flatMap((c) => {
      const state = c.leaving
        ? t("Stops once {device} has succeeded", { device: next })
        : c.stopped && !c.trouble
          ? textOf(c.stopped)
          : "";
      const parts = [...c.values, state].filter(Boolean);
      if (parts.length === 0) return [];
      const text = parts.join(" · ");
      return [devices.length > 1 ? `${c.name ?? t("another device")} · ${text}` : text];
    });
    const where = ownValues.length ? ownValues.join(t(", ")) : devices.length > 1 ? names : "";
    const summary = item.summary ? sentenceOf(item.summary, t) : "";
    return [summary, where, item.here ? progress : ""].filter(Boolean).join(" · ");
  }

  function add(source: Source) {
    chosen = [here];
    const mustChoose = devices.length > 1 && !source.perDevice;
    const isAsked = Object.values(source.params ?? {}).some((f) => !f.hidden);
    if (isAsked || mustChoose) adding = source;
    else void subscribe.run(source);
  }

  function copyText(text: string) {
    void window.sowuu.copy(text);
    toast(t("Copied. Paste into your agent."));
  }

  function copyRepair(item: Subscription, hint: string) {
    copyText(t("Repair my Sowuu source {name}: {hint}", { name: nameOf(item), hint }));
  }

  function menuOf(item: Subscription, hasCheckButton: boolean): MenuItem[] {
    const ext = extOf(item.extension);
    return [
      ...(!hasCheckButton && item.here && item.enabled && !item.blocked && !item.notifies
        ? [{ label: t("Check now"), run: () => void run.run(item.id) }]
        : []),
      ...(!item.notifies && hasEditableFields(item)
        ? [{ label: t("Settings…"), run: () => (editing = item) }]
        : []),
      ...(!item.notifies && (devices.length > 1 || item.collectors.length === 0)
        ? [
            {
              label: t("Devices…"),
              run: () => {
                chosen = idsOf(item);
                moving = item;
              },
            },
          ]
        : []),
      ...(ext && hasExtSettings(item.extension)
        ? [{ label: t("{name} settings…", { name: t(ext.title) }), run: () => (configuring = ext) }]
        : []),
      { label: t("Remove"), danger: true, run: () => (removing = item) },
    ];
  }

  function openAddNotifier() {
    if (notifierSources.length === 1) notifying = { source: notifierSources[0]! };
    else if (notifierSources.length > 1)
      picking = { title: t("Add message destination"), items: notifierSources };
  }
</script>

{#if subscriptions.data && sources.data && status.data}
  {#if isEmpty}
    <Section title={t("Nothing runs yet")}>
      <Rows>
        {#each
          directGroups as entry (entry.kind === "many"
            ? entry.title
            : `${entry.source.extension}/${entry.source.id}`)
        }
          {#if entry.kind === "many"}
            <Row
              title={t(entry.title)}
              detail={`${entry.items
                .slice(0, 2)
                .map((s) => t(s.title))
                .join(t(", "))}, +${entry.items.length - 2}`}
            >
              <Button onclick={() => (picking = { title: t(entry.title), items: entry.items })}>
                {t("Choose…")}
              </Button>
            </Row>
          {:else}
            <Row title={t(entry.source.title)}>
              <Button disabled={subscribe.busy} onclick={() => add(entry.source)}>
                {t("Add")}
              </Button>
            </Row>
          {/if}
        {/each}
        <Row title={t("Messages to you")} detail={t("On this computer")}>
          {#if notifierSources.length > 0}
            <Button onclick={openAddNotifier}>{t("Add…")}</Button>
          {/if}
        </Row>
      </Rows>
    </Section>
    {#if setupGroups.length > 0}
      <Section title={t("Ask your agent")}>
        <Rows>
          {#each setupGroups as group (group.key)}
            <Row title={t(group.title)} detail={t(group.prompt)}>
              <Button onclick={() => copyText(t(group.prompt))}>{t("Copy")}</Button>
            </Row>
          {/each}
        </Rows>
      </Section>
    {/if}
  {:else}
    {#if status.data.automaticPause}
      <AutomaticRuns status={status.data} />
    {:else if status.data.runsByItself}
      <div class="mb-7">
        <Rows>
          <Row
            title={t("Automatic runs are on")}
            detail={t(
              "Stops automatic runs and messages on all devices. Saving and sync continue.",
            )}
          >
            <Button disabled={pauseAll.busy} onclick={pauseAll.run}>
              <Pause size={14} />{t("Pause all")}
            </Button>
          </Row>
        </Rows>
      </div>
    {/if}

    {#if agentItems.length > 0}
      <Section
        title={t("Starts your agent")}
        hint={t("Starts your agent and can use model runs. Pausing keeps what it wrote.")}
      >
        <Rows>
          {#each agentItems as item (item.id)}
            {@render itemRow(item)}
          {/each}
        </Rows>
      </Section>
    {/if}

    {#if contentItems.length > 0}
      <Section
        title={t("Brings content in")}
        hint={t("Content arrives by itself. Pausing keeps what arrived.")}
      >
        <Rows>
          {#each contentItems as item (item.id)}
            {@render itemRow(item)}
          {/each}
        </Rows>
      </Section>
    {/if}

    <Section
      title={t("Messages to you")}
      hint={t("4 hours before unseen deadlines, or at 20:00 overnight.")}
    >
      <Rows>
        <Row
          title={t("On this computer")}
          detail={
            window.sowuu.platform === "darwin"
              ? t("Always on while Sowuu runs, even with the window closed")
              : t("Always on while Sowuu is open")
          }
        >
          {#if notifierSources.length > 0}
            <Button onclick={openAddNotifier}>{t("Add…")}</Button>
          {/if}
        </Row>
        {#each messageItems as item (item.id)}
          {@render itemRow(item)}
        {/each}
        {#each rules as { path, on } (path)}
          {const kind = $derived(kindName(path))}
          <Row title={on ? t("Always include {kind}", { kind }) : t("Muted · {kind}", { kind })}>
            <Button disabled={unmute.busy} onclick={() => unmute.run(path, on)}>
              {t("Undo")}
            </Button>
          </Row>
        {/each}
      </Rows>
    </Section>

    {#if directGroups.length > 0 || setupGroups.length > 0}
      <Section title={t("Add more")} hint={t("Paste copied sentences into your agent.")}>
        <Rows>
          {#each
            directGroups as entry (entry.kind === "many"
              ? entry.title
              : `${entry.source.extension}/${entry.source.id}`)
          }
            {#if entry.kind === "many"}
              <Row
                title={t(entry.title)}
                detail={`${entry.items
                  .slice(0, 2)
                  .map((s) => t(s.title))
                  .join(t(", "))}, +${entry.items.length - 2}`}
              >
                <Button onclick={() => (picking = { title: t(entry.title), items: entry.items })}>
                  {t("Choose…")}
                </Button>
              </Row>
            {:else}
              <Row
                title={t(entry.source.title)}
                detail={entry.source.description && t(entry.source.description)}
              >
                <Button disabled={subscribe.busy} onclick={() => add(entry.source)}>
                  {t("Add")}
                </Button>
              </Row>
            {/if}
          {/each}
          {#each setupGroups as group (group.key)}
            <Row title={t(group.title)} detail={t(group.prompt)}>
              <Button onclick={() => copyText(t(group.prompt))}>{t("Copy")}</Button>
            </Row>
          {/each}
        </Rows>
      </Section>
    {/if}
  {/if}
{/if}

{#snippet itemRow(item: Subscription)}
  {const trouble = $derived(troubleOf(item))}
  {const offer = $derived(offerOf(item))}
  {const errorText = $derived(
    trouble ? (trouble.device ? `${trouble.device} · ${trouble.text}` : trouble.text) : null,
  )}
  {const showCheck = $derived(
    !offer && !trouble?.hint && Boolean(trouble) && item.here && !item.blocked && !item.notifies,
  )}
  {const src = $derived(sourceOf(item))}
  <Row
    title={nameOf(item)}
    detail={item.enabled ? (errorText ? undefined : activeLine(item)) : offLine(item)}
    error={item.enabled ? errorText : null}
  >
    {#if offer}
      <Button kind="primary" onclick={() => (approving = item)}>{t("Approve…")}</Button>
    {:else if trouble?.hint}
      <Button onclick={() => copyRepair(item, trouble.hint!)}>{t("Copy for agent")}</Button>
    {:else if showCheck}
      <Button disabled={item.state.running} onclick={() => run.run(item.id)}>
        {t("Check now")}
      </Button>
    {:else if item.notifies && src}
      <Button onclick={() => (notifying = { source: src, edit: item })}>{t("Change…")}</Button>
    {/if}
    <Menu label={t("More actions")} items={menuOf(item, showCheck)}>
      <Ellipsis size={15} strokeWidth={1.6} />
    </Menu>
    <Switch
      checked={item.enabled}
      label={t("Turned on")}
      onchange={(on) => pauseOne.run(item, on)}
    />
  </Row>
{/snippet}

{#if configuring}
  <Configure extension={configuring} onclose={() => (configuring = null)} />
{/if}
{#if approving}
  <Approve item={approving} onclose={() => (approving = null)} />
{/if}
{#if removing}
  <RemoveSource
    id={removing.id}
    name={nameOf(removing)}
    kind={kindOf(removing)}
    onclose={() => (removing = null)}
  />
{/if}
{#if editing}
  <EditSource item={editing} params={fieldsOf(editing)} onclose={() => (editing = null)} />
{/if}
{#if notifying}
  <NotifierDialog
    source={notifying.source}
    edit={notifying.edit}
    {devices}
    {here}
    onclose={() => (notifying = null)}
  />
{/if}
{#if picking}
  {const group = $derived(picking)}
  <Dialog title={group.title} onclose={() => (picking = null)}>
    <Rows>
      {#each group.items as source (`${source.extension}/${source.id}`)}
        <Row title={t(source.title)} detail={source.description && t(source.description)}>
          <Button
            disabled={subscribe.busy}
            onclick={() => {
              picking = null;
              if (source.notifies) notifying = { source };
              else add(source);
            }}
          >
            {t("Add")}
          </Button>
        </Row>
      {/each}
    </Rows>
  </Dialog>
{/if}
{#if moving}
  {const item = $derived(moving)}
  <Dialog title={nameOf(item)} onclose={() => (moving = null)}>
    <form
      class="space-y-4"
      onsubmit={(event) => {
        event.preventDefault();
        void move.run(item);
      }}
    >
      <DeviceChoice
        question={t("Which devices collect it?")}
        hint={
          item.devices === "all"
            ? t(
                "Each device has its own. Devices that join later collect theirs too, until you leave them out here.",
              )
            : t(
                "Usually one, where you are logged in. The present one goes on until the new one has succeeded.",
              )
        }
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
{#if adding}
  {const source = $derived(adding)}
  <Dialog title={t(source.title)} onclose={() => (adding = null)}>
    {#if addForm.outdated.length > 0}
      <p class="mb-4 text-small text-muted">
        {t("Update Sowuu on {names} to choose something of its own there.", {
          names: addForm.outdated.join(", "),
        })}
      </p>
    {/if}
    <FieldsForm
      fields={addForm.fields}
      submit={t("Add")}
      busy={subscribe.busy || chosen.length === 0}
      error={subscribe.error}
      onsubmit={(params) => subscribe.run(source, params)}
    >
      {#if devices.length > 1 && !source.perDevice}
        <DeviceChoice
          question={t("Which devices collect it?")}
          hint={t("Usually one, where you are logged in. All your devices see the content.")}
          {devices}
          bind:chosen
        />
      {/if}
    </FieldsForm>
  </Dialog>
{/if}
