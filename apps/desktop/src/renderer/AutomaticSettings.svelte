<!-- Everything that Sowuu does by itself, and where messages reach the person. -->
<script lang="ts">
  import { Ellipsis, Pause } from "@lucide/svelte";
  import type { ListedSubscription } from "@sowuu/core/core";
  import type { ExtensionInfo } from "@sowuu/core/extensions/manager";
  import type { Client } from "@sowuu/core/ipc";
  import { brokenAt, byRole, ROLES, roleOf } from "@sowuu/core/messages";
  import { sentenceOf } from "@sowuu/core/summary";
  import {
    ago,
    Button,
    count,
    Dialog,
    Menu,
    Problem,
    Row,
    Rows,
    Section,
    Switch,
    t,
  } from "@sowuu/ui";
  import type { MenuItem } from "@sowuu/ui";
  import AddSource from "./AddSource.svelte";
  import Approve from "./Approve.svelte";
  import AutomaticRuns from "./AutomaticRuns.svelte";
  import Configure from "./Configure.svelte";
  import { hasSettings, isIncomplete } from "./configure.ts";
  import { call, live, sayError, Task } from "./core.svelte.ts";
  import EditSource from "./EditSource.svelte";
  import { kindNames } from "./kinds.svelte.ts";
  import RemoveSource from "./RemoveSource.svelte";
  import { toast } from "./toasts.svelte.ts";
  import { nameOf, offerOf, SHOWS, textOf } from "./troubles.ts";

  type Source = Awaited<ReturnType<Client["sources"]>>[number];

  const sources = live("sources");
  const subscriptions = live("listSubscriptions");
  const extensions = live("listExtensions");
  const types = live("types");
  const overview = live("overview", () => ({ limit: 20 }));
  const notifications = live("notifications");
  const status = live("status");
  const hereZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const kindName = kindNames();
  const devices = $derived(status.data?.devices ?? []);
  const here = $derived(devices.find((d) => d.here)?.id ?? "");
  const all = $derived(subscriptions.data ?? []);
  const rules = $derived(notifications.data?.rules ?? []);
  const listedRules = $derived(
    rules.filter((r) => !(r.now && all.some((x) => !brokenAt(x) && notifyPath(x) === r.path))),
  );
  const hereOn = $derived(notifications.data?.here ?? true);
  const isPaused = $derived(!!status.data?.automaticPause);

  /** The extension whose settings are open, also because this device lacks something before it can collect. */
  let configuring = $state.raw<ExtensionInfo | null>(null);
  let choosing = $state.raw<Source[] | null>(null);
  let adding = $state.raw<{ source: Source; replace?: ListedSubscription } | null>(null);
  let removing = $state.raw<ListedSubscription | null>(null);
  let revoking = $state.raw<{ item: ListedSubscription; lines: string[] } | null>(null);
  let approving = $state.raw<ListedSubscription | null>(null);
  let editing = $state.raw<ListedSubscription | null>(null);
  let localInfo = $state.raw<Record<string, { lines: string[] } | { error: true }>>({});
  let localVersion = $state(0);

  const subscribe = new Task(async ({ extension, id }: Source) => {
    await call("subscribe", { extension, source: id });
    await complete(extension, [here]);
  });
  const run = new Task((id: string) => call("runSubscription", { id }));
  const turn = new Task((id: string, enabled: boolean) =>
    call("updateSubscription", { id, enabled }),
  );
  const collectHere = new Task((id: string) => call("updateSubscription", { id, devices: [here] }));
  const revokeLocal = new Task(
    async (id: string) => {
      await call("forgetSourceLocal", { id });
      localInfo = { ...localInfo, [id]: { lines: [] } };
      localVersion += 1;
      revoking = null;
    },
    { inForm: true },
  );
  const pauseAll = new Task(() => call("pause"));
  const notify = new Task((req: Parameters<Client["notify"]>[0]) => call("notify", req));
  const turnHere = new Task((on: boolean) => call("setNotifyHere", { on }));
  const notifyPath = (item: ListedSubscription, s = sourceOf(item)) =>
    s?.authored ? (s.perSubscription ? `${s.writes}/${item.id}` : s.writes) : null;

  /** Credentials never leave a device, so this one may have none yet. */
  async function complete(id: string, on: string[]) {
    const extension = extensions.data?.find((e) => e.id === id);
    if (extension && on.includes(here) && (await isIncomplete(extension))) configuring = extension;
  }

  const sourceOf = ({ extension, source }: ListedSubscription) =>
    sources.data?.find((s) => s.extension === extension && s.id === source);
  const localTargets = $derived(
    all.filter((item) => item.here && sourceOf(item)?.hasLocal).map((item) => item.id),
  );
  const localKey = $derived(`${localVersion}|${localTargets.join(",")}`);
  $effect(() => {
    void localKey;
    const ids = localTargets;
    let stale = false;
    for (const id of ids) {
      call("sourceLocal", { id })
        .then((lines) => {
          if (!stale) localInfo = { ...localInfo, [id]: { lines } };
        })
        .catch(() => {
          if (!stale) localInfo = { ...localInfo, [id]: { error: true } };
        });
    }
    return () => {
      stale = true;
    };
  });
  const isAsked = ({ params }: Partial<Source>) =>
    Object.values(params ?? {}).some(({ hidden }) => !hidden);

  /** Whoever lets something start their agent reads first what it may do. */
  const hasQuestion = (source: Source) =>
    isAsked(source) || source.startsAgent || (devices.length > 1 && !source.perDevice);

  const notifiers = $derived(sources.data?.filter((s) => s.notifies) ?? []);
  const hasDeadlines = $derived(types.data?.some((x) => Boolean(x.overview && x.date)) ?? false);
  const hasAuthored = $derived(
    (sources.data?.some((s) => Boolean(s.authored)) ?? false) ||
      all.some((x) => Boolean(notifyPath(x))),
  );
  const hasMessages = $derived(
    all.some((x) => x.notifies) ||
      rules.length > 0 ||
      notifiers.length > 0 ||
      hasDeadlines ||
      hasAuthored,
  );
  /** Sources of one extension are one row. One that reads the device itself, or asks nothing, is added only once. */
  const offers = $derived(
    Object.values(
      Object.groupBy(
        sources.data?.filter(
          (s) =>
            !s.notifies &&
            (s.setup ||
              (!s.perDevice && isAsked(s)) ||
              !all.some((x) => x.extension === s.extension && x.source === s.id)),
        ) ?? [],
        ({ extension, setup }) => `${extension} ${setup ?? ""}`,
      ),
    ).map((items) => items!),
  );

  function add(items: Source[]) {
    choosing = null;
    const [source] = items;
    if (!source) return;
    if (items.length > 1) choosing = items;
    else if (hasQuestion(source)) adding = { source };
    else void subscribe.run(source);
  }
  function copy(text: string) {
    void window.sowuu.copy(text);
    toast(t("Copied. Paste it to your agent."));
  }

  function askingFor(extension: string, sourceId: string) {
    const type = types.data?.find(
      (x) => x.extension === extension && x.inProgress?.source?.id === sourceId,
    );
    const field = type?.inProgress?.source?.device;
    const slugs = new Set(
      field
        ? (overview.data?.open.items ?? [])
            .filter((i) => i.type === type.id)
            .map((i) => i.meta[field])
            .filter((v): v is string => typeof v === "string")
        : [],
    );
    return { slugs, devices: devices.filter((d) => d.slug && slugs.has(d.slug)) };
  }

  function detailOf(item: ListedSubscription): string {
    const { collectors, enabled, notifies, params, state, summary } = item;
    if (!enabled) return `${t("Paused")} · ${t(roleOf(item).stops)}`;
    const what = summary ? sentenceOf(summary, t) : notifies ? t(showsOf(params.shows)) : "";
    if (isPaused) return [what, t("Goes on when you resume")].filter(Boolean).join(" · ");
    const next = collectors.find((c) => !c.leaving)?.name ?? t("another device");
    const asking = devices.length > 1 ? askingFor(item.extension, item.source) : null;
    const last = notifies
      ? state.lastSuccess
        ? t("Last message {time}", { time: ago(state.lastSuccess) })
        : t("No message yet")
      : state.running
        ? t("Checking…")
        : state.lastRun
          ? t("Checked {time}", { time: ago(state.lastRun) })
          : t("Not checked yet");
    const each = collectors.map((c) => {
      const dev = devices.find((d) => d.id === c.id);
      const label = c.name ?? t("another device");
      const idle =
        asking?.devices.length && (!dev?.slug || !asking.slugs.has(dev.slug))
          ? t("Nothing to go on with here. What waits comes from {devices}.", {
              devices: asking.devices.map((d) => d.name ?? d.slug ?? "").join(t(", ")),
            })
          : "";
      return [
        devices.length > 1 &&
          (params.at && dev?.zone && dev.zone !== hereZone ? `${label} (${dev.zone})` : label),
        ...c.values,
        idle,
        c.leaving
          ? t("Stops once {device} has succeeded", { device: next })
          : c.stopped
            ? textOf(c.stopped)
            : // One failure may pass by itself, so it does not have the colour of a warning.
              c.here && (state.error ? sayError(state.error) : last),
      ]
        .filter(Boolean)
        .join(" · ");
    });
    return [what, each.join(t(", "))].filter(Boolean).join(" · ");
  }
  const showsOf = (value: unknown) => SHOWS[value as keyof typeof SHOWS] ?? SHOWS.title;

  function menuOf(item: ListedSubscription, allowed: string[] = []): MenuItem[] {
    const extension = extensions.data?.find((e) => e.id === item.extension);
    const source = sourceOf(item);
    return [
      allowed.length > 0 && {
        label: t("Take back"),
        run: () => (revoking = { item, lines: allowed }),
      },
      item.here &&
        item.enabled &&
        !item.blocked &&
        !item.notifies && { label: t("Check now"), run: () => void run.run(item.id) },
      (devices.length > 1 ||
        item.collectors.length === 0 ||
        (source && !item.notifies && isAsked(source))) && {
        label: t("Settings…"),
        run: () => (editing = item),
      },
      extension &&
        hasSettings(extension) && {
          label: t("Settings for {name}", { name: t(extension.title) }),
          run: () => (configuring = extension),
        },
      { label: t("Remove"), danger: true, run: () => (removing = item) },
    ].filter((entry) => !!entry);
  }
