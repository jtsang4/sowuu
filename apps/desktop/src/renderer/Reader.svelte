<script lang="ts">
  import { live } from "./core.svelte.ts";
  import { t } from "@sowuu/ui";
  import ResourcePage from "./ResourcePage.svelte";

  const { uri, file, fileQuery }: { uri: string | null; file?: string; fileQuery?: string } =
    $props();
  const resource = live("read", () => (uri === null ? null : { uri }));
</script>

{#if resource.data}
  <ResourcePage resource={resource.data} {file} {fileQuery} />
{:else}
  <main
    data-shown={resource.data === null ? "" : undefined}
    class={[
      "drag min-w-0 flex-1 items-center justify-center text-faint @3xl:flex",
      uri === null ? "hidden" : "flex",
    ]}
  >
    {#if uri === null}
      {t("Choose something to read")}
    {:else if resource.data === null}
      {t("This no longer exists")}
    {/if}
  </main>
{/if}
