<script lang="ts">
  import { ChevronLeft, ChevronRight, Pause, Search, Settings2, X } from "@lucide/svelte";
  import { Button, IconButton, Logo, t } from "@sowuu/ui";
  import { tick } from "svelte";
  import { live } from "./core.svelte.ts";
  import { extensionUi, isPageUseful } from "./extensions.svelte.ts";
  import { kindNames } from "./kinds.svelte.ts";
  import { navigation } from "./navigation.svelte.ts";
  import { sidebarGroups } from "./sidebar.ts";
  import SidebarItem from "./SidebarItem.svelte";
  import SyncState from "./SyncState.svelte";

  interface Props {
    /** How much waits for the person, so that they see it from everywhere. */
    waiting: number;
    /** Open as a drawer on narrow viewports. */
    open?: boolean;
    onnavigate?: () => void;
    onclose?: () => void;
    onsearch: () => void;
  }
  const { waiting, open = false, onnavigate, onclose, onsearch }: Props = $props();

  let nav = $state<HTMLElement>();
  $effect(() => {
    if (!open) return;
    void tick().then(() => nav?.querySelector<HTMLElement>("button:not(:disabled)")?.focus());
  });

  const groups = live("groups");
  const extensions = live("listExtensions");
  const status = live("status");
  const subscriptions = live("listSubscriptions");
  const types = live("knownTypes");
  const deleted = live("deleted", () => ({ limit: 1 }));
  const nameOf = kindNames();
  const top = $derived(
    sidebarGroups(
      groups.data ?? [],
      status.data?.devices ?? [],
      subscriptions.data ?? [],
      types.data ?? [],
      t,
    ),
  );
  const total = $derived(top.reduce((n, g) => n + g.count, 0));
  const isPaused = $derived(!!status.data?.automaticPause);
  const view = $derived(navigation.view);
  /** A page about content of its extension shows nothing until there is some. */
  const isUseful = (page: { id: string; extension: string }) =>
    (view.name === "page" && view.id === page.id) ||
    isPageUseful(page, extensions.data, groups.data);
  const selected = $derived(view.name === "browse" ? view.prefix : null);
  const go = (next: Parameters<typeof navigation.go>[0]) => {
    navigation.go(next);
    onnavigate?.();
  };
  const browse = (prefix: string) => go({ name: "browse", prefix, uri: null });
  const mac = window.sowuu.platform === "darwin";
</script>

<nav
  id="sidebar-nav"
  bind:this={nav}
  aria-label={t("Navigation")}
  class={[
    "shrink-0 flex-col bg-frame sm:static sm:z-auto sm:flex sm:w-46 sm:bg-transparent sm:shadow-none min-[860px]:w-58",
    open ? "fixed inset-y-0 left-0 z-30 flex w-60 max-w-[85vw] shadow-float" : "hidden",
  ]}
>
  <div class={["drag flex h-13 shrink-0 items-center justify-end px-2.5", mac && "sm:pl-20"]}>
    {#if !mac}
      <span class="mr-auto ml-2 hidden sm:inline"><Logo size={20} /></span>
    {/if}
    {#if open}
      <IconButton label={t("Close navigation")} class="mr-auto sm:hidden" onclick={onclose}>
        <X size={16} strokeWidth={1.6} />
      </IconButton>
    {/if}
    <IconButton
      label={t("Back")}
      disabled={!navigation.canGoBack}
      onclick={() => {
        navigation.move(-1);
        onnavigate?.();
      }}
    >
      <ChevronLeft size={16} strokeWidth={1.6} />
    </IconButton>
    <IconButton
      label={t("Forward")}
      disabled={!navigation.canGoForward}
      onclick={() => {
        navigation.move(1);
        onnavigate?.();
      }}
    >
      <ChevronRight size={16} strokeWidth={1.6} />
    </IconButton>
  </div>
  <div class="min-h-0 flex-1 overflow-y-auto px-2.5 pt-px pb-4">
    <button
      type="button"
      onclick={onsearch}
      class="mb-3 flex h-8 w-full items-center gap-2 rounded-lg bg-raised px-2.5 text-faint shadow-raised transition-colors duration-120 hover:text-muted"
    >
      <Search size={14} strokeWidth={1.6} />
      <span class="flex-1 text-left">{t("Search")}</span>
      <kbd class="data">{mac ? "⌘" : "Ctrl "}K</kbd>
    </button>
    <SidebarItem
      icon="home"
      label={t("Overview")}
      total={waiting || undefined}
      active={view.name === "home"}
      onclick={() => go({ name: "home" })}
    />
    {#each extensionUi.pages.filter(isUseful) as page (page.id)}
      <SidebarItem
        icon={page.id}
        label={t(page.title)}
        active={view.name === "page" && view.id === page.id}
        onclick={() => go({ name: "page", id: page.id })}
      />
    {/each}
    <p class="mt-5 mb-1 px-2.5 text-small text-faint">{t("Library")}</p>
    <SidebarItem
      icon="everything"
      label={t("Everything")}
      {total}
      active={selected === ""}
      onclick={() => browse("")}
    />
    {#each top as group (group.prefix)}
      <SidebarItem
        icon={group.type}
        label={nameOf(group.type)}
        total={group.count}
        active={selected === group.prefix}
        onclick={() => browse(group.prefix)}
      />
      {#if group.children.length > 1}
        {#each group.children as child (child.prefix)}
          <SidebarItem
            label={child.label}
            total={child.count}
            active={selected === child.prefix}
            onclick={() => browse(child.prefix)}
          />
        {/each}
      {/if}
    {/each}
    {#if view.name === "deleted" || deleted.data?.items.length}
      <SidebarItem
        icon="deleted"
        label={t("Deleted")}
        total={deleted.data?.count || undefined}
        active={view.name === "deleted"}
        onclick={() => go({ name: "deleted" })}
      />
    {/if}
  </div>
  {#if
    isPaused && view.name !== "home" && !(view.name === "settings" && view.section === "automatic")
  }
    <Button
      kind="ghost"
      class="mx-2.5 justify-start text-small"
      onclick={() => go({ name: "settings", section: "automatic" })}
    >
      <Pause size={14} />{t("Automatic runs paused")}
    </Button>
  {/if}
  <div class="flex h-13 shrink-0 items-center gap-1 px-2.5">
    <SyncState {onnavigate} />
    <IconButton
      label={t("Settings")}
      class={view.name === "settings" ? "bg-select text-ink" : undefined}
      onclick={() => go({ name: "settings", section: "automatic" })}
    >
      <Settings2 size={15} strokeWidth={1.6} />
    </IconButton>
  </div>
</nav>
