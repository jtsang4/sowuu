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
    /** The last choice, which asks for a new one. `run` gives its address, or nothing when the user gave up. */
    create?: { label: string; run: () => Promise<string | undefined> };
  }
  const { of = "", value, required = false, onchange, create }: Props = $props();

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
    const options = (found ?? []).map(({ uri, dir, title, meta: { status } }) => ({
      uri,
      label: namesakes.get(title)!.length > 1 ? `${title} (${dir.split("/").at(-1)})` : title,
      finished: FINISHED.find((name) => name === status),
    }));
    options.sort((a, b) => a.label.localeCompare(b.label, locale));
    return Map.groupBy(options, ({ finished }) => finished);
  });
  /** It can be deleted, or not be on this device yet. It stays until somebody chooses another one. */
  const isUnknown = $derived(value !== "" && !found?.some(({ uri }) => uri === value));

  /** Not an address, so it cannot be the value of anything. */
  const NEW = "new";
  async function choose(select: HTMLSelectElement) {
    if (select.value !== NEW || !create) {
      onchange(select.value);
      return;
    }
    // The choice stays as it was until the new one exists.
    select.value = value;
    const uri = await create.run();
    if (!uri) return;
    // The new one is chosen with its title, not with its address.
    found = await content.list(of);
    onchange(uri);
  }
</script>

{#snippet list(options: { uri: string; label: string }[] = [])}
  {#each options as { uri, label } (uri)}
    <option value={uri}>{label}</option>
  {/each}
{/snippet}

<select class="field" {required} {value} onchange={(event) => void choose(event.currentTarget)}>
  <option value="">{found?.length === 0 && !create ? t("Nothing to choose yet") : ""}</option>
  {#if isUnknown}<option {value}>{found ? t("Deleted or not here yet") : ""}</option>{/if}
  {@render list(groups.get(undefined))}
  {#each FINISHED.filter((status) => groups.has(status)) as status (status)}
    <optgroup label={t(STATUS_NAME[status]!)}>{@render list(groups.get(status))}</optgroup>
  {/each}
  {#if create}
    {#if found?.length}<hr />{/if}
    <option value={NEW}>{create.label}</option>
  {/if}
</select>
