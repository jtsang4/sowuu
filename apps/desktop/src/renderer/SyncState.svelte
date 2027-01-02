<!-- Whether this device is in step with the others. What waits for the person is counted at the Overview. -->
<script lang="ts">
  import { t } from "@sowuu/ui";
  import { live } from "./core.svelte.ts";
  import { navigation } from "./navigation.svelte.ts";
  import { syncProblem, translateError } from "./wording.ts";

  const { onnavigate }: { onnavigate?: () => void } = $props();
  const status = live("status");
  const [text, tone] = $derived.by((): [string, string] => {
    if (!status.data) return ["", "bg-faint"];
    const { paused, spaces, unseen } = status.data;
    if (paused) return [t("Deletions paused"), "bg-danger"];
    const [space] = spaces;
    if (!space) return [t("Only on this device"), "bg-faint"];
    if (space.state === "offline") {
      const problem = syncProblem(space);
      if (problem) return [translateError(problem, t), "bg-danger"];
      return [t("Offline, {n} waiting", { n: space.unsent }), "bg-warn"];
    }
    if (space.state === "idle") {
      const peer = status.data.needs.find((n) => n.subject === "device" && n.device && n.message);
      if (peer) return [translateError(peer.message!, t), "bg-danger"];
      const away = [...new Set(unseen.flatMap((u) => (u.device ? [u.device] : [])))];
      if (away.length) return [t("{device} out of reach", { device: away.join(", ") }), "bg-warn"];
    }
    return [space.state === "syncing" ? t("Syncing…") : t("Synced"), "bg-ok"];
  });
</script>

<button
  type="button"
  onclick={() => {
    navigation.go({ name: "settings", section: "sync" });
    onnavigate?.();
  }}
  class="flex h-9 min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2.5 text-left transition-colors duration-120 hover:bg-hover"
>
  <span class={["size-[7px] shrink-0 rounded-full", tone]}></span>
  <span class="min-w-0">
    <span class="block truncate text-small leading-4 font-medium">{status.data?.device.name}</span>
    <span class="block truncate text-micro leading-[14px] text-muted">{text}</span>
  </span>
</button>
