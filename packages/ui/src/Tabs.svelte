<!-- One of a few choices that change what is shown. -->
<script lang="ts" generics="T extends string">
  // Not an interface: the types for authors of extensions could not name one that depends on T.
  const {
    label,
    value,
    items,
    onchange,
  }: {
    /** Accessible name of the tablist, required so screen readers announce what the tabs choose. */
    label: string;
    value: T;
    items: readonly (readonly [T, string])[];
    onchange: (value: T) => void;
  } = $props();

  function onkeydown(event: KeyboardEvent & { currentTarget: HTMLElement }) {
    let target: number | null = null;
    if (event.key === "ArrowRight") target = items.findIndex(([id]) => id === value) + 1;
    else if (event.key === "ArrowLeft") target = items.findIndex(([id]) => id === value) - 1;
    else if (event.key === "Home") target = 0;
    else if (event.key === "End") target = items.length - 1;
    const next = target === null ? undefined : items[target];
    if (!next) return;
    event.preventDefault();
    onchange(next[0]);
    event.currentTarget.querySelectorAll("button")[target!]?.focus();
  }
</script>

<div
  role="tablist"
  aria-label={label}
  tabindex="-1"
  {onkeydown}
  class="no-drag inline-flex max-w-full flex-wrap gap-0.5 rounded-[9px] bg-sunken p-0.5"
>
  {#each items as [id, label] (id)}
    <button
      type="button"
      role="tab"
      aria-selected={id === value}
      tabindex={id === value ? 0 : -1}
      onclick={() => onchange(id)}
      class="min-h-[26px] rounded-[7px] px-3 py-1 text-muted transition-colors duration-120 hover:text-ink aria-selected:bg-raised aria-selected:font-medium aria-selected:text-ink aria-selected:shadow-raised"
    >
      {label}
    </button>
  {/each}
</div>
