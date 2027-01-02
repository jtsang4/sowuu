<script lang="ts">
  import { linkPath } from "@sowuu/core/names";

  import { Glyph, t } from "@sowuu/ui";
  import type { FullResource } from "./resource.ts";

  const { links }: { links: FullResource["backlinks"] } = $props();
</script>

{#if links.length > 0}
  <section class="mt-12">
    <h2 class="mb-1.5 text-small text-faint">{t("Referred to by")}</h2>
    {#each links as link (link.uri)}
      <a
        href={link.uri}
        class="flex min-h-8 items-center gap-2.5 rounded-lg px-2.5 py-1 transition-colors duration-120 hover:bg-hover"
      >
        <span class="text-muted"><Glyph kind={linkPath(link.uri)?.split("/")[1] ?? ""} /></span>
        <span class="truncate">{link.title}</span>
        {#if link.gone}
          <span class="text-small whitespace-nowrap text-muted">{t("Gone at its source")}</span>
        {/if}
      </a>
    {/each}
  </section>
{/if}
