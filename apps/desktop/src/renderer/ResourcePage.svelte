<script lang="ts">
  import { ArrowLeft, Copy, Ellipsis, Lock } from "@lucide/svelte";
  import { matches } from "@sowuu/core/dates";
  import { inactive } from "@sowuu/core/messages";
  import type { Values } from "@sowuu/sdk";
  import { Button, Dialog, FieldsForm, IconButton, Markdown, Menu, t } from "@sowuu/ui";
  import type { MenuItem } from "@sowuu/ui";
  import Backlinks from "./Backlinks.svelte";
  import Conflict from "./Conflict.svelte";
  import { call, live, Task } from "./core.svelte.ts";
  import Editor from "./Editor.svelte";
  import { extensionUi } from "./extensions.svelte.ts";
  import Files from "./Files.svelte";
  import History from "./History.svelte";
  import Mounted from "./Mounted.svelte";
  import { navigation } from "./navigation.svelte.ts";
  import Properties from "./Properties.svelte";
  import { tick, untrack } from "svelte";
  import { draftOf } from "./drafts.ts";
  import { remove } from "./remove.ts";
  import type { FullResource } from "./resource.ts";
  import { toast } from "./toasts.svelte.ts";
  import { textOf } from "./troubles.ts";

  const { resource }: { resource: FullResource } = $props();
  const uri = $derived(resource.uri);
  let editing = $state(untrack(() => draftOf(resource.uri) !== null));
  let history = $state(false);
  let asking = $state<string | null>(null);

  const isA = (id: string) => resource.type === id || resource.type.startsWith(`${id}/`);
  const types = live("types");
  const outdated = live("outdated", () => (resource.kind === "synced" ? { uris: [uri] } : null));
  const type = $derived(types.data?.find((x) => isA(x.id)));
  const viewer = $derived(extensionUi.viewers.find((v) => isA(v.type)));
  /** What makes sense in the present state. A field that is not set rules nothing out. */
  const possible = $derived(
    Object.entries(type?.actions ?? {}).filter(([, { when = {} }]) => matches(resource.meta, when)),
  );
  /** A note is added where the notes are, and all else from the header. */
  const actions = $derived(possible.filter(([name]) => name !== "note"));
  const note = $derived(possible.find(([name]) => name === "note")?.[1]);
  const asked = $derived(asking === null ? undefined : type?.actions[asking]);

  const act = new Task(async (action: string, input?: Values) => {
    const result = await call("act", { target: uri, action, input, actor: "desktop" });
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
    if (type?.actions[name]?.input) asking = name;
    else void act.run(name);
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

  // The title stands above the text, so the heading it came from is not shown again.
  const text = $derived.by(() => {
    const [line, heading] = /^\s*#[ \t]+(.+?)[ \t#]*(?:\n|$)/.exec(resource.body) ?? [];
    return line && heading === resource.title ? resource.body.slice(line.length) : resource.body;
  });
  let heading: HTMLElement;
  $effect(() => {
    // It can be open already when the user comes here from a search.
    if (navigation.arrived(uri)) heading.focus();
  });
  const trail = $derived(uri.slice("sowuu://".length).split("/"));
</script>

<main class="min-w-0 flex-1 overflow-y-auto" data-shown={extensionUi.ready ? uri : undefined}>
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
      onclick={() => {
        void window.sowuu.copy(uri);
        toast(t("Address copied"));
      }}
      class="no-drag group data mr-auto flex h-7 min-w-0 items-center gap-1.5 rounded-[7px] px-2 text-faint transition-colors duration-120 hover:bg-hover hover:text-ink"
    >
      <span class="truncate">
        {#each trail as segment, i (i)}
          {#if i > 0}<span class="px-1 opacity-50">/</span>{/if}{segment}
        {/each}
      </span>
      <Copy size={11} class="shrink-0 opacity-0 group-hover:opacity-100" />
    </button>
    {#if resource.origin?.source}
      <span
        class="no-drag shrink-0 px-1 text-faint"
        title={
          resource.origin.goneUpstream
            ? t("Read-only. It is gone at its source.")
            : t("Read-only. It is updated from its source.")
        }
      >
        <Lock size={13} strokeWidth={1.6} />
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
      tabindex="-1"
      title={resource.title}
      class={[
        "wide line-clamp-3 font-semibold text-balance outline-none select-text",
        resource.title.length > 60 ? "text-heading" : "text-title",
      ]}
    >
      {resource.title}
    </h1>
    {#if resource.gone}
      <p class="mt-2 font-medium text-muted">{t("Gone at its source")}</p>
    {/if}
    {#each resource.kind === "synced" ? (outdated.data ?? []) : [] as source (source.title)}
      {const why = $derived(textOf(source))}
      <p class="mt-2 text-muted select-text">
        {#if !inactive(source.kind)}{t("May be old.")}{/if}
        {source.device === null
          ? t("{title}: {text}", { title: t(source.title), text: why })
          : t("{title} on {device}: {text}", {
              title: t(source.title),
              device: source.device,
              text: why,
            })}
      </p>
    {/each}
    <Properties {resource} />
    {#each resource.conflicts as conflict (conflict.id)}
      <Conflict {uri} revision={resource.revision} {conflict} />
    {/each}
    <div class="mt-7">
      {#if editing}
        <Editor {resource} onclose={leaveEditor} />
      {:else if viewer}
        <Mounted mount={viewer.mount} props={{ host: viewer.host, resource }} fallback={plain} />
      {:else}
        {@render plain()}
      {/if}
    </div>
    <Files {resource} addNote={note && addNote} />
    <Backlinks links={resource.backlinks} />
  </article>
</main>

{#snippet plain()}
  {#if text.trim()}<Markdown {text} {uri} />{/if}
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
  <Dialog title={t(asked.title)} onclose={() => (asking = null)}>
    <FieldsForm
      fields={asked.input}
      initial={
        asking === "edit"
          ? { ...resource.meta, title: resource.title, description: resource.body.trim() }
          : undefined
      }
      submit={t("Save")}
      busy={act.busy}
      error={act.error}
      onsubmit={(input) => act.run(asking as string, input)}
    />
  </Dialog>
{/if}
{#if history}
  <Dialog title={t("Versions")} onclose={() => (history = false)} wide>
    <History {uri} ondone={() => (history = false)} />
  </Dialog>
{/if}
