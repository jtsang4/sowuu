<!-- Chooses content of one type by its title. The value is its address, which nobody has to see. -->
<script lang="ts">
  import type { ResourceSummary } from "@sowuu/sdk";
  import { useContent } from "./content.ts";
  import { locale, t } from "./i18n.svelte.ts";
  import { STATUS_NAME } from "./kinds.ts";

  interface Props {
    /** The type of the content, or everything. */
    of?: string;
    value: string;
    required?: boolean;
    onchange: (uri: string) => void;
  }
  const { of = "", value, required = false, onchange }: Props = $props();

  const content = useContent();
  /** `null` until the first answer. */
  let found = $state.raw<ResourceSummary[] | null>(null);
  $effect(() => {
    const type = of;
    let stopped = false;
    const load = async () => {
      const list = await content.list(type);
      if (!stopped) found = list;
    };
    void load();
    const stop = content.onChange(type, () => void load());
    return () => {
      stopped = true;
      stop();
    };
  });

  /** These come last, each under its own heading. */
  const FINISHED = ["done", "canceled", "archived"];
  const groups = $derived.by(() => {
    const namesakes = Map.groupBy(found ?? [], ({ title }) => title);
    const options = (found ?? []).map(({ uri, title, meta: { status } }) => ({
      uri,
      label: namesakes.get(title)!.length > 1 ? `${title} (${uri.split("/").at(-1)})` : title,
      finished: FINISHED.find((name) => name === status),
    }));
    options.sort((a, b) => a.label.localeCompare(b.label, locale));
    return Map.groupBy(options, ({ finished }) => finished);
  });
  /** It can be deleted, or not be on this device yet. It stays until somebody chooses another one. */
  const isUnknown = $derived(value !== "" && !found?.some(({ uri }) => uri === value));
</script>

{#snippet list(options: { uri: string; label: string }[] = [])}
  {#each options as { uri, label } (uri)}
    <option value={uri}>{label}</option>
  {/each}
{/snippet}

<select class="field" {required} {value} onchange={(event) => onchange(event.currentTarget.value)}>
  <option value="">{found?.length === 0 ? t("Nothing to choose yet") : ""}</option>
  {#if isUnknown}<option {value}>{found ? value : ""}</option>{/if}
  {@render list(groups.get(undefined))}
  {#each FINISHED.filter((status) => groups.has(status)) as status (status)}
    <optgroup label={t(STATUS_NAME[status]!)}>{@render list(groups.get(status))}</optgroup>
  {/each}
</select>
