<script lang="ts">
  import { t } from "@sowuu/ui";
  import { extensionUi } from "./extensions.svelte.ts";
  import Mounted from "./Mounted.svelte";

  const { id }: { id: string } = $props();
  const page = $derived(extensionUi.pages.find((p) => p.id === id));
  const given = $derived(page && { host: page.host });
</script>

<main
  class="flex min-w-0 flex-1 flex-col"
  data-shown={page?.id ?? (extensionUi.ready ? "" : undefined)}
  data-pages={extensionUi.pages.map((p) => p.id).join(", ")}
>
  <div class="drag h-10 shrink-0"></div>
  {#if page && given}
    <h1 class="wide enter px-6 @2xl:px-10 pb-5 text-title font-semibold">{t(page.title)}</h1>
    <div class="flex min-h-0 flex-1 flex-col overflow-auto px-6 @2xl:px-10 pb-8">
      {#key page}<Mounted mount={page.mount} props={given} />{/key}
    </div>
  {/if}
</main>
