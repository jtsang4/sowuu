<script lang="ts">
  import { ChevronLeft, ChevronRight, Pause, Search, Settings2 } from "@lucide/svelte";
  import { isWithin } from "@sowuu/core/names";
  import { Button, count, IconButton, Logo, t } from "@sowuu/ui";
  import { live } from "./core.svelte.ts";
  import { extensionUi } from "./extensions.svelte.ts";
  import { kindNames } from "./kinds.svelte.ts";
  import { navigation } from "./navigation.svelte.ts";
  import { sidebarGroups } from "./sidebar.ts";
  import SidebarItem from "./SidebarItem.svelte";
  import SyncState from "./SyncState.svelte";
  import { nameOf as subscriptionName } from "./troubles.ts";

  interface Props {
    /** How much waits for the person, so that they see it from everywhere. */
    waiting: number;
    onsearch: () => void;
  }
  const { waiting, onsearch }: Props = $props();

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
  const ownedPaths = $derived(
    (groups.data ?? []).map(({ path }) => path.slice(path.indexOf("/") + 1)),
  );
  const total = $derived(top.reduce((n, g) => n + g.count, 0));
  const broken = $derived(
    (status.data?.needs ?? []).filter(({ subject }) => subject === "subscription"),
  );
  const view = $derived(navigation.view);
  const visiblePages = $derived(
    extensionUi.pages.filter((page) => {
      if (view.name === "page" && view.id === page.id) return true;
      const owns = extensions.data?.find((e) => e.id === page.extension)?.owns ?? [];
      return owns.length === 0 || owns.some((o) => ownedPaths.some((p) => isWithin(p, o)));
    }),
  );
  const selected = $derived(view.name === "browse" ? view.prefix : null);
  const browse = (prefix: string) => navigation.go({ name: "browse", prefix, uri: null });
  const mac = window.sowuu.platform === "darwin";
</script>

<nav class="flex w-46 shrink-0 flex-col min-[860px]:w-58">
  <div class={["drag flex h-13 shrink-0 items-center justify-end px-2.5", mac && "pl-20"]}>
    {#if !mac}
      <span class="mr-auto ml-2"><Logo size={20} /></span>
    {/if}
    <IconButton
      label={t("Back")}
      disabled={!navigation.canGoBack}
      onclick={() => navigation.move(-1)}
    >
      <ChevronLeft size={16} strokeWidth={1.6} />
    </IconButton>
    <IconButton
      label={t("Forward")}
      disabled={!navigation.canGoForward}
      onclick={() => navigation.move(1)}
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
      onclick={() => navigation.go({ name: "home" })}
    />
    {#each visiblePages as page (page.id)}
      <SidebarItem
        icon={page.id}
        label={t(page.title)}
        active={view.name === "page" && view.id === page.id}
        onclick={() => navigation.go({ name: "page", id: page.id })}
      />
    {/each}
    <h2 class="mt-5 mb-1 px-2.5 text-small text-faint">{t("Library")}</h2>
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
        active={view.name === "deleted"}
        onclick={() => navigation.go({ name: "deleted" })}
      />
    {/if}
  </div>
  {#if
    status.data?.automaticPause &&
    view.name !== "home" &&
    !(view.name === "settings" && view.section === "automatic")
  }
    <Button
      kind="ghost"
      class="mx-2.5 justify-start text-small"
      onclick={() => navigation.go({ name: "home" })}
    >
      <Pause size={14} />{t("Automatic runs paused")}
    </Button>
  {:else if
    !status.data?.automaticPause &&
    broken.length > 0 &&
    !(view.name === "settings" && view.section === "automatic")
  }
    <button
      type="button"
      onclick={() => navigation.go({ name: "settings", section: "automatic" })}
      class="mx-2.5 mb-1 flex h-8 items-center gap-2 rounded-lg bg-warn-soft px-2.5 text-left text-small text-warn shadow-[inset_0_0_0_1px_var(--warn-line)] transition-colors duration-120 hover:brightness-95"
    >
      <span class="h-2 w-2 shrink-0 rounded-full bg-warn"></span>
      <span class="min-w-0 flex-1 truncate">
        {broken.length === 1
          ? subscriptionName(broken[0]!)
          : t("{n} sources need attention", { n: count(broken.length) })}
      </span>
    </button>
  {/if}
  <div class="flex h-13 shrink-0 items-center gap-1 px-2.5">
    <SyncState />
    <IconButton
      label={t("Settings")}
      class={view.name === "settings" ? "bg-select text-ink" : undefined}
      onclick={() => navigation.go({ name: "settings", section: "automatic" })}
    >
      <Settings2 size={15} strokeWidth={1.6} />
    </IconButton>
  </div>
</nav>
