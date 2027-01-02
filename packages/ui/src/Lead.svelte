<!-- A link inside a resource. It also says when it leads nowhere, or when several places have its name. -->
<script lang="ts">
  import type { Snippet } from "svelte";
  import { t } from "./i18n.svelte.ts";
  import type { Place } from "./links.ts";

  const { places, children }: { places: Place[]; children: Snippet } = $props();
</script>

{#if places.length === 1}
  <a href={places[0]?.href}>{@render children()}</a>
{:else}
  {@render children()}<small>
    &nbsp;({#each places as { href, label }, i (href)}
      {i > 0 ? " · " : ""}<a {href}>{label}</a>
    {:else}
      {t("not found")}
    {/each})
  </small>
{/if}
