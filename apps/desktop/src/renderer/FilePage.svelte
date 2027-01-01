<!-- One file of a resource, to read it and to bring it back by itself. -->
<script lang="ts">
  import { ArrowLeft, Ellipsis } from "@lucide/svelte";
  import { ago, Button, Code, count, Dialog, fileSize, IconButton } from "@sowuu/ui";
  import { exactTime, isImage, Markdown, Menu, t } from "@sowuu/ui";
  import Conflict from "./Conflict.svelte";
  import { call, live, Task } from "./core.svelte.ts";
  import Files from "./Files.svelte";
  import History from "./History.svelte";
  import { addressOf, linksIn } from "./links.ts";
  import { navigation } from "./navigation.svelte.ts";
  import { baseName, type FullResource, kindOfFile } from "./resource.ts";
  import { toast } from "./toasts.svelte.ts";

  const { resource, file }: { resource: FullResource; file: string } = $props();
  const uri = $derived(resource.uri);
  const now = live("readFile", () => ({ uri, file }));
  const gone = $derived(now.data && "gone" in now.data ? now.data.gone : undefined);
  /** What a file that is gone was at last. */
  const last = live("readFile", () => (gone ? { uri, file, revision: gone.revision } : null));
  const shown = $derived(gone ? last.data : now.data);
  const isDir = $derived(
    now.data === null && resource.files.some((f) => f.path.startsWith(`${file}/`)),
  );
  const isMissing = $derived(now.data === null && !isDir);

  const devices = live("devices");
  const lastChange = $derived(now.data?.changed);
  const details = $derived(
    lastChange && !gone
      ? [
          t("Changed {time}", { time: exactTime(lastChange.time) }),
          lastChange.actor,
          devices.data?.find((d) => d.id === lastChange.device)?.name,
          shown?.size != null && fileSize(shown.size),
        ].filter(Boolean)
      : [],
  );

  const name = $derived(baseName(file));
  const isMarkdown = $derived(/\.(md|markdown|mdx)$/i.test(file));
  const isProse = $derived(
    /\.(txt|text|log|org|rst|adoc|srt|vtt)$/i.test(file) || !name.includes("."),
  );
  const title = $derived(isMarkdown ? name.replace(/\.[^.]*$/, "") : name);
  const FIRST = 100_000;
  let all = $state(false);
  const text = $derived(shown && "text" in shown ? shown.text.replaceAll("\r\n", "\n") : null);
  const cut = $derived(text !== null && !all && text.length > FIRST ? text.slice(0, FIRST) : text);
  const parts = $derived.by(() => {
    if (text === null || !isMarkdown) return null;
    const [, head, body = text] = /^---\n([\s\S]*?)\n---(?:\n|$)([\s\S]*)$/.exec(text) ?? [];
    // The name stands above the text, so the same heading is not shown again.
    const [line, heading] = /^\s*#[ \t]+(.+?)[ \t#]*(?:\n|$)/.exec(body) ?? [];
    return { head, body: line && heading === title ? body.slice(line.length) : body };
  });
  const links = $derived(linksIn(uri, resource.files, file));
  const conflicts = $derived(resource.conflicts.filter((c) => c.files.includes(file)));
  /** The directories around the file, each with its address. */
  const trail = $derived(
    file
      .split("/")
      .slice(0, -1)
      .map((segment, i, dirs) => ({ segment, path: dirs.slice(0, i + 1).join("/") })),
  );

  let history = $state(false);
  let heading: HTMLElement;
  $effect(() => {
    if (navigation.arrived(uri, file)) heading.focus();
  });
  const bringBack = new Task(async (revision: string) => {
    await call("restoreFile", { uri, file, revision, base: now.data?.revision, actor: "desktop" });
    toast(t("{file} is back", { file: name }));
  });
  const download = new Task(() => call("fetch", { uri }));
  const showInFolder = () => void window.sowuu.openPath(`${resource.dir}/${file}`);
  const address = $derived(addressOf(uri, file));
</script>

<main
  class="min-w-0 flex-1 overflow-y-auto"
  data-shown={now.data === undefined ? undefined : address}
