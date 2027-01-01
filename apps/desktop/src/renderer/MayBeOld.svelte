<!-- Sources whose content here may be old, and why. What they brought in says the same on its page. -->
<script lang="ts">
  import type { Need } from "@sowuu/core/core";
  import { t } from "@sowuu/ui";
  import { nameOf, staleness } from "./troubles.ts";

  const { sources, class: className }: { sources: Need[]; class?: string } = $props();
  const textOf = (source: Need) => {
    const { device } = source;
    const name = nameOf(source);
    return [device === null ? name : t("{name} on {device}", { name, device }), staleness(source)];
  };
</script>

{#each sources as source (`${source.id} ${source.device}`)}
  <p class={["mt-2 text-muted select-text", className]}>{textOf(source).join(" · ")}</p>
{/each}
