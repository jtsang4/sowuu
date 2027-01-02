<!-- Narrows down a long list by time, and by the fields that its type names. -->
<script lang="ts">
  import { fieldName } from "./dates.ts";
  import type { Client } from "@sowuu/core/ipc";
  import { count, t } from "@sowuu/ui";
  import { deviceNames } from "./kinds.svelte.ts";
  import { dayBefore, PERIODS } from "./moments.ts";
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
  const CUSTOM = "custom";
  /** Whether the user wants to enter dates, before there are any. In another list this starts again. */
  let isEntering = $derived((void filter.prefix, false));
  const preset = $derived(
    filter.from && filter.to === dayBefore(0)
      ? PERIODS.find((p) => dayBefore(p.before) === filter.from)
      : undefined,
  );
  const time = $derived(
    isEntering || (hasPeriod && !preset) ? CUSTOM : preset ? String(preset.before) : "",
  );
  function chooseTime(value: string) {
    isEntering = value === CUSTOM;
    if (isEntering) return;
    // A date can be ahead, such as that of a deadline, and is not in the past days then.
    onchange(
      value
        ? { from: dayBefore(Number(value)), to: dayBefore(0) }
        : { from: undefined, to: undefined },
    );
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
        {#each PERIODS as { name, before } (before)}
          <option value={String(before)}>{t(name)}</option>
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
        aria-label={fieldName(field)}
        title={chosen || fieldName(field)}
        value={chosen}
        onchange={(event) => choose(field, event.currentTarget.value)}
      >
        <option value="">{fieldName(field)}</option>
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
