<script lang="ts">
  import { Ellipsis, Search } from "@lucide/svelte";
  import type { ResourceSummary } from "@sowuu/sdk";
  import { Button, longDay, Menu, monthName, t } from "@sowuu/ui";
  import Clear from "./Clear.svelte";
  import { live } from "./core.svelte.ts";
  import Create from "./Create.svelte";
  import Entry from "./Entry.svelte";
  import { detailOf, deviceNames, kindNames } from "./kinds.svelte.ts";
  import { navigation } from "./navigation.svelte.ts";
  import type { View } from "./navigation.svelte.ts";

  const { view }: { view: View & { name: "browse" } } = $props();

  type Item = ResourceSummary & { snippet?: string };
  const PAGE = 300;

  let query = $state("");
  /** Grows with "Show more" and starts again in another list. */
  let limit = $derived((void view.prefix, PAGE));
  const words = $derived(query.trim());
  const listed = live("list", () =>
    words
      ? null
      : { prefix: view.prefix, limit, ...(view.day && { from: view.day, to: view.day }) },
  );
  const found = live("search", () =>
    words ? { query: words, prefix: view.prefix, limit: 100 } : null,
  );
  const items = $derived<Item[] | undefined>(words ? found.data : listed.data);
  const nameOf = kindNames();
  const devices = deviceNames();
  const deviceOf = $derived(devices.matters() ? devices.nameOf : undefined);
  const place = $derived(
    view.prefix === "" ? t("Everything") : nameOf(view.prefix.split("/").slice(1).join("/")),
  );
  const title = $derived(view.day ? longDay(Date.parse(`${view.day}T00:00`)) : place);
  let input: HTMLInputElement;

  const groups = live("groups");
  const isWithin = (path: string) => `${path}/`.startsWith(`${view.prefix}/`);
  /** Whether a source brought in something here. */
  const hasCollected = $derived(
    view.prefix !== "" &&
      !view.day &&
      groups.data?.some(({ path, collected }) => collected > 0 && isWithin(path)),
  );
  /** The place that is asked about. */
  let clearing = $state<{ prefix: string; name: string } | null>(null);

  const DAY = 86_400_000;
  const midnight = new Date().setHours(0, 0, 0, 0);
  function period(ms: number): string {
    if (ms >= midnight) return t("Today");
    if (ms >= midnight - DAY) return t("Yesterday");
    if (ms >= midnight - 6 * DAY) return t("Past week");
    return monthName(ms);
  }
  const periods = $derived.by(() => {
    const groups: { name: string; items: Item[] }[] = [];
    for (const item of items ?? []) {
      const name = words || view.day ? "" : period(item.updated);
      const last = groups.at(-1);
      if (last?.name === name) last.items.push(item);
      else groups.push({ name, items: [item] });
    }
    return groups;
  });

  /** It shows the focus of the list, if it is in there. */
  const selected = $derived(items?.some((item) => item.uri === view.uri));

  const select = (uri: string) => navigation.go({ ...view, uri });
  function onkeydown(event: KeyboardEvent) {
    if (event.key === "Escape") query = "";
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const at = items?.findIndex((item) => item.uri === view.uri) ?? -1;
    const next = items?.[Math.max(0, at + (event.key === "ArrowDown" ? 1 : -1))];
    if (!next) return;
    select(next.uri);
    document.getElementById(next.uri)?.scrollIntoView({ block: "nearest" });
  }
</script>

<svelte:window
  onkeydown={(event) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "f") input.select();
  }}
/>

<!-- In a narrow window there is room for the list or for what was chosen, not for both. -->
<section
  class={[
    "w-full shrink-0 flex-col border-line @3xl:flex @3xl:w-72 @3xl:border-r @4xl:w-[21.5rem]",
    view.uri ? "hidden" : "flex",
  ]}
>
  <header class="drag flex shrink-0 items-center gap-2 px-5 pt-4 pb-2.5">
    <h1 class="wide min-w-0 flex-1 truncate text-lead font-semibold">{title}</h1>
    {#if hasCollected}
      <Menu
        label={t("Actions for {name}", { name: place })}
        items={[
          {
            label: t("Delete collected content…"),
            danger: true,
            run: () => (clearing = { prefix: view.prefix, name: place }),
          },
        ]}
      >
        <Ellipsis size={16} strokeWidth={1.6} />
      </Menu>
    {/if}
    <Create prefix={view.prefix} onopen={select} />
  </header>
  <label
    class="mx-4 mb-2 flex h-8 shrink-0 items-center gap-2 rounded-lg bg-sunken px-2.5 text-faint transition-shadow duration-120 focus-within:shadow-[inset_0_0_0_1.5px_var(--accent-fill)]"
  >
    <Search size={14} strokeWidth={1.6} class="shrink-0" />
    <input
      bind:this={input}
      bind:value={query}
      {onkeydown}
      placeholder={t("Search in {name}", { name: place })}
      aria-label={t("Search in {name}", { name: place })}
      class="w-full bg-transparent text-ink outline-none select-text placeholder:text-faint"
    />
  </label>
  <div
    id="list"
    class={[
      "group/list min-h-0 flex-1 overflow-y-auto rounded-lg px-2 pb-3",
      selected ? "outline-none" : "focus-visible:-outline-offset-2",
    ]}
    tabindex="0"
    role="listbox"
    aria-activedescendant={view.uri}
    aria-label={t("Resources")}
    {onkeydown}
  >
    {#each periods as { name, items: group } (name)}
      <div role="group" aria-label={name}>
        {#if name}
          <h2 class="sticky top-0 z-1 bg-paper px-3 pt-3 pb-1.5 text-small text-faint">{name}</h2>
        {/if}
        {#each group as item (item.uri)}
          <Entry
            {item}
            detail={detailOf(item, deviceOf)}
            {words}
            selected={item.uri === view.uri}
            onclick={() => select(item.uri)}
          />
        {/each}
      </div>
    {/each}
    {#if items?.length === 0}
      <p class="px-3 py-8 text-center text-muted">{t("Nothing here")}</p>
    {/if}
    {#if !words && items?.length === limit}
      <div class="p-3 text-center">
        <Button onclick={() => (limit += PAGE * 2)}>{t("Show more")}</Button>
      </div>
    {/if}
  </div>
</section>
{#if clearing}<Clear {...clearing} onclose={() => (clearing = null)} />{/if}
