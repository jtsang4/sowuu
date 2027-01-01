<!-- Sources whose content here may be old, and why. -->
<script lang="ts">
  import { inactive } from "@sowuu/core/messages";
  import type { Trouble } from "@sowuu/core/reports";
  import { t } from "@sowuu/ui";
  import { textOf } from "./troubles.ts";

  interface Props {
    /** `device` is null for this one. */
    sources: (Trouble & { title: string; device: string | null })[];
    class?: string;
  }
  const { sources, class: className }: Props = $props();
</script>

{#each sources as source (`${source.title} ${source.device}`)}
  {const text = $derived(textOf(source))}
  <p class={["mt-2 text-muted select-text", className]}>
    {#if !inactive(source.kind)}{t("May be old.")}{/if}
    {source.device === null
      ? t("{title}: {text}", { title: t(source.title), text })
      : t("{title} on {device}: {text}", { title: t(source.title), device: source.device, text })}
  </p>
{/each}
