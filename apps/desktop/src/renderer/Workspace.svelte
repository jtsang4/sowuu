<script lang="ts">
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
  const view = $derived(navigation.view);
  void window.sowuu.target().then((target) => {
    if (target?.startsWith("sowuu://")) navigation.open(target);
    else if (target) navigation.go({ name: "page", id: target });
  });

  function onkeydown(event: KeyboardEvent) {
    if (!(event.metaKey || event.ctrlKey)) return;
    if (event.key === "[") navigation.move(-1);
    if (event.key === "]") navigation.move(1);
    if (event.key === "k") searching = !searching;
    if (event.key === ",") navigation.go({ name: "settings", section: "automatic" });
  }
</script>

<svelte:window {onkeydown} />

<div class="flex h-full">
  <Sidebar waiting={waiting.known ? waiting.count : 0} onsearch={() => (searching = true)} />
  <div
    class="@container my-2 mr-2 flex min-w-0 flex-1 overflow-hidden rounded-xl bg-paper shadow-raised"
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