</script>

{#snippet row(item: ListedSubscription)}
  {const broken = $derived(brokenAt(item))}
  {const source = $derived(sourceOf(item))}
  {const hint = $derived(broken?.trouble.hint)}
  {const target = $derived(notifyPath(item, source))}
  {const rule = $derived(target ? rules.find((r) => r.path === target && r.on && r.now) : null)}
  {const isOff = $derived(
    item.blocked === "off" ||
      (item.collectors.length > 0 && item.collectors.every((c) => c.stopped?.kind === "off")),
  )}
  {const local = $derived(localInfo[item.id])}
  {const localLines = $derived(local && "lines" in local ? local.lines : [])}
  {const hasLocalError = $derived(Boolean(local && "error" in local))}
  {const hasLocalDetail = $derived(localLines.length > 0 || hasLocalError)}
  {#snippet localDetail()}
    {#if hasLocalError}
      <div class="mt-1 text-small text-warn">{t("Could not check what it may use here")}</div>
    {:else if localLines.length > 0}
      <div class="mt-1 space-y-0.5 font-mono text-small text-muted select-text">
        {#each localLines as line (line)}
          <div class="[overflow-wrap:anywhere]">{line}</div>
        {/each}
      </div>
    {/if}
  {/snippet}
  {#snippet rowDetail()}
    {#if !broken}
      <div>{detailOf(item)}</div>
    {/if}
    {@render localDetail()}
    {#if target && !broken}
      <label
        class={[
          "mt-1.5 inline-flex cursor-pointer items-center gap-2 text-small",
          (!item.enabled || isPaused || isOff) && "opacity-40",
        ]}
      >
        <Switch
          checked={!!rule && !isOff}
          disabled={isOff}
          label={t("Tell me right away")}
          onchange={(now) => target && notify.run({ target, on: true, now })}
        />
        <span>{t("Tell me right away")}</span>
      </label>
      {#if rule?.why}
        <div class="mt-0.5 text-small text-muted">{rule.why}</div>
      {/if}
    {/if}
  {/snippet}
  {const goneError = $derived(
    broken?.trouble.kind === "nobody"
      ? item.goneDevices?.length
        ? t("{devices} is gone. Collect on this device, or remove it.", {
            devices: item.goneDevices.join(t(", ")),
          })
        : t("No device does this now. Collect on this device, or remove it.")
      : undefined,
  )}
  <Row
    title={nameOf(item)}
    detail={
      broken
        ? hasLocalDetail
          ? localDetail
          : undefined
        : target || hasLocalDetail
          ? rowDetail
          : detailOf(item)
    }
    error={
      broken &&
      (goneError ??
        [devices.length > 1 && broken.name, textOf(broken.trouble)].filter(Boolean).join(" · "))
    }
  >
    {#if offerOf(item)}
      <Button onclick={() => (approving = item)}>{t("Approve…")}</Button>
    {:else if item.notifies && source}
      <Button onclick={() => (adding = { source, replace: item })}>{t("Change…")}</Button>
    {:else if broken?.trouble.kind === "nobody" && here}
      <Button disabled={collectHere.busy} onclick={() => collectHere.run(item.id)}>
        {item.notifies ? t("Send from here") : t("Collect here")}
      </Button>
    {:else if hint}
      <Button
        onclick={() =>
          copy(
            t("Repair my Sowuu source {name}: {hint}", {
              name: nameOf(item),
              hint: hint.replaceAll("~/sowuu", status.data!.root),
            }),
          )
        }
      >
        {t("Copy for agent")}
      </Button>
    {:else if localLines.length > 0}
      <Button onclick={() => (revoking = { item, lines: localLines })}>{t("Take back")}</Button>
    {/if}
    <Menu label={t("More actions")} items={menuOf(item, hint ? localLines : [])}>
      <Ellipsis size={15} strokeWidth={1.6} />
    </Menu>
    <!-- While everything is paused, it says what happens afterwards. When the extension is off, nothing runs. -->
    <span class={["flex", isPaused && !isOff && "opacity-40"]}>
      <Switch
        checked={item.enabled && !isOff}
        disabled={isOff}
        label={t("Turned on")}
        onchange={(on) => turn.run(item.id, on)}
      />
    </span>
  </Row>
{/snippet}

{#snippet offered(byAgent: boolean)}
  {const found = $derived(offers.filter(([first]) => !!first!.setup === byAgent))}
  {const title = $derived(all.length > 0 ? t("Add more") : t("Nothing runs by itself yet"))}
  {#if found.length > 0}
    <Section
      title={byAgent ? t("Ask your agent") : title}
      hint={byAgent ? t("Copy a sentence, complete it, and give it to your agent.") : undefined}
    >
      <Rows>
        {#each found as items (`${items[0]!.extension} ${items[0]!.setup}`)}
          {const [source, ...others] = $derived(items as [Source, ...Source[]])}
          {const { extensionTitle, title, description, setup } = $derived(source)}
          {const isMany = $derived(others.length > 0)}
          <Row
            title={t(isMany ? extensionTitle : title)}
            detail={
              setup
                ? t(setup)
                : isMany
                  ? t("{name} and {n} more", { name: t(title), n: count(others.length) })
                  : description && !hasQuestion(source)
                    ? t(description)
                    : undefined
            }
          >
            {#if setup}
              <Button onclick={() => copy(t(setup))}>{t("Copy")}</Button>
            {:else}
              <Button disabled={subscribe.busy} onclick={() => add(items)}>
                {isMany ? t("Choose…") : t("Add")}
              </Button>
            {/if}
          </Row>
        {/each}
      </Rows>
    </Section>
  {/if}
{/snippet}

{#if subscriptions.data && sources.data && status.data}
  {#if isPaused}
    <AutomaticRuns status={status.data} />
  {:else if status.data.runsByItself}
    <Rows>
      <Row
        title={t("Automatic runs are on")}
        detail={t("You can stop all of this on all your devices. Saving and sync continue.")}
      >
        <Button
          aria-label={t("Pause automatic runs")}
          disabled={pauseAll.busy}
          onclick={pauseAll.run}
        >
          <Pause size={14} />{t("Pause automatic runs")}
        </Button>
      </Row>
    </Rows>
  {/if}
  {#if all.length === 0}{@render offered(false)}{/if}
  {#if all.length === 0 && offers.length === 0 && !hasMessages}
    <p class="text-muted">{t("Nothing runs by itself yet")}</p>
  {/if}

  {#each byRole(all) as { title, hint, items } (title)}
    {const isMessages = $derived(title === ROLES.message.title)}
    {#if (isMessages && hasMessages) || items.length > 0}
      <Section
        title={t(title)}
        hint={all.length + rules.length > 0 && (!isMessages || hasDeadlines) ? t(hint) : undefined}
      >
        {#snippet action()}
          {#if isMessages && notifiers.length > 0}
            <Button onclick={() => add(notifiers)}>{t("Add…")}</Button>
          {/if}
        {/snippet}
        <Rows>
          {#if isMessages}
            <Row
              title={t("On this computer")}
              detail={
                !hereOn
                  ? t("No reminders on this computer")
                  : isPaused
                    ? t("Goes on when you resume")
                    : window.sowuu.platform === "darwin"
                      ? t("On while Sowuu runs, even with the window closed")
                      : t("On while Sowuu is open")
              }
            >
              <span class={["flex", isPaused && "opacity-40"]}>
                <Switch
                  checked={hereOn}
                  label={t("Turned on")}
                  onchange={(on) => turnHere.run(on)}
                />
              </span>
            </Row>
          {/if}
          {#each items as item (item.id)}{@render row(item)}{/each}
          {#if isMessages}
            {#each listedRules as { path, on, now, why } (path)}
              {const sub = $derived(all.find((x) => notifyPath(x) === path))}
              {const kind = $derived(sub ? nameOf(sub) : kindName(path))}
              <Row
                title={t(
                  now
                    ? "Tell me right away · {kind}"
                    : on
                      ? "Always include {kind}"
                      : "Muted · {kind}",
                  { kind },
                )}
                detail={now ? why : undefined}
              >
                <Button
                  disabled={notify.busy}
                  onclick={() =>
                    notify.run(
                      now ? { target: path, on: true, now: false } : { target: path, on: !on },
                    )
                  }
                >
                  {now ? t("Turn off") : t("Undo")}
                </Button>
              </Row>
            {/each}
          {/if}
        </Rows>
      </Section>
    {/if}
  {/each}
  {#if all.length > 0}{@render offered(false)}{/if}
  {@render offered(true)}
{/if}

{#if configuring}
  <Configure extension={configuring} onclose={() => (configuring = null)} />
{/if}
{#if approving}
  <Approve item={approving} onclose={() => (approving = null)} />
{/if}
{#if removing}
  <RemoveSource item={removing} onclose={() => (removing = null)} />
{/if}
{#if revoking}
  {const turnsOff = $derived(
    revoking.item.enabled &&
      revoking.item.collectors.length === 1 &&
      revoking.item.collectors[0]!.here,
  )}
  <Dialog
    title={t("Take back permission for {name}?", { name: nameOf(revoking.item) })}
    onclose={() => (revoking = null)}
  >
    <p class="text-muted">
      {t(
        turnsOff
          ? "Future checks on this device will not use this until you allow it again, and this turns it off. What is already here stays."
          : "Future checks on this device will not use this until you allow it again. What is already here stays.",
      )}
    </p>
    <div class="mt-3 space-y-1 rounded bg-sunken px-3 py-2 font-mono text-small select-text">
      {#each revoking.lines as line (line)}
        <div class="[overflow-wrap:anywhere]">{line}</div>
      {/each}
    </div>
    <Problem text={revokeLocal.error} />
    <div class="mt-5 flex justify-end gap-2">
      <Button autofocus onclick={() => (revoking = null)}>{t("Cancel")}</Button>
      <Button
        kind="danger"
        disabled={revokeLocal.busy}
        onclick={() => revoking && revokeLocal.run(revoking.item.id)}
      >
        {t("Take back")}
      </Button>
    </div>
  </Dialog>
{/if}
{#if editing}
  {const { extension, notifies } = $derived(editing)}
  <!-- To change where messages go, somebody has to confirm one. -->
  <EditSource
    item={editing}
    params={(!notifies && sourceOf(editing)?.params) || {}}
    onclose={() => (editing = null)}
    onsaved={(on) => void complete(extension, on)}
  />
{/if}
{#if adding}
  {const { source, replace } = $derived(adding)}
  <AddSource
    {source}
    {devices}
    {replace}
    proposed={
      devices.length > 1
        ? askingFor(source.extension, source.id).devices.map((d) => d.id)
        : undefined
    }
    onclose={() => (adding = null)}
    onadded={(on) => void complete(source.extension, on)}
  />
{/if}
{#if choosing}
  <Dialog title={t(choosing[0]!.extensionTitle)} onclose={() => (choosing = null)}>
    <Rows>
      {#each choosing as source (`${source.extension}/${source.id}`)}
        <Row title={t(source.title)} detail={source.description && t(source.description)}>
          <Button disabled={subscribe.busy} onclick={() => add([source])}>{t("Add")}</Button>
        </Row>
      {/each}
    </Rows>
  </Dialog>
{/if}
