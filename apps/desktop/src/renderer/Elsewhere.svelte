<!-- What the user's other devices say about the same extension or source. -->
<script lang="ts">
  import type { Elsewhere } from "@sowuu/core/core";
  import { t } from "@sowuu/ui";
  import { textOf } from "./troubles.ts";

  const { items }: { items: Elsewhere[] } = $props();
</script>

{#each items as { device, ...trouble } (device)}
  <span class={["block", ["error", "unavailable", "failed"].includes(trouble.kind) && "text-warn"]}>
    {t("On {device}: {text}", { device, text: textOf(trouble) })}
  </span>
{/each}
