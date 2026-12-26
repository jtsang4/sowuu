<script lang="ts">
  import type { HTMLButtonAttributes } from "svelte/elements";

  const {
    label,
    class: extra,
    children,
    ...rest
  }: HTMLButtonAttributes & { label: string } = $props();
</script>

<button
  type="button"
  aria-label={label}
  title={label}
  {...rest}
  class={[
    "no-drag inline-flex size-7 shrink-0 items-center justify-center rounded-[7px] text-muted transition-colors duration-120 enabled:hover:bg-hover enabled:hover:text-ink disabled:opacity-35",
    extra,
  ]}
>
  {@render children?.()}
</button>
