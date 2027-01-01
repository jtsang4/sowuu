<!-- Search over everything, from anywhere. Without words it offers places to go. -->
<script lang="ts">
  import type { FileMatch } from "@sowuu/core/search";
  import { Search } from "@lucide/svelte";
  import { typeForName } from "@sowuu/core/dates";
  import { Glyph, t } from "@sowuu/ui";
  import { live } from "./core.svelte.ts";
  import { shownDateOf } from "./dates.ts";
  import type { ShownDate } from "./dates.ts";
  import { extensionUi } from "./extensions.svelte.ts";
  import { detailOf, deviceNames } from "./kinds.svelte.ts";
  import Highlight from "./Highlight.svelte";
  import Matches from "./Matches.svelte";
  import { navigation } from "./navigation.svelte.ts";
  import type { View } from "./navigation.svelte.ts";

  const { onclose }: { onclose: () => void } = $props();

  const LIMIT = 30;
  let query = $state("");
  const words = $derived(query.trim());
  /** The chosen row. Typing starts again at the first. */
  let at = $derived((void words, 0));
  let dialog: HTMLDialogElement;

  const setting = (section: (View & { name: "settings" })["section"], name: string) => ({
    icon: "other",
    title: `${t("Settings")}: ${t(name)}`,
    view: { name: "settings", section } satisfies View,
  });
  const places = $derived<{ icon: string; title: string; view: View }[]>([
    { icon: "home", title: t("Overview"), view: { name: "home" } },
    ...extensionUi.pages.map((page) => ({
      icon: page.id,
      title: t(page.title),
      view: { name: "page", id: page.id } satisfies View,
    })),
    { icon: "everything", title: t("Everything"), view: { name: "browse", prefix: "", uri: null } },
    setting("general", "General"),
    setting("sources", "Sources"),
    setting("extensions", "Extensions"),
    setting("sync", "Sync"),
    setting("device", "This device"),
  ]);
  const devices = deviceNames();
  const deviceOf = $derived(devices.matters() ? devices.nameOf : undefined);
  const types = live("types");
  const found = live("search", () => (words ? { query: words, limit: LIMIT } : null));
  /** Whether there can be more than the last row, which then leads to all of them. */
  const isCut = $derived(words !== "" && found.data?.length === LIMIT);
  const size = $derived(words ? (found.data?.length ?? 0) + (isCut ? 1 : 0) : places.length);

  /** The event of the browser comes later. Until then, the keys that open it again would close it. */
  function close() {
    dialog.close();
    onclose();
  }
  function choose(index: number) {
    const place = places[index];
    const resource = found.data?.[index];
    const all = isCut && index === LIMIT;
    if (words ? !resource && !all : !place) return;
    close();
    if (all) navigation.go({ name: "browse", prefix: "", uri: null, query: words });
    else if (words) navigation.open(resource!.uri);
    else navigation.go(place!.view);
  }
  function onkeydown(event: KeyboardEvent) {
    if (event.key === "Enter" && !event.isComposing) {
      // Closing gives the focus back to a button, which must not receive this key.
      event.preventDefault();
      choose(at);
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    at = Math.max(0, Math.min(size - 1, at + (event.key === "ArrowDown" ? 1 : -1)));
    document.getElementById(`choice-${at}`)?.scrollIntoView({ block: "nearest" });
  }
</script>

<dialog
  bind:this={dialog}
  {@attach (node) => node.showModal()}
  onclose={(event) => {
    // By now, another one can be open.
    if (event.currentTarget.isConnected) onclose();
  }}
  onclick={(event) => {
    if (event.target === event.currentTarget) close();
  }}
  aria-label={t("Search")}
  class="overlay mx-auto mt-[13vh] max-h-[62vh] w-[min(40rem,92vw)] flex-col overflow-hidden rounded-2xl bg-raised text-ink shadow-float outline-none open:flex"
>
  <label class="flex h-13 shrink-0 items-center gap-3 px-4.5 text-faint">
    <Search size={17} strokeWidth={1.6} />
    <!-- svelte-ignore a11y_autofocus -->
    <input
      autofocus
      bind:value={query}
      {onkeydown}
      role="combobox"
      aria-expanded="true"
      aria-controls="choices"
      aria-activedescendant="choice-{at}"
      aria-label={t("Search everything")}
      placeholder={t("Search everything")}
      class="flex-1 bg-transparent text-lead text-ink outline-none select-text placeholder:text-faint"
    />
    <kbd class="data">esc</kbd>
  </label>
  <div id="choices" role="listbox" class="min-h-0 overflow-y-auto border-t border-line p-2">
    {#if words}
      {#each found.data ?? [] as item, i (item.uri)}
        {const itemType = $derived(typeForName(types.data, item.type))}
        {@render choice(i, item.type, {
          ...item,
          detail: item.gone ? t("Gone at its source") : detailOf(item, deviceOf),
          date: shownDateOf(
            item,
            itemType?.date,
            itemType?.date ? itemType.create?.input[itemType.date.field]?.label : undefined,
          ),
        })}
      {:else}
        {#if found.data}<p class="py-8 text-center text-muted">{t("Nothing here")}</p>{/if}
      {/each}
      {#if isCut}
        {@render choice(LIMIT, "everything", { title: t("Show all in a list") })}
      {/if}
    {:else}
      {#each places as place, i (place.title)}
        {@render choice(i, place.icon, place)}
      {/each}
    {/if}
  </div>
</dialog>

{#snippet choice(
  i: number,
  icon: string,
  item: {
    title: string;
    matches?: FileMatch[];
    snippet?: string;
    date?: ShownDate;
    detail?: string;
  },
)}
  <button
    id="choice-{i}"
    type="button"
    role="option"
    aria-selected={i === at}
    tabindex="-1"
    onpointermove={() => (at = i)}
    onclick={() => choose(i)}
    class={[
      "flex w-full items-start gap-3 rounded-lg px-2.5 py-2 text-left",
      i === at && "bg-select",
    ]}
  >
    <span class="mt-[1.5px] text-muted"><Glyph kind={icon} /></span>
    <span class="min-w-0 flex-1">
      <span class="block truncate">
        <Highlight text={item.title} words={i === LIMIT ? "" : words} />
      </span>
      {#if item.matches?.length}
        <Matches matches={item.matches} {words} compact />
      {:else if item.snippet}
        <span class="block truncate text-small text-muted">
          <Highlight text={item.snippet} {words} />
        </span>
      {/if}
    </span>
    {#if item.date}
      <span class={["mt-px max-w-44 text-right", i === at ? "text-muted" : "text-faint"]}>
        <span
          class={["data block whitespace-nowrap", item.date.overdue && "font-medium text-danger"]}
          title={item.date.title}
        >
          {item.date.overdue ? `${item.date.text} · ${t("Overdue")}` : item.date.text}
        </span>
        <span class="block truncate text-small">{item.detail}</span>
      </span>
    {/if}
  </button>
{/snippet}
