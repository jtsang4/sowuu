<!-- Search over everything, from anywhere. Without words it offers places to go. -->
<script lang="ts">
  import type { FileMatch } from "@sowuu/core/search";
  import { Search } from "@lucide/svelte";
  import { dateOfType } from "@sowuu/core/dates";
  import { Glyph, t } from "@sowuu/ui";
  import { askedIn, rowsOf } from "./about.ts";
  import type { Found } from "./about.ts";
  import { live } from "./core.svelte.ts";
  import { shownDate } from "./dates.ts";
  import type { ShownDate } from "./dates.ts";
  import { extensionUi, isPageUseful } from "./extensions.svelte.ts";
  import { detailOf, deviceNames } from "./kinds.svelte.ts";
  import Highlight from "./Highlight.svelte";
  import { addressOf } from "./links.ts";
  import { isMoreMatches, matchedFile } from "./resource.ts";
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
  let navigated = false;

  const extensions = live("listExtensions");
  const groups = live("groups");
  const setting = (section: (View & { name: "settings" })["section"], name: string) => ({
    icon: "other",
    title: `${t("Settings")}: ${t(name)}`,
    view: { name: "settings", section } satisfies View,
  });
  const places = $derived<{ icon: string; title: string; view: View }[]>([
    { icon: "home", title: t("Overview"), view: { name: "home" } },
    ...extensionUi.pages
      .filter((page) => isPageUseful(page, extensions.data, groups.data))
      .map((page) => ({
        icon: page.id,
        title: t(page.title),
        view: { name: "page", id: page.id } satisfies View,
      })),
    { icon: "everything", title: t("Everything"), view: { name: "browse", prefix: "", uri: null } },
    setting("automatic", "Automatic"),
    setting("sync", "Sync"),
    setting("device", "This device"),
    setting("general", "General"),
  ]);
  /** With words, those with a word that begins like that. */
  const shown = $derived(
    places.filter(({ title }) => ` ${title}`.toLowerCase().includes(` ${words}`.toLowerCase())),
  );
  const devices = deviceNames();
  const dates = live("dates");
  const deviceOf = $derived(devices.matters() ? devices.nameOf : undefined);
  const asked = $derived(askedIn(words));
  const about = live("about", () => (asked.things.length > 0 ? { ...asked, limit: 100 } : null));
  /** What belongs to a link or an address. Half a link names nothing yet, and then its text is searched. */
  const related = $derived.by(() => {
    const rows = asked.things.length > 0 && about.data ? rowsOf(about.data) : [];
    return rows.length > 0 ? rows : null;
  });
  const searched = live("search", () =>
    words && (asked.things.length === 0 || (about.answered && !related))
      ? { query: words, limit: LIMIT }
      : null,
  );
  const coverage = live("unsearched", () => (words ? { limit: 1 } : null));
  const found = $derived<(Found & { matches?: FileMatch[]; moreMatches?: number })[] | undefined>(
    related ?? searched.data,
  );
  /** Whether there can be more than the last row, which then leads to all of them. */
  const isCut = $derived(words !== "" && !related && found?.length === LIMIT);
  const size = $derived(shown.length + (words ? (found?.length ?? 0) + (isCut ? 1 : 0) : 0));

  /** The event of the browser comes later. Until then, the keys that open it again would close it. */
  function close() {
    dialog.close();
    onclose();
  }
  function choose(index: number, event?: MouseEvent) {
    const place = shown[index];
    const resource = found?.[index - shown.length];
    const all = isCut && index === shown.length + LIMIT;
    if (!place && !resource && !all) return;
    navigated = true;
    close();
    if (place) navigation.go(place.view);
    else if (all) navigation.go({ name: "browse", prefix: "", uri: null, query: words });
    else
      navigation.open(
        addressOf(resource!.uri, matchedFile(resource!.matches, event) ?? ""),
        isMoreMatches(event) ? words : undefined,
      );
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
  {@attach (node) => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    node.showModal();
    return () => {
      if (
        !navigated &&
        opener?.isConnected &&
        (!document.activeElement ||
          document.activeElement === document.body ||
          node.contains(document.activeElement))
      ) {
        opener.focus();
      }
    };
  }}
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
    {#if words && coverage.data?.indexing}
      <p class="px-2.5 py-1.5 text-small text-muted">
        {t("Still indexing files. Results may be incomplete.")}
      </p>
    {/if}
    {#each shown as place, i (place.title)}
      {@render choice(i, place.icon, place)}
    {/each}
    {#if words}
      {#each found ?? [] as item, i (item.uri)}
        {@render choice(shown.length + i, item.type, {
          ...item,
          date: shownDate(item, dateOfType(dates.data, item.type)),
          source: item.by === "user" ? t("You wrote") : item.by && t("You or a program"),
          detail: item.gone ? t("Gone at its source") : detailOf(item, deviceOf),
        })}
      {:else}
        {#if found && shown.length === 0}
          <p class="py-8 text-center text-muted">{t("Nothing here")}</p>
        {/if}
      {/each}
      {#if isCut}
        {@render choice(shown.length + LIMIT, "everything", {
          title: t("Show all in a list"),
        })}
      {/if}
    {/if}
  </div>
</dialog>

{#snippet choice(
  i: number,
  icon: string,
  item: {
    title: string;
    matches?: FileMatch[];
    moreMatches?: number;
    snippet?: string;
    date?: ShownDate | null;
    detail?: string;
    /** Who wrote the snippet. */
    source?: string;
  },
)}
  <button
    id="choice-{i}"
    type="button"
    role="option"
    aria-selected={i === at}
    tabindex="-1"
    onpointermove={() => (at = i)}
    onclick={(event) => choose(i, event)}
    class={[
      "flex w-full items-start gap-3 rounded-lg px-2.5 py-2 text-left",
      i === at && "bg-select shadow-[inset_0_0_0_1.5px_var(--accent-fill)]",
    ]}
  >
    <span class="mt-[1.5px] text-muted"><Glyph kind={icon} /></span>
    <span class="min-w-0 flex-1">
      <span class="block truncate">
        <Highlight text={item.title} words={i === LIMIT ? "" : words} />
      </span>
      {#if item.matches?.length}
        <Matches matches={item.matches} more={item.moreMatches} {words} compact />
      {:else if item.snippet || item.source}
        <span class="block truncate text-small text-muted">
          {#if item.source}<span class="mr-1.5 text-faint">{item.source}</span>{/if}<Highlight
            text={item.snippet ?? ""}
            {words}
          />
        </span>
      {/if}
    </span>
    {#if item.date}
      <span class={["mt-px max-w-48 text-right", i === at ? "text-muted" : "text-faint"]}>
        <span
          class={["data block truncate", item.date.isOverdue && "font-medium text-danger"]}
          title={item.date.title}
        >
          {item.date.text}
        </span>
        <span class="block truncate text-small">{item.detail}</span>
      </span>
    {/if}
  </button>
{/snippet}
