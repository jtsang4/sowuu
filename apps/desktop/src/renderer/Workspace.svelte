<script lang="ts">
  import { Menu as MenuIcon, Search } from "@lucide/svelte";
  import { IconButton, t } from "@sowuu/ui";
  import { tick } from "svelte";
  import Deleted from "./Deleted.svelte";
  import ExtensionPage from "./ExtensionPage.svelte";
  import { extensionUi } from "./extensions.svelte.ts";
  import Home from "./Home.svelte";
  import List from "./List.svelte";
  import { navigation } from "./navigation.svelte.ts";
  import Palette from "./Palette.svelte";
  import Reader from "./Reader.svelte";
  import Settings from "./Settings.svelte";
  import Sidebar from "./Sidebar.svelte";
  import { Waiting } from "./waiting.svelte.ts";

  extensionUi.follow();
  const waiting = new Waiting();
  let searching = $state(false);
  let navOpen = $state(false);
  let navToggle = $state<HTMLElement>();
  const view = $derived(navigation.view);
  void window.sowuu.target().then((target) => {
    if (target?.startsWith("sowuu://")) navigation.open(target);
    else if (target) navigation.go({ name: "page", id: target });
  });

  async function closeNav(restoreFocus = false) {
    if (!navOpen) return;
    navOpen = false;
    if (restoreFocus) {
      await tick();
      navToggle?.querySelector<HTMLElement>("button")?.focus();
    }
  }

  function onkeydown(event: KeyboardEvent) {
    if (event.key === "Escape" && navOpen) {
      event.preventDefault();
      void closeNav(true);
      return;
    }
    if (!(event.metaKey || event.ctrlKey)) return;
    if (event.key === "[") navigation.move(-1);
    if (event.key === "]") navigation.move(1);
    if (event.key === "k") {
      navOpen = false;
      searching = !searching;
    }
    if (event.key === ",") {
      navOpen = false;
      navigation.go({ name: "settings", section: "automatic" });
    }
  }
</script>

<svelte:window {onkeydown} />

<div class="relative flex h-full flex-col sm:flex-row">
  <div class="drag flex h-10 shrink-0 items-center justify-between gap-2 px-2.5 sm:hidden">
    <span bind:this={navToggle}>
      <IconButton
        label={navOpen ? t("Close navigation") : t("Navigation")}
        aria-expanded={navOpen}
        aria-controls="sidebar-nav"
        onclick={() => (navOpen = !navOpen)}
      >
        <MenuIcon size={16} strokeWidth={1.6} />
      </IconButton>
    </span>
    <IconButton label={t("Search")} onclick={() => (searching = true)}>
      <Search size={15} strokeWidth={1.6} />
    </IconButton>
  </div>
  {#if navOpen}
    <button
      type="button"
      aria-label={t("Close navigation")}
      onclick={() => void closeNav(true)}
      class="fixed inset-0 z-20 bg-black/45 sm:hidden"
    ></button>
  {/if}
  <Sidebar
    waiting={waiting.known ? waiting.count : 0}
    open={navOpen}
    onnavigate={() => void closeNav(false)}
    onclose={() => void closeNav(true)}
    onsearch={() => {
      navOpen = false;
      searching = true;
    }}
  />
  <div
    class="@container mx-2 mb-2 flex min-h-0 min-w-0 flex-1 overflow-hidden rounded-xl bg-paper shadow-raised sm:my-2 sm:mr-2 sm:ml-0"
  >
    {#if view.name === "home"}
      <Home {waiting} />
    {:else if view.name === "browse"}
      <List {view} />
      {#key view.uri}
        <Reader uri={view.uri} file={view.file} fileQuery={view.fileQuery} />
      {/key}
    {:else if view.name === "deleted"}
      <Deleted />
    {:else if view.name === "page"}
      <ExtensionPage id={view.id} />
    {:else}
      <Settings section={view.section} />
    {/if}
  </div>
</div>
{#if searching}<Palette onclose={() => (searching = false)} />{/if}
