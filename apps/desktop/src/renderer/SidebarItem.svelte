<script lang="ts">
  import { count, Glyph } from "@sowuu/ui";

  interface Props {
    label: string;
    active: boolean;
    onclick: () => void;
    /** Without one, the item belongs to the one above it. */
    icon?: string;
    total?: number;
  }
  const { label, active, onclick, icon, total }: Props = $props();
</script>

<button
  type="button"
  aria-current={active}
  {onclick}
  class={[
    "flex h-[30px] w-full items-center gap-2.5 rounded-lg px-2.5 text-left transition-colors duration-120",
    icon ? "font-medium" : "pl-9 text-muted",
    active ? "bg-select text-ink" : "hover:bg-hover",
  ]}
>
  {#if icon}
    <span class={active ? "text-ink" : "text-muted"}><Glyph kind={icon} /></span>
  {/if}
  <span class="min-w-0 flex-1 truncate" title={icon ? undefined : label}><bdi>{label}</bdi></span>
  {#if total !== undefined}
    <span class={["data font-normal", active ? "text-muted" : "text-faint"]}>{count(total)}</span>
  {/if}
</button>
