<script lang="ts">
  import { INDEX } from "@sowuu/core/names";
  import { Button, exactTime, t } from "@sowuu/ui";
  import Compare from "./Compare.svelte";
  import { call, live, Task } from "./core.svelte.ts";
  import type { FullResource } from "./resource.ts";

  interface Props {
    uri: string;
    revision: string;
    conflict: FullResource["conflicts"][number];
  }
  const { uri, revision, conflict }: Props = $props();
  const resolve = new Task((use: "current" | "copy") =>
    call("resolve", { uri, conflict: conflict.id, use, actor: "desktop" }),
  );
  const download = new Task(() => call("fetch", { uri }));
  const unshown = $derived(conflict.unshown ?? []);
  const devices = live("devices", () => ({}));
  const device = $derived(
    devices.data?.find(({ slug, id }) => slug === conflict.device || id === conflict.device)
      ?.name ?? conflict.device,
  );
  const titles = $derived<[string, string]>([
    t("Current version"),
    [device, conflict.time && exactTime(conflict.time)].filter(Boolean).join(" · "),
  ]);
  /** With several files, the buttons stand below all of them. */
  const single = $derived(conflict.files.length === 1);
  const singleFile = $derived(single && conflict.files[0] !== INDEX ? conflict.files[0] : null);
</script>

{#snippet choose(side: number)}
  <Button disabled={resolve.busy} onclick={() => resolve.run(side === 0 ? "current" : "copy")}>
    {side === 0 ? t("Keep the current version") : t("Use the version from {device}", { device })}
  </Button>
{/snippet}

<section class="mt-6 rounded-xl bg-warn-soft p-4 shadow-[inset_0_0_0_1px_var(--warn-line)]">
  <h2 class="font-semibold text-warn">
    {singleFile
      ? t("{device} changed {file} at the same time", { device, file: singleFile })
      : t("{device} changed this at the same time", { device })}
  </h2>
  <p class="mt-0.5 text-muted">
    {#if conflict.needsDownload}
      {t("Download the missing files before choosing a version.")}
    {:else if unshown.length === conflict.files.length}
      {t("This device couldn’t show the copy. You can resolve it on another device.")}
    {:else if unshown.length}
      {t(
        "Merge the files you can see and delete the copy. Files you couldn’t see will stay in conflict.",
      )}
    {:else}
      {t("Both versions were kept. Choose one, or merge the files yourself and delete the copy.")}
    {/if}
  </p>
  {#each conflict.files as file (file)}
    {#if unshown.includes(file)}
      <p class="mt-3 text-small wrap-anywhere">{t("Not shown on this device: {file}", { file })}</p>
    {:else}
      <Compare
        {uri}
        {revision}
        conflict={conflict.id}
        {file}
        showFile={file !== INDEX || !single}
        {titles}
        action={single ? choose : undefined}
      />
    {/if}
  {/each}
  <div class="mt-3.5 flex flex-wrap gap-2">
    {#if conflict.needsDownload}
      <Button disabled={download.busy} onclick={download.run}>
        {download.busy ? t("Downloading…") : t("Download")}
      </Button>
    {:else if !single && !unshown.length}
      {@render choose(0)}{@render choose(1)}
    {/if}
    {#if unshown.length < conflict.files.length}
      <Button
        kind="ghost"
        class={single ? "-ml-2.5" : undefined}
        onclick={() => void window.sowuu.openPath(conflict.dir)}
      >
        {t("Show files")}
      </Button>
    {/if}
  </div>
</section>
