<!-- Quiet while all is well, and says what is wrong otherwise. -->
<script lang="ts">
  import { refusalsByReason } from "@sowuu/core/messages";
  import { t } from "@sowuu/ui";
  import { live } from "./core.svelte.ts";
  import { navigation } from "./navigation.svelte.ts";

  const status = live("status");
  const [text, tone] = $derived.by((): [string, string] => {
    if (!status.data) return ["", "bg-faint"];
    const { paused, conflicts, needs, problems, spaces } = status.data;
    const refused = refusalsByReason(spaces).size;
    const attention = conflicts.length + needs.length + problems.length + refused;
    if (paused) return [t("Deletions paused"), "bg-danger"];
    if (attention > 0) return [t("Needs attention: {n}", { n: attention }), "bg-warn"];
    const [space] = spaces;
    if (!space) return [t("Only on this device"), "bg-faint"];
    if (space.state === "offline") {
      return [t("Offline, {n} waiting", { n: space.unsent }), "bg-warn"];
    }
    return [space.state === "syncing" ? t("Syncing…") : t("Synced"), "bg-ok"];
  });
</script>

<button
  type="button"
  onclick={() => navigation.go({ name: "settings", section: "sync" })}
  class="flex h-9 min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2.5 text-left transition-colors duration-120 hover:bg-hover"
>
  <span class={["size-[7px] shrink-0 rounded-full", tone]}></span>
  <span class="min-w-0">
    <span class="block truncate text-small leading-4 font-medium">{status.data?.device.name}</span>
    <span class="block truncate text-micro leading-[14px] text-muted">{text}</span>
  </span>
</button>
