<script lang="ts">
  import { dateOf, isActiveForDate, isOverdue, isToday } from "@sowuu/core/dates";
  import type { TypeInfo } from "@sowuu/core/extensions/protocol";
  import { isStatus, STATUS_NAME, StatusMark, t } from "@sowuu/ui";
  import { deviceNames } from "./kinds.svelte.ts";
  import PropertyValue from "./PropertyValue.svelte";
  import type { FullResource } from "./resource.ts";

  const { resource, type }: { resource: FullResource; type?: TypeInfo } = $props();
  const devices = deviceNames();
  const HIDDEN = new Set(["title", "type", "uri"]);
  const entries = $derived(
    Object.entries(resource.meta).filter(
      ([key, value]) => !HIDDEN.has(key) && value !== null && value !== "",
    ),
  );
  const label = (key: string) => t(key.charAt(0).toUpperCase() + key.slice(1));
  const typeDate = $derived(type?.date);
  const parsedDate = $derived(dateOf(resource.meta, typeDate));
  const overdue = $derived(isOverdue(resource.meta, typeDate));
  const dueToday = $derived(
    typeDate !== undefined &&
      parsedDate !== null &&
      !overdue &&
      isActiveForDate(resource.meta, typeDate) &&
      isToday(parsedDate),
  );
</script>

{#if entries.length > 0}
  <dl class="mt-5 flex flex-wrap gap-x-8 gap-y-3 border-y border-line py-3.5">
    {#each entries as [key, value] (key)}
      <div class="min-w-0">
        <dt class="text-small text-faint">{label(key)}</dt>
        <dd class="mt-0.5 flex min-w-0 items-center gap-1.5 truncate select-text">
          {#if key === "status" && isStatus(value)}<StatusMark status={value} size={14} />{/if}
          {#if key === "device" && typeof value === "string"}
            {devices.nameOf(value)}
          {:else if key === typeDate?.field && overdue}
            <span class="font-medium text-danger"><PropertyValue {value} /> · {t("Overdue")}</span>
          {:else if key === typeDate?.field && dueToday}
            <span class="font-medium"><PropertyValue {value} /> · {t("Today")}</span>
          {:else}
            <PropertyValue
              value={key === "status" && isStatus(value) ? (STATUS_NAME[value] ?? value) : value}
            />
          {/if}
        </dd>
      </div>
    {/each}
  </dl>
{/if}
