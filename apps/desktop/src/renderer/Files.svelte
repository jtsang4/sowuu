<script lang="ts">
  import { FileText, Image } from "@lucide/svelte";
  import type { Snippet } from "svelte";
  import { Button, count, fileSize, t } from "@sowuu/ui";
  import Note from "./Note.svelte";
  import { isImage } from "./resource.ts";
  import type { FullResource } from "./resource.ts";

  /** `addNote` comes after the notes, or where they would be. */
  const { resource, addNote }: { resource: FullResource; addNote?: Snippet } = $props();
  const files = $derived(resource.files.filter((f) => f.path !== "index.md"));
  const notes = $derived(files.filter((f) => /^notes\/.*\.md$/.test(f.path)));
  const others = $derived(files.filter((f) => !notes.includes(f)));
  const FEW = 8;
  let hasAll = $derived((void resource.uri, false));
</script>

{#if notes.length > 0 || addNote}
  <section class={notes.length > 0 ? "mt-12" : "mt-6"}>
    {#if notes.length > 0}
      <h2 class="mb-3 text-small text-faint">{t("Added notes")}</h2>
      <ol class="space-y-3">
        {#each notes as { path } (path)}
          <li><Note uri={resource.uri} revision={resource.revision} file={path} /></li>
        {/each}
      </ol>
    {/if}
    {@render addNote?.()}
  </section>
{/if}
{#if others.length > 0}
  <section class="mt-12">
    <h2 class="mb-1.5 text-small text-faint">{t("Files")}</h2>
    {#each hasAll ? others : others.slice(0, FEW) as { path, size } (path)}
      <button
        type="button"
        onclick={() => void window.sowuu.openPath(`${resource.dir}/${path}`)}
        class="-mx-2.5 flex h-8 w-[calc(100%+20px)] items-center gap-2.5 rounded-lg px-2.5 text-left transition-colors duration-120 hover:bg-hover"
      >
        <span class="text-faint">
          {#if isImage(path)}
            <Image size={14} strokeWidth={1.6} />
          {:else}
            <FileText size={14} strokeWidth={1.6} />
          {/if}
        </span>
        <span class="min-w-0 flex-1 truncate font-mono text-small">{path}</span>
        <span class="data text-faint">{fileSize(size)}</span>
      </button>
    {/each}
    {#if !hasAll && others.length > FEW}
      <Button kind="ghost" class="-mx-2.5 mt-1" onclick={() => (hasAll = true)}>
        {t("Show all {n} files", { n: count(others.length) })}
      </Button>
    {/if}
  </section>
{/if}
