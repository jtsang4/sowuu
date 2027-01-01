<script lang="ts">
  import type { Snippet } from "svelte";
  import { FileText, Image, Search } from "@lucide/svelte";
  import { Button, count, fileSize, isImage, t } from "@sowuu/ui";
  import { addressOf, linksIn } from "./links.ts";
  import Note from "./Note.svelte";
  import type { FullResource } from "./resource.ts";

  interface Props {
    resource: FullResource;
    /** Only what is in this directory. */
    dir?: string;
    addNote?: Snippet;
  }
  const { resource, dir, addNote }: Props = $props();
  const inside = $derived(dir === undefined ? "" : `${dir}/`);
  const files = $derived(
    resource.files.filter((f) => f.path !== "index.md" && f.path.startsWith(inside)),
  );
  const notes = $derived(
    dir === undefined ? files.filter((f) => /^notes\/.*\.md$/.test(f.path)) : [],
  );
  const others = $derived.by(() => {
    const shown = new Set(notes);
    return files.filter((f) => !shown.has(f));
  });

  const FEW = 8;
  const FOUND = 30;
  const MORE = 200;
  // Not `resource.uri` itself, because the resource is new after every change.
  const uri = $derived(resource.uri);
  let limit = $derived((void uri, FEW));
  let wanted = $derived((void uri, ""));
  /** The shortest name first, because it has the least besides what was typed. */
  const found = $derived.by(() => {
    const words = wanted.toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length === 0) return others;
    return others
      .filter(({ path }) => words.every((word) => path.toLowerCase().includes(word)))
      .sort((a, b) => a.path.length - b.path.length);
  });
  const shown = $derived(wanted.trim() ? Math.max(limit, FOUND) : limit);
  const split = (path: string) => {
    const at = path.lastIndexOf("/") + 1;
    return [path.slice(inside.length, at), path.slice(at)];
  };
</script>

{#if notes.length > 0 || addNote}
  <section class={notes.length > 0 ? "mt-12" : "mt-6"}>
    {#if notes.length > 0}
      <h2 class="mb-3 text-small text-faint">{t("Added notes")}</h2>
      <ol class="space-y-3">
        {#each notes as { path } (path)}
        <li>
          <Note
            authored={resource.kind === "authored"}
            uri={resource.uri}
            revision={resource.revision}
            file={path}
            links={linksIn(resource.uri, resource.files, path)}
          />
        </li>
        {/each}
      </ol>
    {/if}
    {@render addNote?.()}
  </section>
{/if}
{#if others.length > 0}
  <section class="mt-12">
    <h2 class="mb-1.5 text-small text-faint">
      {t("Files")}{#if others.length > FEW}
        <span class="ml-1.5 tabular-nums">{count(others.length)}</span>
      {/if}
    </h2>
    {#if others.length > FEW}
      <label
        class="my-2 flex h-8 items-center gap-2 rounded-lg bg-sunken px-2.5 text-faint transition-shadow duration-120 focus-within:shadow-[inset_0_0_0_1.5px_var(--accent-fill)]"
      >
        <Search size={14} strokeWidth={1.6} class="shrink-0" />
        <input
          bind:value={wanted}
          placeholder={t("Find a file by its name")}
          aria-label={t("Find a file by its name")}
          class="w-full bg-transparent text-ink outline-none select-text placeholder:text-faint"
        />
      </label>
    {/if}
    {#each found.slice(0, shown) as { path, size } (path)}
      {const [where, name] = $derived(split(path))}
      <a
        href={addressOf(resource.uri, path)}
        title={path}
        aria-label={path}
        class="-mx-2.5 flex h-8 w-[calc(100%+20px)] items-center gap-2.5 rounded-lg px-2.5 text-left transition-colors duration-120 hover:bg-hover"
      >
        <span class="text-faint">
          {#if isImage(path)}
            <Image size={14} strokeWidth={1.6} />
          {:else}
            <FileText size={14} strokeWidth={1.6} />
          {/if}
        </span>
        <span class="flex min-w-0 flex-1 font-mono text-small">
          <span class="truncate text-faint">{where}</span><span
            class="max-w-full shrink-0 truncate"
          >
            {name}
          </span>
        </span>
        <span class="data text-faint">{fileSize(size)}</span>
      </a>
    {:else}
      <p class="py-3 text-muted">{t("No file has this name")}</p>
    {/each}
    {#if found.length > shown}
      <Button kind="ghost" class="-mx-2.5 mt-1" onclick={() => (limit = shown + MORE)}>
        {found.length > shown + MORE
          ? t("Show more")
          : t("Show all {n} files", { n: count(found.length) })}
      </Button>
    {/if}
  </section>
{/if}
