<script lang="ts">
  import { t, Tabs } from "@sowuu/ui";
  import DeviceSettings from "./DeviceSettings.svelte";
  import ExtensionSettings from "./ExtensionSettings.svelte";
  import GeneralSettings from "./GeneralSettings.svelte";
  import { navigation } from "./navigation.svelte.ts";
  import type { SettingsSection } from "./navigation.svelte.ts";
  import SourceSettings from "./SourceSettings.svelte";
  import SyncSettings from "./SyncSettings.svelte";

  const { section }: { section: SettingsSection } = $props();
</script>

<main class="min-w-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
  <header class="drag under-scroll sticky top-0 z-2 bg-paper">
    <div class="mx-auto flex h-13 max-w-[46rem] items-center px-6 @2xl:px-10">
      <Tabs
        value={section}
        onchange={(id) => navigation.go({ name: "settings", section: id })}
        items={[
          ["general", t("General")],
          ["sources", t("Sources")],
          ["extensions", t("Extensions")],
          ["sync", t("Sync")],
          ["device", t("This device")],
        ]}
      />
    </div>
  </header>
  <div class="mx-auto max-w-[46rem] px-6 @2xl:px-10 pt-6 pb-20">
    {#if section === "general"}
      <GeneralSettings />
    {:else if section === "sources"}
      <SourceSettings />
    {:else if section === "extensions"}
      <ExtensionSettings />
    {:else if section === "sync"}
      <SyncSettings />
    {:else}
      <DeviceSettings />
    {/if}
  </div>
</main>
