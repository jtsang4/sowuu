<script lang="ts">
  import { live } from "./core.svelte.ts";
  import { t } from "@sowuu/ui";
  import FilePage from "./FilePage.svelte";
  import ResourcePage from "./ResourcePage.svelte";

  const { uri, file }: { uri: string | null; file?: string } = $props();
  const resource = live("read", () => (uri === null ? null : { uri }));
</script>

{#if resource.data}
  <!-- It stays while one of its files is shown, so that the way back leads to the same place in its list. -->
  <ResourcePage resource={resource.data} hidden={file !== undefined} />
  {#if file !== undefined}
    {#key file}
      <FilePage resource={resource.data} {file} />
    {/key}
  {/if}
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
