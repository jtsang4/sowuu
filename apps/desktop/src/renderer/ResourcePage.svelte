<script lang="ts">
  import { linkPath, pathOf } from "@sowuu/core/names";

  import { ArrowLeft, Copy, Ellipsis, Lock } from "@lucide/svelte";
  import type { Values } from "@sowuu/sdk";
  import { Button, Dialog, FieldsForm, IconButton, Markdown, Menu, t } from "@sowuu/ui";
  import type { MenuItem } from "@sowuu/ui";
  import Backlinks from "./Backlinks.svelte";
  import Conflict from "./Conflict.svelte";
  import ContentSource from "./ContentSource.svelte";
  import { call, live, Task } from "./core.svelte.ts";
  import Editor from "./Editor.svelte";
  import { extensionUi } from "./extensions.svelte.ts";
  import FilePage from "./FilePage.svelte";
  import Files from "./Files.svelte";
  import History from "./History.svelte";
  import { looked } from "./looked.svelte.ts";
  import { navigation } from "./navigation.svelte.ts";
  import Notified from "./Notified.svelte";
  import { forType, possible } from "./possible.ts";
  import Properties from "./Properties.svelte";
  import { tick, untrack } from "svelte";
  import { draftOf } from "./drafts.ts";
  import { remove } from "./remove.ts";
  import { checkPictures, type Pictures, markdownOf, type FullResource } from "./resource.ts";
  import { toast } from "./toasts.svelte.ts";
  import Viewer from "./Viewer.svelte";
  import WroteAbout from "./WroteAbout.svelte";

  const {
    resource,
    file,
    fileQuery,
  }: { resource: FullResource; file?: string; fileQuery?: string } = $props();
  const hidden = $derived(file !== undefined);
  const uri = $derived(resource.uri);
  $effect(() => looked.watch());
  let editing = $state(untrack(() => draftOf(resource.uri) !== null));
  let history = $derived((void file, false));
  let asking = $state<{ name: string; seen: string } | null>(null);

  const types = live("types");
  const type = $derived(forType(resource.type, types.data, (type) => type.id));
  const viewer = $derived(forType(resource.type, extensionUi.viewers, (viewer) => viewer.type));
  let broken = $state<string>();
  const ui = $derived(type && extensionUi.stateOf(type.extension));
  let pictures = $state<Pictures>("loading");
  const watch = checkPictures((state) => (pictures = state));
  const incomplete = $derived(
    broken === resource.revision || ui === "failed" || (type?.overview && pictures === "failed"),
  );
  const blocked = $derived(!!type?.overview && (pictures !== "ready" || !!resource.conflicted));
  const inertBody = $derived(blocked && !editing && !!viewer);
  const available = $derived(!incomplete && !blocked && ui === "complete" && !editing);
  const offered = $derived(
    available ? possible(type?.actions ?? {}, resource.meta, viewer?.actions) : [],
  );
  /** A note is added where the notes are, and all else from the header. */
  const actions = $derived(offered.filter(([name]) => name !== "note"));
  const note = $derived(offered.find(([name]) => name === "note")?.[1]);
  const asked = $derived(asking === null ? undefined : type?.actions[asking.name]);

  const act = new Task(async (action: string, seen: string, input?: Values) => {
    const result = await call("act", { target: uri, action, input, actor: "desktop", seen });
    asking = null;
    if (result.tentative) toast(t("Offline. Another device may have been first."));
    else if (result.message) toast(t(result.message));
  });
  const removal = new Task(async () => {
    const target = uri;
    await remove(target, () => navigation.open(target));
    navigation.close();
    await tick();
    document.getElementById("list")?.focus();
  });
  function leaveEditor() {
    editing = false;
    heading.focus();
  }
  const choose = (name: string) => {
    const seen = resource.revision;
    if (type?.actions[name]?.input) asking = { name, seen };
    else void act.run(name, seen);
  };
  const menu = $derived<MenuItem[]>([
    ...actions.slice(2).map(([name, { title }]) => ({ label: t(title), run: () => choose(name) })),
    ...(resource.kind === "authored"
      ? [{ label: t("Edit text"), run: () => (editing = true) }]
      : []),
    { label: t("Versions"), run: () => (history = true) },
    { label: t("Show files"), run: () => void window.sowuu.openPath(resource.dir) },
    { label: t("Delete"), danger: true, run: () => void removal.run() },
  ]);

  const about = live("about", () => ({
    things: [{ address: pathOf(uri) }],
    size: 30_000,
    limit: 0,
  }));
  /** These say more above than that they refer to this. */
  const isShown = $derived(new Set(about.data?.wrote.map((place) => place.uri)));
  const content = $derived(markdownOf(resource, !!type?.overview));
  let heading: HTMLElement;
  $effect(() => {
    // It can be open already when the user comes here from a search.
    if (navigation.arrived(uri)) heading.focus();
  });
  const trail = $derived((linkPath(uri) ?? uri).split("/"));
</script>

<main
  {hidden}
  class="min-w-0 flex-1 overflow-y-auto"
  data-shown={extensionUi.ready && !hidden ? uri : undefined}
