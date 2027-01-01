<script lang="ts">
  import { INDEX, pathOf, SAID } from "@sowuu/core/names";
  import { foldSearch } from "@sowuu/core/search";
  import type { FileMatch } from "@sowuu/core/search";
  import type { Snippet } from "svelte";
  import { FileText, Image, Search } from "@lucide/svelte";
  import { Button, count, fileSize, isImage, t } from "@sowuu/ui";
  import { live } from "./core.svelte.ts";
  import Highlight from "./Highlight.svelte";
  import { near } from "./kinds.svelte.ts";
  import { addressOf } from "./links.ts";
  import Note from "./Note.svelte";
  import type { FullResource } from "./resource.ts";

  interface Props {
    resource: FullResource;
    /** Only what is in this directory. */
    dir?: string;
    /** Initial search words, e.g. when opened from "N more in this folder". */
    query?: string;
    addNote?: Snippet;
  }
  interface FileRow {
    key: string;
    path: string;
    size?: number;
    snippet?: string;
    conflict?: boolean;
    similar?: boolean;
    method?: FileMatch["method"];
  }
  const { resource, dir, query = "", addNote }: Props = $props();
  const inside = $derived(dir === undefined ? "" : `${dir}/`);
  /** Who wrote which words of the page is for programs. */
  const isForPrograms = (path: string) => resource.kind === "synced" && path === SAID;
  const files = $derived(
    resource.files.filter(
      ({ path }) => path !== INDEX && path.startsWith(inside) && !isForPrograms(path),
    ),
  );
  const FEW = 8;
  const notes = $derived.by(() => {
    const added = dir === undefined ? files.filter((f) => /^notes\/.*\.md$/.test(f.path)) : [];
    return added.length <= FEW ? added : [];
  });
  const others = $derived.by(() => {
    const shown = new Set(notes);
    return files.filter((f) => !shown.has(f));
  });
  const conflicted = $derived(new Set(resource.conflicts.flatMap((c) => c.files)));

  const FOUND = 30;
  const MORE = 200;
  // Not `resource.uri` itself, because the resource is new after every change.
  const uri = $derived(resource.uri);
  let limit = $derived((void uri, FEW));
  let wanted = $derived((void uri, query));
  const searchWords = $derived(wanted.trim());
  const searched = live("search", () =>
    searchWords ? { query: searchWords, prefix: pathOf(uri), limit: 1, fileLimit: 0 } : null,
  );
  /** Content and filename matches from the index, plus filename matches for skipped or binary files. */
  const found = $derived.by<FileRow[]>(() => {
    const words = foldSearch(wanted).split(/\s+/).filter(Boolean);
    if (words.length === 0) return others.map((f) => ({ key: f.path, path: f.path, size: f.size }));
    const sizeByPath = new Map(files.map((f) => [f.path, f.size]));
    const rows: FileRow[] = [];
    const seen = new Set<string>();
    for (const match of searched.data?.[0]?.matches ?? []) {
      const target = match.conflict ? match.path.split("/").slice(2).join("/") : match.path;
      if (target === INDEX || !target.startsWith(inside)) continue;
      rows.push({
        key: match.path,
        path: target,
        size: sizeByPath.get(target),
        snippet: match.snippet,
        conflict: match.conflict,
        similar: match.similar,
        method: match.method,
      });
      seen.add(target);
    }
    const byName = files
      .filter(
        ({ path }) => !seen.has(path) && words.every((word) => foldSearch(path).includes(word)),
      )
      .sort((a, b) => a.path.length - b.path.length);
    for (const file of byName) rows.push({ key: file.path, path: file.path, size: file.size });
    return rows;
  });
  const shown = $derived(searchWords ? Math.max(limit, FOUND) : limit);
  const split = (path: string): [string, string] => {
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
            <a class="data text-accent hover:underline" href={addressOf(uri, path)}>{path}</a>
            <Note {resource} file={path} />
          </li>
        {/each}
      </ol>
    {/if}
    {@render addNote?.()}
  </section>
{/if}
{#if others.length > 0 || searchWords}
  <section class="mt-12">
    <h2 class="mb-1.5 text-small text-faint">
      {t("Files")}{#if others.length > FEW}
        <span class="ml-1.5 tabular-nums">{count(others.length)}</span>
      {/if}
    </h2>
    {#if others.length > FEW || searchWords}
      <label
        class="my-2 flex h-8 items-center gap-2 rounded-lg bg-sunken px-2.5 text-faint transition-shadow duration-120 focus-within:shadow-[inset_0_0_0_1.5px_var(--accent-fill)]"
      >
        <Search size={14} strokeWidth={1.6} class="shrink-0" />
        <input
          bind:value={wanted}
          placeholder={t("Search files")}
          aria-label={t("Search files")}
          class="w-full bg-transparent text-ink outline-none select-text placeholder:text-faint"
        />
      </label>
    {/if}
    {#each found.slice(0, shown) as item (item.key)}
      {const [where, name] = $derived(split(item.path))}
      <a
        href={addressOf(resource.uri, item.path)}
        title={item.path}
        aria-label={item.path}
        class={[
          "-mx-2.5 flex w-[calc(100%+20px)] gap-2.5 rounded-lg px-2.5 text-left transition-colors duration-120 hover:bg-hover",
          item.snippet ? "items-start py-1.5" : "h-8 items-center",
        ]}
      >
        <span class={["text-faint", item.snippet && "mt-0.5"]}>
          {#if isImage(item.path)}
            <Image size={14} strokeWidth={1.6} />
          {:else}
            <FileText size={14} strokeWidth={1.6} />
          {/if}
        </span>
        <span class="min-w-0 flex-1">
          <span class="flex min-w-0 items-center gap-2">
            <span class="flex min-w-0 flex-1 font-mono text-small">
              {#if item.conflict}
                <span class="mr-1.5 shrink-0 font-sans font-medium text-warn">
                  {t("Other version")}
                </span>
              {/if}
              {#if item.similar}
                <span class="mr-1.5 shrink-0 font-sans text-faint">{t("Similar")}</span>
              {/if}
              {#if item.method === "recognised"}
                <span
                  class="mr-1.5 shrink-0 font-sans font-medium text-warn"
                  title={t("Recognised from a picture. Check amounts and dates in the original.")}
                >
                  {t("OCR")}
                </span>
              {/if}
              {#if searchWords}
                <span class="truncate text-faint">
                  <Highlight text={where} words={searchWords} />
                </span><span class="max-w-full shrink-0 truncate">
                  <Highlight text={name} words={searchWords} />
                </span>
              {:else}
                <span class="truncate text-faint">{where}</span><span
                  class="max-w-full shrink-0 truncate"
                >
                  {name}
                </span>
              {/if}
            </span>
            {#if conflicted.has(item.path) && !item.conflict}
              <span class="shrink-0 text-small font-medium text-warn">{t("Two versions")}</span>
            {/if}
            {#if item.size !== undefined}
              <span class="data shrink-0 text-faint">{fileSize(item.size)}</span>
            {/if}
          </span>
          {#if item.snippet}
            <span class="mt-0.5 block truncate text-small text-muted">
              <Highlight text={near(item.snippet, searchWords)} words={searchWords} />
            </span>
          {/if}
        </span>
      </a>
    {:else}
      {#if !searchWords || searched.answered}
        <p class="py-3 text-muted">{t("No matching files")}</p>
      {/if}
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