>
  <header
    class="drag under-scroll sticky top-0 z-2 flex h-13 items-center justify-end gap-2 bg-paper px-4"
  >
    <IconButton
      label={t("Back to {name}", { name: resource.title })}
      class="no-drag"
      onclick={() => navigation.open(uri)}
    >
      <ArrowLeft size={16} strokeWidth={1.6} />
    </IconButton>
    <nav
      aria-label={t("Where this file is")}
      class="no-drag mr-auto flex min-w-0 items-center gap-1.5 text-muted"
    >
      <a href={uri} class="truncate rounded hover:text-ink">{resource.title}</a>
      {#each trail as { segment, path } (path)}
        <span class="text-faint">/</span>
        <a href={addressOf(uri, path)} class="truncate rounded hover:text-ink">{segment}</a>
      {/each}
    </nav>
    {#if now.data}
      <Button onclick={() => (history = true)}>{t("Versions")}</Button>
    {/if}
    <Menu
      label={t("More")}
      items={[
        { label: t("Show in folder"), run: showInFolder },
        {
          label: t("Copy address"),
          run: () => {
            void window.sowuu.copy(address);
            toast(t("Address copied"));
          },
        },
      ]}
    >
      <Ellipsis size={16} strokeWidth={1.6} />
    </Menu>
  </header>
  <article class="enter mx-auto max-w-[46rem] px-6 pt-5 pb-20 @2xl:px-10">
    <h1
      bind:this={heading}
      tabindex="-1"
      title={file}
      class={[
        "wide line-clamp-3 font-semibold wrap-anywhere outline-none select-text",
        title.length > 60 ? "text-heading" : "text-title",
      ]}
    >
      {title}
    </h1>
    {#if details.length > 0}
      <p class="data mt-2 text-faint" title={lastChange && ago(lastChange.time)}>
        {details.join(" · ")}
      </p>
    {/if}
    {#if gone}
      <section class="mt-6 rounded-xl bg-sunken p-4 shadow-[inset_0_0_0_1px_var(--line)]">
        {#if gone.to !== undefined}
          <p>
            {t("This file was moved. It is here now:")}
            <a
              href={addressOf(uri, gone.to)}
              class="font-mono text-small text-accent hover:underline"
            >
              {gone.to}
            </a>
          </p>
        {:else}
          <p>
            {t("This file was deleted {time}. Below is what it was before.", {
              time: ago(gone.time),
            })}
          </p>
          {#if resource.kind === "authored"}
            <Button
              kind="primary"
              class="mt-3"
              disabled={bringBack.busy}
              onclick={() => bringBack.run(gone.revision)}
            >
              {t("Bring back this file")}
            </Button>
          {/if}
        {/if}
      </section>
    {/if}
    {#each conflicts as conflict (conflict.id)}
      <Conflict {uri} revision={resource.revision} {conflict} />
    {/each}
    <div class="mt-7">
      {#if isMissing}
        <p class="text-muted">{t("There is no file {file} here", { file })}</p>
      {:else if shown && "onDisk" in shown && shown.onDisk && isImage(file)}
        <div class="prose">
          <!-- With the hash, because the browser keeps what it has loaded from an address. -->
          <img
            src="{addressOf(uri.replace('sowuu:', 'sowuu-file:'), file)}?{shown.hash}"
            alt={name}
          />
        </div>
      {:else if parts}
        {#if parts.head}
          <div class="prose mb-6"><Code text={parts.head} language="yaml" /></div>
        {/if}
        {#if parts.body.trim()}<Markdown text={parts.body} {uri} {links} />{/if}
      {:else if text !== null && cut !== null}
        <div class={["prose", isProse && "whitespace-pre-wrap"]}>
          {#if isProse}{cut}{:else}<Code text={cut} language={name.split(".").at(-1)} />{/if}
        </div>
        {#if cut.length < text.length}
          <Button class="mt-4" onclick={() => (all = true)}>
            {t("Show the rest ({n} characters)", { n: count(text.length - cut.length) })}
          </Button>
        {/if}
      {:else if shown && "why" in shown}
        <p>{kindOfFile(file)}</p>
        <p class="mt-1 text-muted">
          {#if shown.why === "missing"}
            {t("Its content is not on this device.")}
          {:else if gone}
            {t("Sowuu cannot show this kind of file.")}
          {:else if shown.why === "large"}
            {t("It is too long to show here. Open it with another app, from its folder.")}
          {:else}
            {t("Sowuu cannot show this kind of file. Open it with another app, from its folder.")}
          {/if}
        </p>
        {#if shown.why === "missing"}
          {#if !gone}
            <Button class="mt-3" disabled={download.busy} onclick={download.run}>
              {download.busy ? t("Downloading…") : t("Download")}
            </Button>
          {/if}
        {:else if !gone}
          <Button class="mt-3" onclick={showInFolder}>{t("Show in folder")}</Button>
        {/if}
      {/if}
    </div>
    {#if isDir}<Files {resource} dir={file} />{/if}
  </article>
</main>

{#if history}
  <Dialog title={t("Versions")} onclose={() => (history = false)} wide>
    <History {resource} {file} ondone={() => (history = false)} />
  </Dialog>
{/if}
