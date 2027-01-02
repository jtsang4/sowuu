<script lang="ts">
  import { t, Tabs } from "@sowuu/ui";
  import AutomaticSettings from "./AutomaticSettings.svelte";
  import DeviceSettings from "./DeviceSettings.svelte";
  import GeneralSettings from "./GeneralSettings.svelte";
  import { navigation } from "./navigation.svelte.ts";
  import type { SettingsSection } from "./navigation.svelte.ts";
  import SyncSettings from "./SyncSettings.svelte";

  const { section }: { section: SettingsSection } = $props();
</script>

<main class="min-w-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
  <h1 class="sr-only">{t("Settings")}</h1>
  <header class="drag under-scroll sticky top-0 z-2 bg-paper">
    <div class="mx-auto flex min-h-13 max-w-[46rem] items-center px-6 py-2 @2xl:px-10">
      <Tabs
        label={t("Settings")}
        value={section}
        onchange={(id) => navigation.go({ name: "settings", section: id })}
        items={[
          ["automatic", t("Automatic")],
          ["sync", t("Sync")],
          ["device", t("This device")],
          ["general", t("General")],
        ]}
      />
    </div>
  </header>
  <div class="mx-auto max-w-[46rem] px-6 @2xl:px-10 pt-6 pb-20">
    {#if section === "automatic"}
      <AutomaticSettings />
    {:else if section === "sync"}
      <SyncSettings />
    {:else if section === "device"}
      <DeviceSettings />
    {:else}
      <GeneralSettings />
    {/if}
  </div>
</main>
