<script lang="ts">
  import { Button, t } from "@sowuu/ui";
  import Compare from "./Compare.svelte";
  import { call, Task } from "./core.svelte.ts";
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
  const device = $derived(conflict.device);
</script>

<section
  class="mt-6 rounded-xl bg-warn-soft p-4 shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--warn)_25%,transparent)]"
>
  <h2 class="font-semibold text-warn">
    {t("{device} changed this at the same time", { device })}
  </h2>
  <p class="mt-0.5 text-muted">
    {t("Both versions were kept. Choose one, or merge the files yourself and delete the copy.")}
  </p>
  {#each conflict.files as file (file)}
    <Compare {uri} {revision} conflict={conflict.id} {file} />
  {/each}
  <div class="mt-3.5 flex flex-wrap gap-2">
    <Button disabled={resolve.busy} onclick={() => resolve.run("current")}>
      {t("Keep the current version")}
    </Button>
    <Button disabled={resolve.busy} onclick={() => resolve.run("copy")}>
      {t("Use the version from {device}", { device })}
    </Button>
    <Button kind="ghost" onclick={() => void window.sowuu.openPath(conflict.dir)}>
      {t("Show files")}
    </Button>
  </div>
</section>
