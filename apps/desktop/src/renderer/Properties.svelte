<script lang="ts">
  import { dateOfType, standingOf } from "@sowuu/core/dates";
  import type { Json } from "@sowuu/sdk";
  import { isStatus, now, STATUS_NAME, StatusMark, t } from "@sowuu/ui";
  import { live } from "./core.svelte.ts";
  import { fieldName } from "./dates.ts";
  import { deviceNames } from "./kinds.svelte.ts";
  import PropertyValue from "./PropertyValue.svelte";
  import type { FullResource } from "./resource.ts";

  const { resource, drawn = [] }: { resource: FullResource; drawn?: readonly string[] } = $props();
  const devices = deviceNames();
  const HIDDEN = new Set(["title", "type", "uri", "relation"]);
  /** Fields of a field are for programs. Who wants to see them opens the file. */
  const isObject = (value: Json) => typeof value === "object" && !Array.isArray(value);
  const entries = $derived(
    Object.entries(resource.meta).filter(
      ([key, value]) =>
        !HIDDEN.has(key) &&
        !drawn.includes(key) &&
        value !== null &&
        value !== "" &&
        !isObject(value),
    ),
  );
  const dates = live("dates");
  const typeDate = $derived(dateOfType(dates.data, resource.type));
  const isOverdue = $derived(
    typeDate !== undefined && standingOf(resource.meta, typeDate, now()).state === "overdue",
  );
</script>

{#if entries.length > 0}
  <dl class="mt-5 flex flex-wrap gap-x-8 gap-y-3 border-y border-line py-3.5">
    {#each entries as [key, value] (key)}
      <div class="min-w-0">
        <dt class="text-small text-faint">{fieldName(key)}</dt>
        <dd
          class={[
            "mt-0.5 flex min-w-0 items-center gap-1.5 truncate select-text",
            isOverdue && key === typeDate?.field && "font-medium text-danger",
          ]}
        >
          {#if isOverdue && key === typeDate?.field}{t("Overdue")} ·{/if}
          {#if key === "status" && isStatus(value)}<StatusMark status={value} size={14} />{/if}
          {#if key === "device" && typeof value === "string"}
            {devices.nameOf(value)}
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
