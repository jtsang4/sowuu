<script lang="ts">
  import { ArrowLeft, Ellipsis, Search, Trash2 } from "@lucide/svelte";
  import { dateAt, dateOfType } from "@sowuu/core/dates";
  import type { FileMatch } from "@sowuu/core/search";
  import { isMoreMatches, matchedFile } from "./resource.ts";
  import type { ResourceSummary } from "@sowuu/sdk";
  import { Button, IconButton, longDay, Menu, t, Tabs } from "@sowuu/ui";
  import { tick } from "svelte";
  import Clear from "./Clear.svelte";
  import { call, live, Task } from "./core.svelte.ts";
  import Create from "./Create.svelte";
  import { sectionOf, shownDate } from "./dates.ts";
  import Entry from "./Entry.svelte";
  import Filters from "./Filters.svelte";
  import { grouping } from "./grouping.svelte.ts";
  import Groups from "./Groups.svelte";
  import { detailOf, deviceNames, kindNames } from "./kinds.svelte.ts";
  import { dayBefore } from "./moments.ts";
  import { navigation } from "./navigation.svelte.ts";
  import type { View } from "./navigation.svelte.ts";
  import { removeAll } from "./remove.ts";
  import { Selection } from "./selection.svelte.ts";
  import SelectionBar from "./SelectionBar.svelte";
  import { sidebarGroups } from "./sidebar.ts";

  const { view }: { view: View & { name: "browse" } } = $props();

  type Item = ResourceSummary & { matches?: FileMatch[]; moreMatches?: number; snippet?: string };
  const PAGE = 300;

  const words = $derived(view.query?.trim() ?? "");
  const where = $derived(view.where ?? {});
  const period = $derived({
    ...(view.from && { from: view.from }),
    ...(view.to && { to: view.to }),
  });
  /** What the list has, without the values of fields and its size. */
  const filter = $derived({ prefix: view.prefix, ...(words && { query: words }), ...period });
  const scope = $derived(JSON.stringify([filter, where]));
  /** Grows with "Show more" and starts again in another list. */
  let limit = $derived((void scope, PAGE));
  const selection = $derived((void scope, new Selection()));
  const dates = live("dates");
  /** The date that decides the order here. Without one, it is the last change. */
  const typeDate = $derived(dateAt(dates.data, view.prefix));
  const ordering = $derived(JSON.stringify(typeDate));
  const filters = live("filters", () => ({ ...filter, where }));
  const groups = $derived(filters.data?.groups ?? null);
  /** The group that is open. It is empty for what belongs to none. */
  const group = $derived(groups ? where[groups.field] : undefined);
  const isGrouped = $derived(grouping.isOn && groups !== null && group === undefined);
  const listed = live("list", () => {
    // It has another order when the type names another date.
    void ordering;
    return words || isGrouped ? null : { ...filter, where, limit };
  });
  const found = live("search", () =>
    words && !isGrouped ? { ...filter, query: words, where, limit } : null,
  );
  const coverage = live("unsearched", () => (words ? { prefix: view.prefix, limit: 1 } : null));
  const total = live("countOf", () => ({ ...filter, where }));
  const items = $derived<Item[] | undefined>(
    isGrouped ? undefined : words ? found.data : listed.data,
  );
  const nameOf = kindNames();
  const devices = deviceNames();
  const deviceOf = $derived(devices.matters() ? devices.nameOf : undefined);
  const places = live("groups");
  const status = live("status");
  const subscriptions = live("listSubscriptions");
  const knownTypes = live("knownTypes");
  const childLabel = $derived(
    view.prefix.split("/").length > 2
      ? sidebarGroups(
          places.data ?? [],
          status.data?.devices ?? [],
          subscriptions.data ?? [],
          knownTypes.data ?? [],
          t,
        )
          .flatMap((g) => g.children)
          .find((c) => c.prefix === view.prefix)?.label
      : undefined,
  );
  const place = $derived(
    view.prefix === ""
      ? t("Everything")
      : childLabel
        ? `${nameOf(view.prefix.split("/")[1]!)} / ${childLabel}`
        : nameOf(view.prefix.split("/").slice(1).join("/")),
  );
  /** A single day is the title. Today has a name in the filter already. */
  const day = $derived(
    view.from && view.from === view.to && view.to !== dayBefore(0) ? view.from : null,
  );
  const title = $derived(day ? longDay(Date.parse(`${day}T00:00`)) : place);
  let input: HTMLInputElement;

  const isWithin = (path: string) => `${path}/`.startsWith(`${view.prefix}/`);
  /** Whether a source brought in something here. It is about the whole place, not about a part of it. */
  const hasCollected = $derived(
    view.prefix !== "" &&
      scope === JSON.stringify([{ prefix: view.prefix }, {}]) &&
      places.data?.some(({ path, collected }) => collected > 0 && isWithin(path)),
  );
  /** The place that is asked about. */
  let clearing = $state<{ prefix: string; name: string } | null>(null);

  const periods = $derived.by(() => {
    const periods: { name: string; items: Item[] }[] = [];
    for (const item of items ?? []) {
      const name = words || day ? "" : sectionOf(item, typeDate);
      const last = periods.at(-1);
      if (last?.name === name) last.items.push(item);
      else periods.push({ name, items: [item] });
    }
    return periods;
  });

  /** It shows the focus of the list, if it is in there. */
  const selected = $derived(items?.some((item) => item.uri === view.uri));

  const select = (uri: string | null, file?: string, fileQuery?: string) =>
    navigation.go({ ...view, uri, file, fileQuery });
  function search(query: string) {
    goesToGroups = false;
    navigation.amend({ ...view, query: query || undefined });
  }
  /**
   * The arrow key can come before the answer to what was typed. That answer has the groups in another order, and a button
   * that is moved loses the focus.
   */
  let goesToGroups = $state(false);
  $effect(() => {
    if (!goesToGroups || !filters.answered) return;
    goesToGroups = false;
    if (document.activeElement === input)
      document.querySelector<HTMLElement>("#groups button")?.focus();
  });
  const order = () => items?.map(({ uri }) => uri) ?? [];

  function onclick(event: MouseEvent, { uri, matches }: Item, mark: boolean) {
    if (event.shiftKey) {
      if (selection.size === 0) selection.startAt(selected ? view.uri : uri);
      selection.extend(uri, order());
    } else if (mark) {
      selection.toggle(uri);
    } else if (event.metaKey || event.ctrlKey) {
      // What is open counts as chosen already.
      if (selection.size === 0 && selected && view.uri !== uri) selection.toggle(view.uri!);
      selection.toggle(uri);
    } else {
      selection.startAt(uri);
      select(uri, matchedFile(matches, event), isMoreMatches(event) ? words : undefined);
    }
  }
  async function openGroup(field: string, value: string) {
    navigation.go({ ...view, where: { ...where, [field]: value } });
    await tick();
    document.getElementById("list")?.focus();
  }
  async function leaveGroup(field: string) {
    const { [field]: _, ...others } = where;
    navigation.go({ ...view, where: others });
    await tick();
    document.querySelector<HTMLElement>("#groups button, #list")?.focus();
  }
  const addresses = () => call("addresses", { ...filter, where });
  const chooseAll = new Task(async () => selection.set(await addresses()));
  const removeChosen = new Task(() =>
    selection.handle(t("Deleting…"), total.data ?? 0, async (uris) => {
      if (view.uri && uris.includes(view.uri)) select(null);
      await removeAll(uris);
    }),
  );

  function onkeydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      if (selection.size > 0) selection.clear();
      else search("");
    }
    if (event.key === "ArrowDown" && isGrouped) {
      event.preventDefault();
      goesToGroups = true;
    }
    if (isGrouped) return;
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const at = items?.findIndex((item) => item.uri === view.uri) ?? -1;
    const next = items?.[Math.max(0, at + (event.key === "ArrowDown" ? 1 : -1))];
    if (!next) return;
    if (event.shiftKey) {
      if (selection.size === 0) selection.startAt(selected ? view.uri : next.uri);
      selection.extend(next.uri, order());
    }
    select(next.uri, matchedFile(next.matches));
    document.getElementById(next.uri)?.scrollIntoView({ block: "nearest" });
  }
  /** The keys that mean something else in the field for the search. */
  function onlistkeydown(event: KeyboardEvent) {
    if (event.key === " " && selected) selection.toggle(view.uri!);
    else if (event.key === "a" && (event.metaKey || event.ctrlKey)) void chooseAll.run();
    else return onkeydown(event);
    event.preventDefault();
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
    {#if view.uri}
      <h2 class="wide min-w-0 flex-1 truncate text-lead font-semibold">{title}</h2>
    {:else}
      <h1 class="wide min-w-0 flex-1 truncate text-lead font-semibold">{title}</h1>
    {/if}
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
    {#if filters.data && !filters.data.readOnly}<Create prefix={view.prefix} onopen={select} />{/if}
  </header>
  <label
    class="mx-4 mb-2 flex h-8 shrink-0 items-center gap-2 rounded-lg bg-sunken px-2.5 text-faint transition-shadow duration-120 focus-within:shadow-[inset_0_0_0_1.5px_var(--accent-fill)]"
  >
    <Search size={14} strokeWidth={1.6} class="shrink-0" />
    <input
      bind:this={input}
      bind:value={() => view.query ?? "", search}
      {onkeydown}
      placeholder={t("Search in {name}", { name: place })}
      aria-label={t("Search in {name}", { name: place })}
      class="w-full bg-transparent text-ink outline-none select-text placeholder:text-faint"
    />
  </label>
  {#if groups}
    {const { field, plural } = $derived(groups)}
    <div class="mx-4 mb-2 flex shrink-0">
      {#if group === undefined}
        <Tabs
          label={t("List view")}
          value={isGrouped ? "groups" : "all"}
          items={[
            ["all", t("All")],
            ["groups", t(plural)],
          ]}
          onchange={(value) => (grouping.isOn = value === "groups")}
        />
      {:else}
        <Button
          kind="ghost"
          class="max-w-full min-w-0 shrink! px-1.5!"
          title={t("Back to the list")}
          onclick={() => leaveGroup(field)}
        >
          <ArrowLeft size={14} strokeWidth={1.6} class="shrink-0" />
          <span class="truncate">{group || t("Other")}</span>
        </Button>
      {/if}
    </div>
  {/if}
  <Filters
    {filter}
    {where}
    offered={filters.data}
    onchange={(chosen) => navigation.amend({ ...view, ...chosen })}
  />
  {#if words && coverage.data?.indexing}
    <p class="mx-5 mb-2 text-small text-muted">
      {t("Still indexing files. Results may be incomplete.")}
    </p>
  {/if}
  {#if (total.data && !isGrouped) || selection.work}
    <div class="mb-1 shrink-0 pr-3 pl-5">
      <SelectionBar total={total.data ?? 0} {selection} {addresses}>
        <IconButton label={t("Delete")} disabled={removeChosen.busy} onclick={removeChosen.run}>
          <Trash2 size={14} strokeWidth={1.6} />
        </IconButton>
      </SelectionBar>
    </div>
  {/if}
  {#if isGrouped && groups}
    <Groups
      field={groups.field}
      label={t(groups.plural)}
      values={groups.values}
      onchoose={(value) => openGroup(groups.field, value)}
    />
  {:else}
    <div
      id="list"
      class={[
        "group/list min-h-0 flex-1 overflow-y-auto rounded-lg px-2 pb-3",
        selected ? "outline-none" : "focus-visible:-outline-offset-2",
      ]}
      tabindex="0"
      role="listbox"
      aria-activedescendant={view.uri}
      aria-label={t("Items")}
      aria-multiselectable="true"
      onkeydown={onlistkeydown}
    >
      {#each periods as { name, items: group }, i (`${i} ${name}`)}
        <div role="group" aria-label={name}>
          {#if name}
            {#if view.uri}
              <h3 class="sticky top-0 z-1 bg-paper px-3 pt-3 pb-1.5 text-small text-faint">
                {name}
              </h3>
            {:else}
              <h2 class="sticky top-0 z-1 bg-paper px-3 pt-3 pb-1.5 text-small text-faint">
                {name}
              </h2>
            {/if}
          {/if}
          {#each group as item (item.uri)}
            <Entry
              {item}
              date={shownDate(item, dateOfType(dates.data, item.type), typeDate && !words)}
              detail={detailOf(item, deviceOf)}
              {words}
              selected={item.uri === view.uri}
              checked={selection.size > 0 ? selection.has(item.uri) : null}
              onclick={(event, mark) => onclick(event, item, mark)}
            />
          {/each}
        </div>
      {/each}
      {#if items?.length === 0}
        <p class="px-3 py-8 text-center text-muted">{t("Nothing here")}</p>
      {/if}
      {#if items?.length === limit}
        <div class="p-3 text-center">
          <Button onclick={() => (limit += PAGE * 2)}>{t("Show more")}</Button>
        </div>
      {/if}
    </div>
  {/if}
</section>
{#if clearing}<Clear {...clearing} onclose={() => (clearing = null)} />{/if}