>
  <header
    class="drag under-scroll sticky top-0 z-2 flex h-13 items-center justify-end gap-2 bg-paper px-4"
  >
    <IconButton
      label={t("Back to the list")}
      class="no-drag @3xl:hidden"
      onclick={() => navigation.close()}
    >
      <ArrowLeft size={16} strokeWidth={1.6} />
    </IconButton>
    <button
      type="button"
      title={t("Copy address")}
      aria-label={t("Copy address {address}", { address: trail.join("/") })}
      onclick={() => {
        void window.sowuu.copy(uri);
        toast(t("Address copied"));
      }}
      class="no-drag group data mr-auto flex h-7 min-w-0 items-center gap-1.5 rounded-[7px] px-2 text-faint transition-colors duration-120 hover:bg-hover hover:text-ink"
    >
      <span class="truncate">
        {#each trail as segment, i (i)}
          {#if i > 0}<span class="px-1 opacity-50">/</span>{/if}<bdi>{segment}</bdi>
        {/each}
      </span>
      <Copy
        size={11}
        aria-hidden="true"
        class="shrink-0 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"
      />
    </button>
    {#if resource.origin?.source}
      {const readOnlyNote = $derived(
        resource.origin.goneUpstream
          ? t("Read-only. It is gone at its source.")
          : t("Read-only. It is updated from its source."),
      )}
      <span
        role="img"
        aria-label={readOnlyNote}
        class="no-drag shrink-0 px-1 text-faint"
        title={readOnlyNote}
      >
        <Lock size={13} strokeWidth={1.6} aria-hidden="true" />
      </span>
    {/if}
    {#each actions.slice(0, 2) as [name, { title, description }] (name)}
      <Button
        title={description && t(description)}
        disabled={act.busy}
        onclick={() => choose(name)}
      >
        {t(title)}
      </Button>
    {/each}
    <Menu label={t("More")} items={menu}><Ellipsis size={16} strokeWidth={1.6} /></Menu>
  </header>
  <article class="enter mx-auto max-w-[46rem] px-6 pt-5 pb-20 @2xl:px-10">
    <h1
      bind:this={heading}
      {@attach looked.title(resource.revision)}
      tabindex="-1"
      title={resource.title}
      class={[
        "wide wrap-anywhere font-semibold text-balance outline-none select-text",
        !type?.overview && "line-clamp-3",
        resource.title.length > 60 ? "text-heading" : "text-title",
      ]}
    >
      {resource.title}
    </h1>
    {@render sourceStatus()}
    {#if resource.notified}
      <Notified notified={resource.notified} typeId={type?.id} class="mt-2" />
    {/if}
    <Properties
      {resource}
      drawn={!editing && broken !== resource.revision ? viewer?.fields : undefined}
    />
    {#each resource.conflicts as conflict (conflict.id)}
      <Conflict {uri} revision={resource.revision} {conflict} />
    {/each}
    <div
      class="mt-7"
      {@attach type?.overview ? watch : undefined}
      inert={inertBody}
      aria-hidden={inertBody}
    >
      {#if editing}
        <Editor {resource} onclose={leaveEditor} />
      {:else if viewer}
        {#key type?.overview && resource.revision}
          <Viewer
            {viewer}
            {resource}
            markdown={content}
            {type}
            {available}
            fallback={plain}
            onfailure={() => (broken = resource.revision)}
          />
        {/key}
      {:else}
        {@render plain()}
      {/if}
    </div>
    {#if incomplete}
      <p class="mt-3 text-warn">{t("Some details couldn’t be shown. Actions are unavailable.")}</p>
    {/if}
    <Files {resource} query={fileQuery} addNote={note && addNote} />
    {#if about.data}<WroteAbout {...about.data} />{/if}
    <Backlinks links={resource.backlinks.filter((link) => !isShown.has(link.uri))} />
  </article>
</main>

{#snippet plain()}
  {#if content.text.trim()}<Markdown {...content} complete={!!type?.overview} />{/if}
{/snippet}

{#snippet addNote()}
  <Button
    kind="ghost"
    class="-mx-2.5 mt-2"
    title={note?.description && t(note.description)}
    disabled={act.busy}
    onclick={() => choose("note")}
  >
    {t(note?.title ?? "")}
  </Button>
{/snippet}

{#if asked?.input && asking}
  {const { name, seen } = $derived(asking)}
  <Dialog title={t(asked.title)} onclose={() => (asking = null)}>
    <FieldsForm
      fields={asked.input}
      initial={
        name === "edit"
          ? { ...resource.meta, title: resource.title, description: resource.body.trim() }
          : undefined
      }
      submit={t("Save")}
      busy={act.busy || !available}
      error={act.error}
      onsubmit={(input) => available && act.run(name, seen, input)}
    />
  </Dialog>
{/if}
{#snippet sourceStatus()}
  {#if resource.gone}
    <p class="mt-2 font-medium text-muted">{t("Gone at its source")}</p>
  {/if}
  {#if resource.kind === "synced" && resource.origin?.source}<ContentSource {uri} />{/if}
{/snippet}

{#if file !== undefined}
  {#key file}
    <FilePage {resource} {file} {sourceStatus} onversions={() => (history = true)} />
  {/key}
{/if}
{#if history}
  <Dialog title={t("Versions")} onclose={() => (history = false)} wide>
    <History {resource} {file} ondone={() => (history = false)} />
  </Dialog>
{/if}
