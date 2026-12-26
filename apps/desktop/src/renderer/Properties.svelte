<script lang="ts">
  import { isStatus, STATUS_NAME, StatusMark, t } from "@sowuu/ui";
  import PropertyValue from "./PropertyValue.svelte";
  import type { FullResource } from "./resource.ts";

  const { resource }: { resource: FullResource } = $props();
  const HIDDEN = new Set(["title", "type", "uri"]);
  const entries = $derived(
    Object.entries(resource.meta).filter(
      ([key, value]) => !HIDDEN.has(key) && value !== null && value !== "",
    ),
  );
  const label = (key: string) => t(key.charAt(0).toUpperCase() + key.slice(1));
</script>

{#if entries.length > 0 || resource.origin?.source}
  <dl class="mt-5 flex flex-wrap gap-x-9 gap-y-3 border-y border-line py-3.5">
    {#each entries as [key, value] (key)}
      <div class="min-w-0">
        <dt class="text-small text-faint">{label(key)}</dt>
        <dd class="mt-0.5 flex min-w-0 items-center gap-1.5 truncate select-text">
          {#if key === "status" && isStatus(value)}<StatusMark status={value} size={14} />{/if}
          <PropertyValue
            value={key === "status" && isStatus(value) ? (STATUS_NAME[value] ?? value) : value}
          />
        </dd>
      </div>
    {/each}
    {#if resource.origin?.source}
      <div>
        <dt class="text-small text-faint">{t("Source")}</dt>
        <dd class="mt-0.5">
          {resource.origin.goneUpstream
            ? t("No longer exists at the source")
            : t("Pulled, read-only")}
        </dd>
      </div>
    {/if}
  </dl>
{/if}
