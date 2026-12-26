<!-- One of a few choices that change what is shown. -->
<script lang="ts" generics="T extends string">
  interface Props {
    value: T;
    items: readonly (readonly [T, string])[];
    onchange: (value: T) => void;
  }
  const { value, items, onchange }: Props = $props();
</script>

<div role="tablist" class="no-drag inline-flex gap-0.5 rounded-[9px] bg-sunken p-0.5">
  {#each items as [id, label] (id)}
    <button
      type="button"
      role="tab"
      aria-selected={id === value}
      onclick={() => onchange(id)}
      class="h-[26px] rounded-[7px] px-3 text-muted transition-colors duration-120 hover:text-ink aria-selected:bg-raised aria-selected:font-medium aria-selected:text-ink aria-selected:shadow-raised"
    >
      {label}
    </button>
  {/each}
</div>
