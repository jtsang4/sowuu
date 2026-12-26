<script lang="ts">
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
  const devices = live("devices", () => ({}));
  const device = $derived(
    devices.data?.find(({ slug }) => slug === conflict.device)?.name ?? conflict.device,
  );
  const titles = $derived<[string, string]>([
    t("Current version"),
    [device, conflict.time && exactTime(conflict.time)].filter(Boolean).join(" · "),
  ]);
  /** With several files, the buttons stand below all of them. */
  const single = $derived(conflict.files.length === 1);
</script>

{#snippet choose(side: number)}
  <Button disabled={resolve.busy} onclick={() => resolve.run(side === 0 ? "current" : "copy")}>
    {side === 0 ? t("Keep the current version") : t("Use the version from {device}", { device })}
  </Button>
{/snippet}

<section class="mt-6 rounded-xl bg-warn-soft p-4 shadow-[inset_0_0_0_1px_var(--warn-line)]">
  <h2 class="font-semibold text-warn">
    {t("{device} changed this at the same time", { device })}
  </h2>
  <p class="mt-0.5 text-muted">
    {t("Both versions were kept. Choose one, or merge the files yourself and delete the copy.")}
  </p>
  {#each conflict.files as file (file)}
    <Compare
      {uri}
      {revision}
      conflict={conflict.id}
      {file}
      {titles}
      action={single ? choose : undefined}
    />
  {/each}
  <div class="mt-3.5 flex flex-wrap gap-2">
    {#if !single}{@render choose(0)}{@render choose(1)}{/if}
    <Button
      kind="ghost"
      class={single ? "-ml-2.5" : undefined}
      onclick={() => void window.sowuu.openPath(conflict.dir)}
    >
      {t("Show files")}
    </Button>
  </div>
</section>
