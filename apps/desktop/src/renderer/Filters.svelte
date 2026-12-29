<!-- Narrows down a long list by time, and by the fields that its type names. -->
<script lang="ts">
  import type { Client } from "@sowuu/core/ipc";
  import { count, t } from "@sowuu/ui";
  import { deviceNames } from "./kinds.svelte.ts";
  import type { Conditions } from "./navigation.svelte.ts";

  interface Period {
    from?: string;
    to?: string;
  }
  interface Props {
    /** The list without the values of fields. */
    filter: { prefix: string; query?: string } & Period;
    where: Conditions;
    /** What the list can be narrowed down by. */
    offered: Pick<Awaited<ReturnType<Client["filters"]>>, "hasPeriod" | "fields"> | undefined;
    onchange: (chosen: Period & { where?: Conditions }) => void;
  }
  const { filter, where, offered, onchange }: Props = $props();
  const fields = $derived(offered?.fields ?? []);
  const devices = deviceNames();

  const label = (field: string) => t(field.charAt(0).toUpperCase() + field.slice(1));
  const lastPart = (value: string) => value.split(/[\\/]/).findLast(Boolean) ?? value;
  /** The end of a path is enough, unless two of them end the same. */
  function nameOf(field: string, value: string, all: { value: string }[]): string {
    if (field === "device") return devices.nameOf(value);
    const short = lastPart(value);
    return all.some((o) => o.value !== value && lastPart(o.value) === short) ? value : short;
  }
  function choose(field: string, value: string) {
    const { [field]: _, ...others } = where;
    onchange({ where: value ? { ...others, [field]: value } : others });
  }

  const hasPeriod = $derived(Boolean(filter.from ?? filter.to));
  /** The local date some days ago. */
  function dateBefore(days: number): string {
    const now = new Date();
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - days);
    const two = (n: number) => String(n).padStart(2, "0");
    return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
  }
  const PRESETS = [
    { name: "Today", days: 0 },
    { name: "Past 7 days", days: 6 },
    { name: "Past 30 days", days: 29 },
    { name: "Past 90 days", days: 89 },
    { name: "Past year", days: 364 },
  ];
  const CUSTOM = "custom";
  /** Whether the user wants to enter dates, before there are any. In another list this starts again. */
  let isEntering = $derived((void filter.prefix, false));
  const preset = $derived(
    filter.from && !filter.to ? PRESETS.find((p) => dateBefore(p.days) === filter.from) : undefined,
  );
  const time = $derived(
    isEntering || (hasPeriod && !preset) ? CUSTOM : preset ? String(preset.days) : "",
  );
  function chooseTime(value: string) {
    isEntering = value === CUSTOM;
    if (!isEntering)
      onchange({ from: value ? dateBefore(Number(value)) : undefined, to: undefined });
  }
</script>

{#if offered?.hasPeriod || hasPeriod || fields.length > 0}
  <div class="mx-4 mb-1.5 flex shrink-0 flex-wrap gap-1.5">
    {#if offered?.hasPeriod || hasPeriod}
      <select
        class={[
          "compact field",
          { wide: fields.length === 3 },
          time ? "text-accent" : "text-muted",
        ]}
        aria-label={t("Time")}
        value={time}
        onchange={(event) => chooseTime(event.currentTarget.value)}
      >
        <option value="">{t("Any time")}</option>
        {#each PRESETS as { name, days } (days)}
          <option value={String(days)}>{t(name)}</option>
        {/each}
        <option value={CUSTOM}>{t("From … to …")}</option>
      </select>
    {/if}
    {#each fields as { field, values } (field)}
      {const chosen = $derived(where[field] ?? "")}
      {const options = $derived(
        chosen && !values.some((o) => o.value === chosen)
          ? [...values, { value: chosen, count: 0 }]
          : values,
      )}
      <select
        class={[
          "compact field",
          { wide: fields.length === 3 },
          chosen ? "text-accent" : "text-muted",
        ]}
        aria-label={label(field)}
        title={chosen || label(field)}
        value={chosen}
        onchange={(event) => choose(field, event.currentTarget.value)}
      >
        <option value="">{label(field)}</option>
        {#each options as { value, count: n } (value)}
          <option {value}>{nameOf(field, value, options)} ({count(n)})</option>
        {/each}
      </select>
    {/each}
    {#if time === CUSTOM}
      <div class="flex w-full items-center gap-1.5 text-faint">
        <input
          type="date"
          class="compact date field"
          aria-label={t("First day")}
          max={filter.to}
          value={filter.from ?? ""}
          onchange={({ currentTarget: { value } }) =>
            onchange({ from: value || undefined, to: filter.to })
          }
        />
        –
        <input
          type="date"
          class="compact date field"
          aria-label={t("Last day")}
          min={filter.from}
          value={filter.to ?? ""}
          onchange={({ currentTarget: { value } }) =>
            onchange({ from: filter.from, to: value || undefined })
          }
        />
      </div>
    {/if}
  </div>
{/if}

<style>
  .compact {
    min-width: 0;
    height: 26px;
    flex: 1 1 30%;
    padding: 0 22px 0 9px;
    background-position: right 7px center;
    background-size: 10px;
    font-size: 12px;
    text-overflow: ellipsis;
  }
  .wide {
    flex-basis: 40%;
  }
  .date {
    padding-right: 6px;
  }
</style>
